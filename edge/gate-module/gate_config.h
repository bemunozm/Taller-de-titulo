#pragma once

#include <Arduino.h>

namespace gate {

constexpr uint16_t DEFAULT_PULSE_MS = 500;
constexpr uint16_t MIN_CONFIG_PULSE_MS = 100;
constexpr uint16_t MAX_CONFIG_PULSE_MS = 1000;
constexpr size_t NET_PROFILE_COUNT = 2;

// One WiFi network plus the backend endpoint reachable through it.
struct NetProfile {
  String ssid;
  String psk;
  String host;
  uint16_t port = 0;

  bool isUsable() const { return ssid.length() > 0 && psk.length() > 0 && host.length() > 0 && port > 0; }
};

struct GateConfig {
  NetProfile net[NET_PROFILE_COUNT];
  String hubId;
  String hubSecret;
  String accessType;  // "vehicular" (gate) or "pedestrian" (door)
  uint16_t pulseMs = DEFAULT_PULSE_MS;
};

// Reads the configuration from NVS. Invalid stored values are dropped.
void loadConfig(GateConfig& cfg);

// Returns a description of what is missing for the module to connect, or
// nullptr when it is fully provisioned.
const char* missingConfig(const GateConfig& cfg);

// Validates, stores in NVS and applies a value. Returns false and fills
// `error` when the key is unknown or the value is invalid.
bool setConfigValue(GateConfig& cfg, const String& key, const String& value, String& error);

// Removes a key from NVS and resets it in memory.
bool clearConfigValue(GateConfig& cfg, const String& key, String& error);

// Prints the configuration with secrets masked.
void printConfig(GateConfig& cfg, Print& out);

// Lists the accepted keys, one per line.
void printConfigKeys(Print& out);

}  // namespace gate
