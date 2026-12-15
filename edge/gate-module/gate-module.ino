// Vigilia gate module: one ESP32 driving one relay (dry contact in parallel
// to an existing push button) for either the vehicular gate or the pedestrian
// door. The role comes from the `accessType` setting, not from the code.
//
// Backend contract (namespace /hub): receives `hub:door_open` (fresh, de-duplicated
// commands only), `hub:ota` (signed images only) and `hub:config` (pulseMs
// only); emits `hub:heartbeat`, `hub:stateChanged` and `hub:error`.

#include <esp_ota_ops.h>
#include <esp_system.h>
#include <esp_task_wdt.h>

#include "gate_clock.h"
#include "gate_config.h"
#include "gate_relay.h"
#include "hub_link.h"
#include "ota_update.h"
#include "serial_console.h"
#include "version.h"

namespace {

constexpr uint8_t RELAY_PIN = gate::RELAY_PIN_NUMBER;   // IN1 of the relay module, active LOW.
constexpr uint8_t BUTTON_PIN = 0;   // On-board BOOT button, active LOW.
// BOOT button (local test pulse): live only right after power-up, where someone
// is physically at the box; later it could only be electrical noise or moisture
// next to the motor. A press must read LOW continuously for 300 ms, sampled
// every 10 ms; a gap between samples longer than 50 ms (blocked loop) restarts
// the count, so two stray reads can never add up to a pulse.
// The window only opens after a real power-up or EN reset (see localAccessOpen):
// never after a software / OTA / panic / watchdog / brownout reset.
constexpr uint64_t BUTTON_ENABLED_MS = 10ULL * 60ULL * 1000ULL;
constexpr uint32_t BUTTON_SAMPLE_MS = 10;
constexpr uint32_t BUTTON_HOLD_MS = 300;
constexpr uint32_t BUTTON_MAX_GAP_MS = 50;
constexpr uint16_t BUTTON_MIN_SAMPLES = 20;
constexpr uint32_t HEARTBEAT_INTERVAL_MS = 60000;
// Longest legitimate stall is a 5 s TCP connect inside the socket library;
// 30 s leaves ample margin while still rebooting a real hang.
constexpr uint32_t WATCHDOG_TIMEOUT_MS = 30000;
constexpr uint32_t REBOOT_FLUSH_MS = 500;
constexpr size_t MAX_VISIT_ID_BYTES = 64;
// A freshly OTA-flashed image must reach the backend within this time or the
// bootloader goes back to the previous image.
constexpr uint64_t ROLLBACK_DEADLINE_MS = 5ULL * 60ULL * 1000ULL;
// Defensive self-restart: a module that went this long without a successful
// `hub:connected` reboots once (relay forced off first). Measured on the 64-bit
// uptime, so it fires at most every 6 h and never in a fast loop.
constexpr uint64_t NO_BACKEND_REBOOT_MS = 6ULL * 60ULL * 60ULL * 1000ULL;
// Level-2 link recovery: if the backend is still unreachable after this long
// (counted from the last Ready or from boot) the module restarts. The threshold
// doubles for every consecutive restart caused by this (5 min, 10, 20, 40 ...), capped
// at NO_BACKEND_REBOOT_MS, so a Raspberry that is really off does not cause a
// fast reboot loop. The streak lives in RTC memory (no flash wear).
constexpr uint64_t LINK_REBOOT_BASE_MS = 5ULL * 60ULL * 1000ULL;
constexpr uint32_t LINK_REBOOT_STREAK_MAX = 31;
constexpr uint32_t LINK_RTC_MAGIC = 0x4C4B5254;  // "LKRT"
// A heartbeat acknowledgement only re-syncs the clock if it came back this fast
// (the server stamp is placed at the middle of the round trip).
constexpr uint64_t MAX_SYNC_RTT_MS = 3000;
// hub:config: at most 6 per minute; the new pulseMs applies in RAM at once but
// is persisted to NVS only after 60 s without further changes, and never more
// than one write every 10 minutes (flash wear).
constexpr size_t CONFIG_RATE_COUNT = 6;
constexpr uint64_t CONFIG_RATE_WINDOW_MS = 60ULL * 1000ULL;
constexpr uint64_t PULSE_PERSIST_QUIET_MS = 60ULL * 1000ULL;
constexpr uint64_t PULSE_PERSIST_MIN_INTERVAL_MS = 10ULL * 60ULL * 1000ULL;
// At least this long between two OTA signature verifications (each costs a few
// hundred ms of CPU), so a flood of hub:ota cannot delay door commands.
constexpr uint64_t OTA_MIN_INTERVAL_MS = 10ULL * 1000ULL;
// hub:reboot is accepted only after this much uptime (no reboot loops).
constexpr uint64_t REBOOT_MIN_UPTIME_MS = 10ULL * 60ULL * 1000ULL;

gate::GateConfig config;
gate::GateRelay relay;
gate::HubLink hub;
gate::SerialConsole console;

gate::ServerClock serverClock;
gate::CommandGuard commandGuard;

// Consecutive restarts caused by an unreachable backend. RTC_NOINIT survives
// software, panic and watchdog resets; a power-up leaves garbage, which the magic
// + check word turns into 0.
struct LinkRtcState {
  uint32_t magic;
  uint32_t streak;
  uint32_t check;
};
RTC_NOINIT_ATTR LinkRtcState linkRtc;

uint32_t linkRebootStreak() {
  if (linkRtc.magic != LINK_RTC_MAGIC || linkRtc.check != (linkRtc.magic ^ linkRtc.streak ^ 0xA5A5A5A5u) ||
      linkRtc.streak > LINK_REBOOT_STREAK_MAX) {
    return 0;
  }
  return linkRtc.streak;
}

void setLinkRebootStreak(uint32_t streak) {
  linkRtc.magic = LINK_RTC_MAGIC;
  linkRtc.streak = streak;
  linkRtc.check = LINK_RTC_MAGIC ^ streak ^ 0xA5A5A5A5u;
}

uint64_t linkRebootThresholdMs(uint32_t streak) {
  uint64_t threshold = LINK_REBOOT_BASE_MS;
  for (uint32_t i = 0; i < streak && threshold < NO_BACKEND_REBOOT_MS; ++i) {
    threshold *= 2;
  }
  return threshold < NO_BACKEND_REBOOT_MS ? threshold : NO_BACKEND_REBOOT_MS;
}

bool provisioned = false;
// True only on the first boot after an OTA, while the image is pending verify.
bool rollbackPending = false;
uint32_t lastHeartbeatMs = 0;
uint64_t lastReadyUptimeMs = 0;
uint32_t pendingAckId = 0;       // Heartbeat whose acknowledgement is awaited (0 = none).
uint64_t pendingAckSentMs = 0;

bool otaPending = false;
bool otaRunning = false;
gate::OtaRequest otaRequest;

bool cryptoSelfTestOk = false;
uint64_t lastSelfTestMs = 0;
bool bootAllowsLocalAccess = false;  // Reset reason was power-up or EN.
bool rebootRequested = false;
bool floorWritePending = false;  // A confirmed OTA whose version floor could not be stored yet.
bool otaEverQueued = false;
uint64_t lastOtaQueuedMs = 0;

uint64_t configTimes[CONFIG_RATE_COUNT] = {};
size_t configReceived = 0;
size_t configNext = 0;
bool pulseDirty = false;          // pulseMs in RAM differs from the stored one.
uint64_t pulseChangedMs = 0;
uint64_t lastPulseWriteMs = 0;
bool pulseEverWritten = false;

uint32_t buttonLastSampleMs = 0;
uint32_t buttonLowSinceMs = 0;
uint16_t buttonLowSamples = 0;
bool buttonArmed = false;   // Only after the pin was seen HIGH (a stuck-low pin never fires).
bool buttonRunActive = false;
bool buttonLatched = false;

}  // namespace

// Searchable marker: tools/sign-firmware.mjs refuses to sign an image whose
// marker differs from its file name. Referenced from setup() so the linker keeps it.
extern "C" const char VIGILIA_FW_MARKER[] __attribute__((used)) = "VIGILIA_FW=" FIRMWARE_VERSION_TEXT;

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

// Rejection of a backend command: `reason` is a stable machine-readable code and
// `commandId` (when the backend sent a sane one) is echoed so it can be matched.
void emitRejection(const char* message, const char* reason, const char* commandId) {
  Serial.printf("[gate] %s: %s\n", message, reason);
  JsonDocument body;
  body["error"] = message;
  body["reason"] = reason;
  body["accessType"] = config.accessType;
  if (commandId != nullptr) {
    body["commandId"] = commandId;
  }
  hub.emit("hub:error", body);
}

// `hub:error` "ota failed" with a machine-readable reason and the loop task's
// minimum free stack (to catch stack pressure around the update).
void emitOtaFailed(const char* reason) {
  Serial.printf("[gate] ota failed: %s\n", reason);
  JsonDocument body;
  body["error"] = "ota failed";
  body["reason"] = reason;
  body["accessType"] = config.accessType;
  body["minStackFree"] = uxTaskGetStackHighWaterMark(nullptr);
  hub.emit("hub:error", body);
}

const char* resetReasonName() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:
      return "poweron";
    case ESP_RST_EXT:
      return "external";
    case ESP_RST_SW:
      return "software";
    case ESP_RST_PANIC:
      return "panic";
    case ESP_RST_INT_WDT:
      return "int_wdt";
    case ESP_RST_TASK_WDT:
      return "task_wdt";
    case ESP_RST_WDT:
      return "wdt";
    case ESP_RST_DEEPSLEEP:
      return "deepsleep";
    case ESP_RST_BROWNOUT:
      return "brownout";
    default:
      return "unknown";
  }
}

// Server clock carried by `hub:connected` / the heartbeat acknowledgement: an
// epoch in milliseconds (number) or an ISO-8601 UTC string.
bool readServerTime(JsonVariantConst value, int64_t& epochMs) {
  if (value.is<const char*>()) {
    return gate::parseIso8601Utc(value.as<const char*>(), epochMs);
  }
  if (value.is<double>()) {
    const double number = value.as<double>();
    if (!isfinite(number) || number <= 0 || number > 9.0e15) {
      return false;
    }
    epochMs = static_cast<int64_t>(number);
    return true;
  }
  return false;
}

void syncClockFromConnected(JsonVariantConst payload) {
  int64_t serverMs = 0;
  if (readServerTime(payload["serverTime"], serverMs) && serverClock.sync(serverMs, uptimeMs())) {
    Serial.println("[gate] clock synchronized from hub:connected");
  } else {
    Serial.println("[gate] hub:connected carried no usable serverTime");
  }
}

// The heartbeat is sent with an ack id: the answer carries the server time, which
// keeps the clock from drifting away during a connection that lasts weeks.
void syncClockFromAck(JsonVariantConst payload) {
  if (pendingAckId == 0 || hub.lastAckId() != pendingAckId) {
    return;
  }
  pendingAckId = 0;
  const uint64_t now = uptimeMs();
  const uint64_t rtt = now - pendingAckSentMs;
  int64_t serverMs = 0;
  if (rtt <= MAX_SYNC_RTT_MS && readServerTime(payload["serverTime"], serverMs)) {
    serverClock.sync(serverMs, pendingAckSentMs + rtt / 2);
  }
}

void sendHeartbeat() {
  JsonDocument body;
  body["uptime"] = uptimeMs();  // Milliseconds, as the gateway expects.
  body["status"] = "active";
  body["firmwareVersion"] = FIRMWARE_VERSION;
  body["accessType"] = config.accessType;
  body["rssi"] = hub.rssi();
  body["freeHeap"] = ESP.getFreeHeap();
  body["resetReason"] = resetReasonName();
  body["timeSynced"] = serverClock.isSynced();
  body["cryptoSelfTest"] = cryptoSelfTestOk;
  body["versionFloor"] = gate::versionFloor();  // "" until a OTA was confirmed.
  const esp_partition_t* nextSlot = esp_ota_get_next_update_partition(nullptr);
  body["otaSlotBytes"] = (nextSlot != nullptr) ? nextSlot->size : 0u;  // 0x1E0000 on the current table.
  body["wifiRecoveries"] = hub.wifiRecoveries();
  body["radioResetFailed"] = hub.radioResetFailed();
  body["linkRebootStreak"] = linkRebootStreak();
  body["lastScanCount"] = hub.lastScanCount();
  body["lastDisconnectReason"] = hub.lastDisconnectReason();
  body["cfgStorage"] = gate::configStorageName();
  body["cfgSource"] = gate::configSourceName();  // Where this boot's provisioning was loaded from.
  body["cfgCopies"] = gate::configCopies();      // Complete copies after the boot repair (0, 1 or 2).
  body["minFreeHeap"] = ESP.getMinFreeHeap();
  body["maxAllocHeap"] = ESP.getMaxAllocHeap();
  body["minStackFree"] = uxTaskGetStackHighWaterMark(nullptr);  // Bytes, loop task.
  uint32_t ackId = 0;
  const uint64_t sentAt = uptimeMs();
  if (hub.emitWithAck("hub:heartbeat", body, ackId)) {
    pendingAckId = ackId;
    pendingAckSentMs = sentAt;
  }
  lastHeartbeatMs = millis();
}

void sendOnline() {
  JsonDocument body;
  body["firmwareVersion"] = FIRMWARE_VERSION;
  body["accessType"] = config.accessType;
  emitState("online", body);
}

// Single entry point for every pulse, whatever triggered it. `visitId` and
// `commandId` (nullable) are only read while this call runs.
void requestPulse(const char* source, const char* visitId = nullptr, const char* commandId = nullptr) {
  const gate::PulseResult result = relay.pulse(config.pulseMs);
  JsonDocument body;
  body["accessType"] = config.accessType;
  body["source"] = source;
  if (visitId != nullptr && visitId[0] != '\0') {
    body["visitId"] = visitId;
  }
  if (commandId != nullptr) {
    body["commandId"] = commandId;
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

// Pulses only for a command that is fresh (issuedAt within +-15 s of the
// estimated server time), carries a new commandId and targets this module.
// Anything else fails closed: the relay is not touched and `hub:error` says why.
void onDoorOpen(JsonVariantConst payload) {
  const char* commandId = payload["commandId"].is<const char*>() ? payload["commandId"].as<const char*>() : nullptr;
  const char* echoId = (commandId != nullptr && strlen(commandId) <= gate::COMMAND_ID_MAX_BYTES) ? commandId : nullptr;

  const char* type = payload["type"].is<const char*>() ? payload["type"].as<const char*>() : nullptr;
  if (type == nullptr || config.accessType != type) {
    emitRejection("door_open ignored: type does not match accessType", "type_mismatch", echoId);
    return;
  }
  if (otaRunning) {
    emitRejection("door_open ignored: firmware update in progress", "busy_ota", echoId);
    return;
  }

  JsonVariantConst issuedAt = payload["issuedAt"];
  const bool hasIssuedAt = issuedAt.is<double>();
  const gate::CommandVerdict verdict = commandGuard.admit(
      commandId, hasIssuedAt, hasIssuedAt ? issuedAt.as<double>() : 0.0, serverClock, uptimeMs());
  if (verdict != gate::CommandVerdict::Accept) {
    emitRejection("door_open rejected", gate::verdictReason(verdict), echoId);
    return;
  }

  const char* visitId = payload["visitId"].is<const char*>() ? payload["visitId"].as<const char*>() : nullptr;
  if (visitId != nullptr && strlen(visitId) > MAX_VISIT_ID_BYTES) {
    visitId = nullptr;
  }
  requestPulse("backend", visitId, commandId);
}

// `hub:config`: the ONLY remotely adjustable setting is the pulse length.
// Network, hubId, secret and accessType can never be changed from here.
// The value applies in RAM immediately; persistence is budgeted (see
// persistPulseIfDue): after an unexpected reboot the previously stored value
// is the one in force.
void onConfigCommand(JsonVariantConst payload) {
  const uint64_t now = uptimeMs();
  if (configReceived == CONFIG_RATE_COUNT && now - configTimes[configNext] < CONFIG_RATE_WINDOW_MS) {
    emitRejection("config rejected", "config_rate_limited", nullptr);
    return;
  }
  configTimes[configNext] = now;
  configNext = (configNext + 1) % CONFIG_RATE_COUNT;
  if (configReceived < CONFIG_RATE_COUNT) {
    ++configReceived;
  }

  if (otaRunning) {
    emitRejection("config rejected", "busy_ota", nullptr);
    return;
  }
  JsonVariantConst requested = payload["pulseMs"];
  if (!requested.is<int>()) {
    emitRejection("config rejected", "config_invalid", nullptr);
    return;
  }
  const int pulseMs = requested.as<int>();
  if (pulseMs < static_cast<int>(gate::MIN_CONFIG_PULSE_MS) || pulseMs > static_cast<int>(gate::MAX_CONFIG_PULSE_MS)) {
    emitRejection("config rejected", "config_invalid", nullptr);
    return;
  }
  if (pulseMs != config.pulseMs) {
    config.pulseMs = static_cast<uint16_t>(pulseMs);
    pulseDirty = true;
    pulseChangedMs = now;
  }
  Serial.printf("[gate] pulseMs set to %u (RAM; stored later)\n", config.pulseMs);
  JsonDocument body;
  body["pulseMs"] = config.pulseMs;
  emitState("config_updated", body);
}

// Writes the remotely set pulseMs to NVS once it has been stable for 60 s and at
// most once every 10 minutes.
void persistPulseIfDue() {
  if (!pulseDirty) {
    return;
  }
  const uint64_t now = uptimeMs();
  if (now - pulseChangedMs < PULSE_PERSIST_QUIET_MS ||
      (pulseEverWritten && now - lastPulseWriteMs < PULSE_PERSIST_MIN_INTERVAL_MS)) {
    return;
  }
  String error;
  const uint16_t value = config.pulseMs;
  if (gate::setConfigValue(config, "pulseMs", String(value), error)) {
    Serial.printf("[gate] pulseMs %u stored\n", value);
    pulseDirty = false;
  } else {
    // Keep it dirty: the next allowed window (10 min) retries instead of losing it.
    Serial.printf("[gate] pulseMs store failed (will retry): %s\n", error.c_str());
  }
  pulseEverWritten = true;
  lastPulseWriteMs = now;
}

void onOtaCommand(JsonVariantConst payload) {
  // A pending image must not be replaced before it proved itself, and an image
  // whose crypto is broken must not be asked to verify anything.
  if (rollbackPending) {
    emitRejection("ota rejected", "rollback_pending", nullptr);
    return;
  }
  if (!cryptoSelfTestOk) {
    // A failure is not cached forever: re-run it (at most every 10 s) and decide
    // with the fresh result; the heartbeat reflects the updated value.
    if (uptimeMs() - lastSelfTestMs >= OTA_MIN_INTERVAL_MS) {
      cryptoSelfTestOk = gate::runCryptoSelfTest();
      lastSelfTestMs = uptimeMs();
      Serial.printf("[gate] crypto self-test re-run: %s\n", cryptoSelfTestOk ? "ok" : "FAILED");
    }
    if (!cryptoSelfTestOk) {
      emitRejection("ota rejected", "crypto_selftest_failed", nullptr);
      return;
    }
  }
  if (otaPending || otaRunning) {
    emitError("ota ignored: another update is in progress");
    return;
  }
  gate::OtaRequest request;
  request.version = payload["version"] | "";
  request.file = payload["file"] | "";
  request.sha256 = payload["sha256"] | "";
  request.size = payload["size"] | 0u;
  request.signature = payload["signature"] | "";

  // The socket callback only checks the FORMAT and queues; the ECDSA verification
  // (and so every download) happens in loop(), once per OTA and no more often
  // than every 10 s. Nothing is downloaded or written to flash for a request
  // whose signature does not verify.
  const char* invalid = gate::validateOtaRequest(request);
  if (invalid == nullptr && otaEverQueued && uptimeMs() - lastOtaQueuedMs < OTA_MIN_INTERVAL_MS) {
    emitRejection("ota rejected", "ota_rate_limited", nullptr);
    return;
  }
  if (invalid != nullptr) {
    const bool signatureProblem =
        strcmp(invalid, gate::OTA_SIGNATURE_MISSING) == 0 || strcmp(invalid, gate::OTA_SIGNATURE_INVALID) == 0;
    if (signatureProblem) {
      emitOtaFailed(invalid);
    } else {
      emitError("ota rejected", "reason", invalid);
    }
    return;
  }
  otaRequest = request;
  otaPending = true;
  otaEverQueued = true;
  lastOtaQueuedMs = uptimeMs();
}

// Confirms a pending OTA image (cancels the bootloader rollback) only when the
// crypto self-test passed. `rollbackPending` is cleared only if the IDF call
// succeeded; otherwise the next hub:connected tries again. The version floor is
// stored once per confirmed OTA.
void confirmPendingImage() {
  if (rollbackPending) {
    if (!cryptoSelfTestOk) {
      // A single false negative must not cost the image: re-run before deciding.
      cryptoSelfTestOk = gate::runCryptoSelfTest();
      lastSelfTestMs = uptimeMs();
      Serial.printf("[gate] crypto self-test re-run before confirming: %s\n", cryptoSelfTestOk ? "ok" : "FAILED");
    }
    if (!cryptoSelfTestOk) {
      Serial.println("[gate] image NOT confirmed: crypto self-test failed, rollback will revert it");
      return;
    }
    const esp_err_t result = esp_ota_mark_app_valid_cancel_rollback();
    if (result != ESP_OK) {
      Serial.printf("[gate] could not confirm the image (err %d); will retry\n", static_cast<int>(result));
      emitRejection("firmware confirmation failed", "confirm_failed", nullptr);
      return;
    }
    rollbackPending = false;
    floorWritePending = true;
    Serial.println("[gate] new firmware confirmed, rollback cancelled");
  }
  if (floorWritePending) {
    if (gate::persistConfirmedVersion(FIRMWARE_VERSION)) {
      floorWritePending = false;
    } else {
      Serial.println("[gate] version floor not stored; will retry");
      emitRejection("version floor not stored", "floor_write_failed", nullptr);
    }
  }
}

// `hub:reboot`: lifeline for a stuck sealed module. Only after 10 minutes of
// uptime, never during an update or with an image pending confirmation. The
// restart itself runs from loop() (never inside the socket callback).
void onRebootCommand() {
  const char* rejection = nullptr;
  if (uptimeMs() < REBOOT_MIN_UPTIME_MS) {
    rejection = "reboot rejected: uptime below 10 minutes";
  } else if (otaRunning || otaPending) {
    rejection = "reboot rejected: firmware update in progress";
  } else if (rollbackPending) {
    rejection = "reboot rejected: new firmware pending confirmation";
  }
  if (rejection != nullptr) {
    emitRejection(rejection, "reboot_rejected", nullptr);
    return;
  }
  relay.forceOff();
  JsonDocument body;
  emitState("rebooting", body);
  rebootRequested = true;
}

// After the link came back through a radio reset and/or a level-2 restart, tell
// the backend how long it was down and what the radio saw; then clear the streak.
void reportLinkRecovery(uint64_t wifiDownMs, bool wifiRecovered) {
  const uint32_t streak = linkRebootStreak();
  if (wifiRecovered || streak > 0) {
    JsonDocument body;
    // After a restart the previous outage is unknown: report the time since boot.
    body["downMs"] = wifiRecovered ? wifiDownMs : uptimeMs();
    body["wifiRecoveries"] = hub.wifiRecoveries();
    body["linkRebootStreak"] = streak;
    body["lastScanCount"] = hub.lastScanCount();
    body["lastDisconnectReason"] = hub.lastDisconnectReason();
    emitState("link_recovered", body);
  }
  if (streak > 0) {
    setLinkRebootStreak(0);
  }
}

void onHubEvent(const char* event, JsonVariantConst payload) {
  if (strcmp(event, "hub:connected") == 0) {
    syncClockFromConnected(payload);
    lastReadyUptimeMs = uptimeMs();
    uint64_t wifiRecoveredDownMs = 0;
    const bool wifiRecovered = hub.takeRecoveryReport(wifiRecoveredDownMs);
    if (!cryptoSelfTestOk) {
      emitRejection("crypto self-test failed", "crypto_selftest_failed", nullptr);
    }
    confirmPendingImage();
    sendOnline();
    reportLinkRecovery(wifiRecoveredDownMs, wifiRecovered);
    sendHeartbeat();
  } else if (strcmp(event, "hub:door_open") == 0) {
    onDoorOpen(payload);
  } else if (strcmp(event, "hub:ota") == 0) {
    onOtaCommand(payload);
  } else if (strcmp(event, "hub:config") == 0) {
    onConfigCommand(payload);
  } else if (strcmp(event, "hub:reboot") == 0) {
    onRebootCommand();
  } else if (strcmp(event, "hub:ack") == 0) {
    syncClockFromAck(payload);
  }
}

void keepAlive() {
  esp_task_wdt_reset();
  relay.tick();
  hub.loop();
}

// The signature verified: only now may a running pulse be cut short.
void onOtaVerified() { relay.forceOff(); }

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

  // runOtaUpdate verifies the signature first (a badly signed hub:ota must not cut
  // a pulse in progress), then calls onOtaVerified and reports 0 %.
  const gate::OtaHooks hooks = {keepAlive, reportOtaProgress, onOtaVerified};
  const char* failure = gate::runOtaUpdate(otaRequest, *net, config, hooks);
  otaRunning = false;

  if (failure != nullptr) {
    relay.forceOff();
    emitOtaFailed(failure);
    return;
  }

  JsonDocument done;
  done["version"] = otaRequest.version;
  done["minStackFree"] = uxTaskGetStackHighWaterMark(nullptr);
  emitState("ota_rebooting", done);
  const uint32_t flushStartedMs = millis();
  while (millis() - flushStartedMs < REBOOT_FLUSH_MS) {  // Let the last event leave before restarting.
    keepAlive();
    delay(20);
  }
  relay.forceOff();
  ESP.restart();
}

// True for the first 10 minutes after a real power-up or EN reset. Gates the BOOT
// button and the mutating serial commands (pulse, set, clear, reboot).
bool localAccessOpen() { return bootAllowsLocalAccess && uptimeMs() < BUTTON_ENABLED_MS; }

void pollButton() {
  if (!localAccessOpen()) {
    return;
  }
  const uint32_t now = millis();
  const uint32_t gap = now - buttonLastSampleMs;
  if (gap < BUTTON_SAMPLE_MS) {
    return;
  }
  buttonLastSampleMs = now;

  if (digitalRead(BUTTON_PIN) != LOW) {
    buttonArmed = true;
    buttonRunActive = false;
    buttonLatched = false;
    return;
  }
  if (!buttonArmed || buttonLatched) {
    return;
  }
  if (!buttonRunActive || gap > BUTTON_MAX_GAP_MS) {  // New run, or the loop was blocked.
    buttonRunActive = true;
    buttonLowSinceMs = now;
    buttonLowSamples = 1;
    return;
  }
  ++buttonLowSamples;
  if (now - buttonLowSinceMs >= BUTTON_HOLD_MS && buttonLowSamples >= BUTTON_MIN_SAMPLES) {
    buttonLatched = true;  // One pulse per press: release before the next.
    requestPulse("local");
  }
}

void printStatus(Print& out) {
  out.printf("link: %s, rssi %d dBm, free heap %lu, time synced: %s, last reset: %s, crypto self-test: %s\n",
             hub.stateName(), hub.rssi(), static_cast<unsigned long>(ESP.getFreeHeap()),
             serverClock.isSynced() ? "yes" : "no", resetReasonName(), cryptoSelfTestOk ? "ok" : "FAILED");
  out.printf("radio resets that failed to return to STA: %lu\n", static_cast<unsigned long>(hub.radioResetFailed()));
  out.printf("link recovery: radio resets %lu, restart streak %lu, last scan saw %d networks, last disconnect reason %lu\n",
             static_cast<unsigned long>(hub.wifiRecoveries()), static_cast<unsigned long>(linkRebootStreak()),
             hub.lastScanCount(), static_cast<unsigned long>(hub.lastDisconnectReason()));
  out.printf("local access (BOOT button, set/clear/pulse/reboot): %s\n", localAccessOpen() ? "OPEN" : "locked");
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
  if (rollbackPending && uptimeMs() > ROLLBACK_DEADLINE_MS) {
    Serial.println("[gate] new firmware never reached the backend: rolling back");
    Serial.flush();
    relay.forceOff();
    esp_ota_mark_app_invalid_rollback_and_reboot();
    // Only reached if the call failed. Any reset while the image is still
    // PENDING_VERIFY makes the bootloader revert it, so restart.
    relay.forceOff();
    ESP.restart();
  }
}

// Reboots a module that has been unable to register with the backend for
// the (escalating) threshold. It never fires while a fresh OTA image awaits
// confirmation (any reboot then would roll the image back; the 5 min rollback
// deadline owns that case) nor during an update.
void rebootIfBackendUnreachable() {
  if (hub.isReady()) {
    lastReadyUptimeMs = uptimeMs();
    return;
  }
  // Not while the local access window is open: a technician at the box with the backend down
  // must not lose the serial console (a software restart would not reopen the window).
  if (rollbackPending || otaRunning || localAccessOpen()) {
    return;
  }
  const uint32_t streak = linkRebootStreak();
  const uint64_t threshold = linkRebootThresholdMs(streak);
  if (uptimeMs() - lastReadyUptimeMs < threshold) {
    return;
  }
  // threshold == NO_BACKEND_REBOOT_MS (6 h) is the final safety net.
  setLinkRebootStreak(streak < LINK_REBOOT_STREAK_MAX ? streak + 1 : streak);
  Serial.printf("[gate] no backend for %lu min: restarting to recover the link (streak %lu)\n",
                static_cast<unsigned long>(threshold / 60000ULL), static_cast<unsigned long>(streak + 1));
  Serial.flush();
  relay.forceOff();
  ESP.restart();
}

// Executes a requested hub:reboot: lets the `rebooting` event leave, relay off, restart.
void performRequestedReboot() {
  if (!rebootRequested) {
    return;
  }
  const uint32_t startedMs = millis();
  while (millis() - startedMs < REBOOT_FLUSH_MS) {
    keepAlive();
    delay(20);
  }
  relay.forceOff();
  Serial.println("[gate] remote reboot");
  Serial.flush();
  ESP.restart();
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
  Serial.printf("\nVigilia gate module %s (%s)\n", FIRMWARE_VERSION, VIGILIA_FW_MARKER);

  configureWatchdog();
  detectPendingRollback();
  // A power-up or EN reset opens the 10-minute local window; software, OTA, panic,
  // watchdog and brownout resets do not.
  const esp_reset_reason_t reason = esp_reset_reason();
  bootAllowsLocalAccess = (reason == ESP_RST_POWERON || reason == ESP_RST_EXT);
  if (reason == ESP_RST_POWERON) {
    setLinkRebootStreak(0);  // RTC memory is garbage after a power-up.
  }
  // A non-pending image whose version floor was not stored (power loss between
  // confirming and writing) repairs it at the first hub:connected.
  floorWritePending = !rollbackPending;
  gate::loadConfig(config);
  gate::loadVersionFloor();
  cryptoSelfTestOk = gate::runCryptoSelfTest();
  Serial.printf("[gate] crypto self-test: %s; version floor: %s\n", cryptoSelfTestOk ? "ok" : "FAILED",
                gate::versionFloor().length() > 0 ? gate::versionFloor().c_str() : "(none)");

  const gate::ConsoleHooks hooks = {localPulse, printStatus, prepareReboot, localAccessOpen};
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
    delay(1);
    return;
  }
  hub.loop();
  rebootIfBackendUnreachable();
  persistPulseIfDue();
  performRequestedReboot();

  if (hub.isReady() && millis() - lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS) {
    sendHeartbeat();
  }
  if (otaPending) {
    runPendingOta();
  }
  delay(1);  // Yield: do not spin the core at 100 % inside a sealed box.
}
