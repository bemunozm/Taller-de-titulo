#pragma once

#include <Arduino.h>

namespace gate {

// Absolute upper bound for a relay pulse, enforced in code no matter what the
// stored configuration says.
constexpr uint16_t RELAY_HARD_CAP_MS = 1000;
// Minimum rest time between the end of a pulse and the next one.
constexpr uint32_t RELAY_COOLDOWN_MS = 2000;

// GPIO of the relay module's IN1. A compile-time constant on purpose: the panic
// callback must not depend on any RAM variable.
constexpr uint8_t RELAY_PIN_NUMBER = 26;
static_assert(RELAY_PIN_NUMBER < 32, "the panic callback uses the GPIO 0-31 set-bit register");

enum class PulseResult { Started, Busy, Cooldown };

// Drives one active-low relay (LOW = contact closed) as a momentary push.
// The release is scheduled on an esp_timer, which runs in its own task, so a
// blocking call in loop() (e.g. a slow TCP connect) can never keep the contact
// closed past the pulse length. tick() is a second, loop-side safety net.
class GateRelay {
 public:
  // Drives the pin HIGH (contact open) before switching it to OUTPUT, so the
  // relay never glitches at boot.
  void begin(uint8_t pin);

  // Closes the contact for the configured duration (clamped to the hard cap).
  PulseResult pulse(uint16_t requestedMs);

  // Opens the contact immediately and cancels any pending pulse.
  void forceOff();

  // Loop-side backstop: opens the contact if the pulse overstayed.
  void tick();

  uint16_t lastDurationMs() const { return durationMs_; }

 private:
  static void onTimer(void* self);
  void release();

  uint8_t pin_ = 0;
  uint16_t durationMs_ = 0;
  volatile bool active_ = false;
  volatile uint32_t startedAtMs_ = 0;
  volatile uint32_t releasedAtMs_ = 0;
  bool everPulsed_ = false;
  void* timer_ = nullptr;
};

}  // namespace gate
