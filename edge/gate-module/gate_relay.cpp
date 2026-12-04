#include "gate_relay.h"

#include <driver/gpio.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <soc/gpio_reg.h>
#include <soc/soc.h>

namespace gate {

namespace {
constexpr uint16_t MIN_PULSE_MS = 50;

volatile uint8_t shutdownPin = 0;
volatile bool shutdownPinSet = false;

// Runs on every orderly restart (ESP.restart, esp_restart, OTA reboot, rollback
// reboot): leaves the contact open before the chip resets.
void openRelayOnShutdown() {
  if (shutdownPinSet) {
    gpio_set_level(static_cast<gpio_num_t>(shutdownPin), 1);
  }
}

// Called by the arduino-esp32 core from __wrap_esp_panic_handler (esp32-hal-misc.c),
// i.e. in panic context on the faulting core: exception, abort(), task / interrupt
// watchdog panic. A panic ends in a CPU reset that does NOT reset the GPIO domain,
// so without this the pin would keep its LOW level (contact closed) through the
// panic printout, the bootloader and the boot: seconds, far above the 1000 ms cap.
// It must not block nor take locks, so it writes the set-bit register directly
// (GPIO 0-31 only; the relay pin is 26) and lives in IRAM so it runs even if the
// flash cache is unavailable. (The core runs a short stack walk before calling it.)
// A brownout or hardware (RTC) watchdog reset resets the GPIO domain itself and
// never reaches this code.
void IRAM_ATTR openRelayOnPanic(arduino_panic_info_t*, void*) {
  // Compile-time pin; harmless even if the pin was never set up as an output.
  *reinterpret_cast<volatile uint32_t*>(GPIO_OUT_W1TS_REG) = 1UL << RELAY_PIN_NUMBER;
}
}  // namespace

void GateRelay::begin(uint8_t pin) {
  pin_ = pin;
  // In arduino-esp32 3.x digitalWrite() on a pin that is not yet an output does
  // nothing, so the inactive level is latched with the IDF GPIO API first: the
  // pull-up holds the line high and the output register already says HIGH when
  // the output driver is enabled (no LOW glitch at boot).
  const gpio_num_t gpio = static_cast<gpio_num_t>(pin_);
  gpio_pullup_en(gpio);
  gpio_set_level(gpio, 1);
  pinMode(pin_, OUTPUT);
  gpio_set_level(gpio, 1);
  digitalWrite(pin_, HIGH);
  shutdownPin = pin_;
  shutdownPinSet = true;
  esp_register_shutdown_handler(openRelayOnShutdown);
  set_arduino_panic_handler(openRelayOnPanic, nullptr);

  const esp_timer_create_args_t args = {
      .callback = &GateRelay::onTimer,
      .arg = this,
      .dispatch_method = ESP_TIMER_TASK,
      .name = "relay_off",
      .skip_unhandled_events = false,
  };
  esp_timer_handle_t handle = nullptr;
  if (esp_timer_create(&args, &handle) == ESP_OK) {
    timer_ = handle;
  }
}

PulseResult GateRelay::pulse(uint16_t requestedMs) {
  if (timer_ == nullptr) {
    forceOff();  // No release timer means no safe pulse.
    return PulseResult::Busy;
  }
  if (active_) {
    return PulseResult::Busy;
  }
  const uint32_t now = millis();
  if (everPulsed_ && (now - releasedAtMs_) < RELAY_COOLDOWN_MS) {
    return PulseResult::Cooldown;
  }

  durationMs_ = constrain(requestedMs, MIN_PULSE_MS, RELAY_HARD_CAP_MS);
  startedAtMs_ = now;
  active_ = true;
  everPulsed_ = true;
  digitalWrite(pin_, LOW);
  if (esp_timer_start_once(static_cast<esp_timer_handle_t>(timer_),
                           static_cast<uint64_t>(durationMs_) * 1000ULL) != ESP_OK) {
    forceOff();  // Could not schedule the release: do not leave it closed.
    return PulseResult::Busy;
  }
  return PulseResult::Started;
}

void GateRelay::forceOff() {
  if (timer_ != nullptr) {
    esp_timer_stop(static_cast<esp_timer_handle_t>(timer_));
  }
  release();
}

void GateRelay::tick() {
  if (active_ && (millis() - startedAtMs_) >= durationMs_) {
    release();
  }
}

void GateRelay::onTimer(void* self) {
  static_cast<GateRelay*>(self)->release();
}

// Idempotent: safe to call from the timer task and from loop() at once.
void GateRelay::release() {
  digitalWrite(pin_, HIGH);
  if (active_) {
    releasedAtMs_ = millis();  // Before clearing active_: pulse() never sees a stale value.
    active_ = false;
  }
}

}  // namespace gate
