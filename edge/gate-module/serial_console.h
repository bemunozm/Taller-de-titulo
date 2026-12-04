#pragma once

#include <Arduino.h>

#include "gate_config.h"

namespace gate {

// Actions the console cannot perform on its own.
struct ConsoleHooks {
  void (*localPulse)();          // `pulse`: same as pressing the BOOT button.
  void (*printStatus)(Print&);   // Runtime state appended to `show`.
  void (*prepareReboot)();       // Called right before `reboot` (relay off).
  bool (*localAccessOpen)();     // True while `pulse`, `set`, `clear` and `reboot` are allowed.
};

// Line-based provisioning console on the USB serial port (115200 baud).
// poll() is non-blocking: it consumes whatever bytes are available.
class SerialConsole {
 public:
  void begin(GateConfig& cfg, const ConsoleHooks& hooks);
  void poll();

 private:
  void execute(String line);
  void printHelp();

  GateConfig* cfg_ = nullptr;
  ConsoleHooks hooks_{};
  String line_;
  bool overflowed_ = false;
};

}  // namespace gate
