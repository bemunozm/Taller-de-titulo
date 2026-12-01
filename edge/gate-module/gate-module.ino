// Vigilia gate module: one ESP32 driving one relay (dry contact in parallel
// to an existing push button) for either the vehicular gate or the pedestrian
// door. The role comes from the `accessType` setting, not from the code.
//
// Backend contract (namespace /hub): receives `hub:door_open` and `hub:ota`,
// emits `hub:heartbeat`, `hub:stateChanged` and `hub:error`.

#include <esp_ota_ops.h>
#include <esp_task_wdt.h>

#include "gate_config.h"
#include "gate_relay.h"
#include "hub_link.h"
#include "ota_update.h"
#include "serial_console.h"
#include "version.h"

namespace {

constexpr uint8_t RELAY_PIN = 26;   // IN1 of the relay module, active LOW.
constexpr uint8_t BUTTON_PIN = 0;   // On-board BOOT button, active LOW.
constexpr uint32_t BUTTON_DEBOUNCE_MS = 50;
constexpr uint32_t HEARTBEAT_INTERVAL_MS = 60000;
// Longest legitimate stall is a 5 s TCP connect inside the socket library;
// 30 s leaves ample margin while still rebooting a real hang.
constexpr uint32_t WATCHDOG_TIMEOUT_MS = 30000;
constexpr uint32_t REBOOT_FLUSH_MS = 500;
constexpr size_t MAX_VISIT_ID_BYTES = 64;
// A freshly OTA-flashed image must reach the backend within this time or the
// bootloader goes back to the previous image.
constexpr uint32_t ROLLBACK_DEADLINE_MS = 5UL * 60UL * 1000UL;

gate::GateConfig config;
gate::GateRelay relay;
gate::HubLink hub;
gate::SerialConsole console;

bool provisioned = false;
// True only on the first boot after an OTA, while the image is pending verify.
bool rollbackPending = false;
uint32_t lastHeartbeatMs = 0;

bool otaPending = false;
bool otaRunning = false;
gate::OtaRequest otaRequest;

bool buttonStable = false;
bool buttonRaw = false;
uint32_t buttonChangedMs = 0;

}  // namespace

// Overrides the weak default in the arduino-esp32 core (C linkage): without it
// the core would mark a pending image valid at startup, before we have proved
// it can reach the backend.
extern "C" bool verifyRollbackLater() { return true; }

namespace {

uint64_t uptimeMs() { return static_cast<uint64_t>(esp_timer_get_time() / 1000); }

void emitState(const char* state, JsonDocument& body) {
  body["state"] = state;
  body["event"] = state;  // The backend gateway logs `state`; `event` is the documented alias.
  hub.emit("hub:stateChanged", body);
}

void emitError(const char* message, const char* extraKey = nullptr, const String& extraValue = String()) {
  Serial.printf("[gate] error: %s\n", message);
  JsonDocument body;
  body["error"] = message;
  body["accessType"] = config.accessType;
  if (extraKey != nullptr) {
    body[extraKey] = extraValue;
  }
  hub.emit("hub:error", body);
}

void sendHeartbeat() {
  JsonDocument body;
  body["uptime"] = uptimeMs();  // Milliseconds, as the gateway expects.
  body["status"] = "active";
  body["firmwareVersion"] = FIRMWARE_VERSION;
  body["accessType"] = config.accessType;
  body["rssi"] = hub.rssi();
  body["freeHeap"] = ESP.getFreeHeap();
  hub.emit("hub:heartbeat", body);
  lastHeartbeatMs = millis();
}

void sendOnline() {
  JsonDocument body;
  body["firmwareVersion"] = FIRMWARE_VERSION;
  body["accessType"] = config.accessType;
  emitState("online", body);
}

// Single entry point for every pulse, whatever triggered it.
void requestPulse(const char* source, const String& visitId = String()) {
  const gate::PulseResult result = relay.pulse(config.pulseMs);
  JsonDocument body;
  body["accessType"] = config.accessType;
  body["source"] = source;
  if (visitId.length() > 0) {
    body["visitId"] = visitId;
  }

  if (result == gate::PulseResult::Started) {
    body["durationMs"] = relay.lastDurationMs();
    Serial.printf("[gate] relay pulsed %u ms (%s)\n", relay.lastDurationMs(), source);
    emitState("relay_pulsed", body);
    return;
  }
  const char* reason = (result == gate::PulseResult::Busy) ? "busy" : "cooldown";
  body["reason"] = reason;
  Serial.printf("[gate] pulse rejected: %s (%s)\n", reason, source);
  emitState("pulse_rejected", body);
}

void onDoorOpen(JsonVariantConst payload) {
  const char* type = payload["type"].as<const char*>();
  if (type == nullptr || config.accessType != type) {
    Serial.printf("[gate] door_open ignored: type '%s' does not match '%s'\n", type != nullptr ? type : "?",
                  config.accessType.c_str());
    emitError("door_open ignored: type does not match accessType");
    return;
  }
  if (otaRunning) {
    Serial.println("[gate] door_open ignored: firmware update in progress");
    return;
  }
  const char* visitId = payload["visitId"].as<const char*>();
  String visit = (visitId != nullptr && strlen(visitId) <= MAX_VISIT_ID_BYTES) ? visitId : "";
  requestPulse("backend", visit);
}

void onOtaCommand(JsonVariantConst payload) {
  if (otaPending || otaRunning) {
    emitError("ota ignored: another update is in progress");
    return;
  }
  gate::OtaRequest request;
  request.version = payload["version"] | "";
  request.file = payload["file"] | "";
  request.sha256 = payload["sha256"] | "";
  request.size = payload["size"] | 0u;

  const char* invalid = gate::validateOtaRequest(request);
  if (invalid != nullptr) {
    emitError("ota rejected", "reason", invalid);
    return;
  }
  otaRequest = request;
  otaPending = true;
}

void onHubEvent(const char* event, JsonVariantConst payload) {
  if (strcmp(event, "hub:connected") == 0) {
    if (rollbackPending) {
      rollbackPending = false;
      esp_ota_mark_app_valid_cancel_rollback();
      Serial.println("[gate] new firmware confirmed, rollback cancelled");
    }
    sendOnline();
    sendHeartbeat();
  } else if (strcmp(event, "hub:door_open") == 0) {
    onDoorOpen(payload);
  } else if (strcmp(event, "hub:ota") == 0) {
    onOtaCommand(payload);
  }
}

void keepAlive() {
  esp_task_wdt_reset();
  relay.tick();
  hub.loop();
}

void reportOtaProgress(uint8_t percent) {
  JsonDocument body;
  body["version"] = otaRequest.version;
  body["percent"] = percent;
  emitState("ota_downloading", body);
}

// Runs a pending OTA from loop() (never from inside the socket callback, so
// the socket can keep being serviced while the image downloads).
void runPendingOta() {
  otaPending = false;
  const gate::NetProfile* net = hub.activeProfile();
  if (net == nullptr) {
    emitError("ota failed: no network");
    return;
  }

  otaRunning = true;
  relay.forceOff();
  JsonDocument started;
  started["version"] = otaRequest.version;
  started["percent"] = 0;
  emitState("ota_downloading", started);

  const gate::OtaHooks hooks = {keepAlive, reportOtaProgress};
  const char* failure = gate::runOtaUpdate(otaRequest, *net, config, hooks);
  otaRunning = false;

  if (failure != nullptr) {
    relay.forceOff();
    emitError("ota failed", "reason", failure);
    return;
  }

  JsonDocument done;
  done["version"] = otaRequest.version;
  emitState("ota_rebooting", done);
  const uint32_t flushUntil = millis() + REBOOT_FLUSH_MS;
  while (millis() < flushUntil) {  // Let the last event leave before restarting.
    keepAlive();
    delay(20);
  }
  relay.forceOff();
  ESP.restart();
}

void pollButton() {
  const uint32_t now = millis();
  const bool raw = digitalRead(BUTTON_PIN) == LOW;
  if (raw != buttonRaw) {
    buttonRaw = raw;
    buttonChangedMs = now;
  }
  if (now - buttonChangedMs >= BUTTON_DEBOUNCE_MS && buttonRaw != buttonStable) {
    buttonStable = buttonRaw;
    if (buttonStable) {
      requestPulse("local");
    }
  }
}

void printStatus(Print& out) {
  out.printf("link: %s, rssi %d dBm, free heap %lu\n", hub.stateName(), hub.rssi(),
             static_cast<unsigned long>(ESP.getFreeHeap()));
}

void localPulse() { requestPulse("local"); }

void prepareReboot() { relay.forceOff(); }

void detectPendingRollback() {
  esp_ota_img_states_t state;
  rollbackPending = esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK &&
                    state == ESP_OTA_IMG_PENDING_VERIFY;
  if (rollbackPending) {
    Serial.println("[gate] OTA image pending verification: must reach the backend within 5 min");
  }
}

void rollbackIfUnconfirmed() {
  if (rollbackPending && millis() > ROLLBACK_DEADLINE_MS) {
    Serial.println("[gate] new firmware never reached the backend: rolling back");
    Serial.flush();
    relay.forceOff();
    esp_ota_mark_app_invalid_rollback_and_reboot();
  }
}

void configureWatchdog() {
  const esp_task_wdt_config_t cfg = {
      .timeout_ms = WATCHDOG_TIMEOUT_MS,
      .idle_core_mask = 0,
      .trigger_panic = true,
  };
  if (esp_task_wdt_reconfigure(&cfg) == ESP_ERR_INVALID_STATE) {
    esp_task_wdt_init(&cfg);
  }
  esp_task_wdt_add(nullptr);  // Subscribe the Arduino loop task.
}

}  // namespace

void setup() {
  relay.begin(RELAY_PIN);  // First thing: contact open before anything else runs.
  pinMode(BUTTON_PIN, INPUT_PULLUP);

  Serial.begin(115200);
  delay(100);
  Serial.printf("\nVigilia gate module %s\n", FIRMWARE_VERSION);

  configureWatchdog();
  detectPendingRollback();
  gate::loadConfig(config);

  const gate::ConsoleHooks hooks = {localPulse, printStatus, prepareReboot};
  console.begin(config, hooks);

  const char* missing = gate::missingConfig(config);
  provisioned = (missing == nullptr);
  if (provisioned) {
    Serial.printf("[gate] role: %s, pulse %u ms\n", config.accessType.c_str(), config.pulseMs);
    hub.begin(config, onHubEvent);
  } else {
    Serial.printf("[gate] NOT provisioned: %s. Not connecting; type 'help'.\n", missing);
  }
}

void loop() {
  esp_task_wdt_reset();
  console.poll();
  pollButton();
  relay.tick();
  rollbackIfUnconfirmed();

  if (!provisioned) {
    return;
  }
  hub.loop();

  if (hub.isReady() && millis() - lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS) {
    sendHeartbeat();
  }
  if (otaPending) {
    runPendingOta();
  }
}
