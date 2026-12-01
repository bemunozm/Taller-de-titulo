#include "gate_relay.h"

#include <esp_timer.h>

namespace gate {

namespace {
constexpr uint16_t MIN_PULSE_MS = 50;
}

void GateRelay::begin(uint8_t pin) {
  pin_ = pin;
  digitalWrite(pin_, HIGH);  // Level first: contact open before the pin drives.
  pinMode(pin_, OUTPUT);
  digitalWrite(pin_, HIGH);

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
    active_ = false;
    releasedAtMs_ = millis();
  }
}

}  // namespace gate
