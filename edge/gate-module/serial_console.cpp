#include "serial_console.h"

#include "version.h"

namespace gate {

namespace {
constexpr size_t MAX_LINE_BYTES = 200;

// Splits off the first space-delimited token; the remainder (which may itself
// contain spaces, e.g. a WiFi name) is left in `rest`.
String takeToken(String& rest) {
  rest.trim();
  const int space = rest.indexOf(' ');
  if (space < 0) {
    const String token = rest;
    rest = "";
    return token;
  }
  const String token = rest.substring(0, space);
  rest = rest.substring(space + 1);
  while (rest.length() > 0 && rest[0] == ' ') {
    rest.remove(0, 1);
  }
  return token;
}
}  // namespace

void SerialConsole::begin(GateConfig& cfg, const ConsoleHooks& hooks) {
  cfg_ = &cfg;
  hooks_ = hooks;
  line_.reserve(MAX_LINE_BYTES);
}

void SerialConsole::poll() {
  while (Serial.available() > 0) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\r' || c == '\n') {
      if (overflowed_) {
        Serial.println("error: line too long, discarded");
      } else if (line_.length() > 0) {
        execute(line_);
      }
      line_ = "";
      overflowed_ = false;
    } else if (c == '\b' || c == 0x7F) {
      if (line_.length() > 0) {
        line_.remove(line_.length() - 1);
      }
    } else if (line_.length() < MAX_LINE_BYTES) {
      line_ += c;
    } else {
      overflowed_ = true;
    }
  }
}

void SerialConsole::execute(String line) {
  String rest = line;
  const String command = takeToken(rest);

  const bool mutating = command == "set" || command == "clear" || command == "pulse" || command == "reboot";
  if (mutating && (hooks_.localAccessOpen == nullptr || !hooks_.localAccessOpen())) {
    Serial.println("locked: set/clear/pulse/reboot only work in the 10 minutes after a power-up or EN reset.");
    Serial.println("Reset the module with the EN button or by cutting its power, then retry; 'show' and 'help' always work.");
    return;
  }

  if (command == "help") {
    printHelp();
  } else if (command == "show") {
    Serial.printf("firmware %s\n", FIRMWARE_VERSION);
    printConfig(*cfg_, Serial);
    const char* missing = missingConfig(*cfg_);
    Serial.printf("provisioned: %s\n", missing == nullptr ? "yes" : missing);
    hooks_.printStatus(Serial);
  } else if (command == "set") {
    const String key = takeToken(rest);
    String error;
    if (key.length() == 0 || rest.length() == 0) {
      Serial.println("usage: set <key> <value>");
    } else if (setConfigValue(*cfg_, key, rest, error)) {
      Serial.printf("ok: %s saved (reboot to apply)\n", key.c_str());
    } else {
      Serial.printf("error: %s\n", error.c_str());
    }
  } else if (command == "clear") {
    const String key = takeToken(rest);
    String error;
    if (key.length() == 0) {
      Serial.println("usage: clear <key>");
    } else if (clearConfigValue(*cfg_, key, error)) {
      Serial.printf("ok: %s cleared (reboot to apply)\n", key.c_str());
    } else {
      Serial.printf("error: %s\n", error.c_str());
    }
  } else if (command == "pulse") {
    hooks_.localPulse();
  } else if (command == "reboot") {
    Serial.println("rebooting...");
    Serial.flush();
    hooks_.prepareReboot();
    ESP.restart();
  } else {
    Serial.println("unknown command (try 'help')");
  }
}

void SerialConsole::printHelp() {
  Serial.println("commands:");
  Serial.println("  help                 this text");
  Serial.println("  show                 configuration (secrets masked) and link state");
  Serial.println("  set <key> <value>    validate and store a value in NVS");
  Serial.println("  clear <key>          remove a value");
  Serial.println("  pulse                local test pulse (same as the BOOT button)");
  Serial.println("  reboot               restart the module");
  Serial.println("set/clear/pulse/reboot are locked unless the module was just powered up or reset with EN (10 min window).");
  Serial.println("keys:");
  printConfigKeys(Serial);
}

}  // namespace gate
