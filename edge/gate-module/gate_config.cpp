#include "gate_config.h"

#include <Preferences.h>

namespace gate {

namespace {

constexpr const char* NVS_NAMESPACE = "gate";
constexpr size_t HUB_ID_MAX = 64;
constexpr size_t HUB_SECRET_MIN = 8;
constexpr size_t HUB_SECRET_MAX = 128;
constexpr size_t SSID_MAX = 32;
constexpr size_t PSK_MIN = 8;
constexpr size_t PSK_MAX = 63;
constexpr size_t HOST_MAX = 63;

enum class Kind { Ssid, Psk, Host, Port, HubId, HubSecret, AccessType, PulseMs };

struct KeyDef {
  const char* name;  // Also the NVS key (NVS limits keys to 15 chars).
  Kind kind;
  String* (*text)(GateConfig&);      // Set for text values.
  uint16_t* (*number)(GateConfig&);  // Set for numeric values.
};

const KeyDef KEYS[] = {
    {"net1_ssid", Kind::Ssid, [](GateConfig& c) { return &c.net[0].ssid; }, nullptr},
    {"net1_psk", Kind::Psk, [](GateConfig& c) { return &c.net[0].psk; }, nullptr},
    {"net1_host", Kind::Host, [](GateConfig& c) { return &c.net[0].host; }, nullptr},
    {"net1_port", Kind::Port, nullptr, [](GateConfig& c) { return &c.net[0].port; }},
    {"net2_ssid", Kind::Ssid, [](GateConfig& c) { return &c.net[1].ssid; }, nullptr},
    {"net2_psk", Kind::Psk, [](GateConfig& c) { return &c.net[1].psk; }, nullptr},
    {"net2_host", Kind::Host, [](GateConfig& c) { return &c.net[1].host; }, nullptr},
    {"net2_port", Kind::Port, nullptr, [](GateConfig& c) { return &c.net[1].port; }},
    {"hubId", Kind::HubId, [](GateConfig& c) { return &c.hubId; }, nullptr},
    {"hubSecret", Kind::HubSecret, [](GateConfig& c) { return &c.hubSecret; }, nullptr},
    {"accessType", Kind::AccessType, [](GateConfig& c) { return &c.accessType; }, nullptr},
    {"pulseMs", Kind::PulseMs, nullptr, [](GateConfig& c) { return &c.pulseMs; }},
};

const KeyDef* findKey(const String& name) {
  for (const KeyDef& def : KEYS) {
    if (name == def.name) {
      return &def;
    }
  }
  return nullptr;
}

bool isSecret(Kind kind) { return kind == Kind::Psk || kind == Kind::HubSecret; }

bool allChars(const String& value, bool (*accept)(char)) {
  for (size_t i = 0; i < value.length(); ++i) {
    if (!accept(value[i])) {
      return false;
    }
  }
  return true;
}

bool isHubIdChar(char c) { return isAlphaNumeric(c) || c == '_' || c == '-'; }
bool isHostChar(char c) { return isAlphaNumeric(c) || c == '.' || c == '-'; }
bool isPrintableNoSpace(char c) { return c > 32 && c < 127; }
bool isDecimalDigit(char c) { return c >= '0' && c <= '9'; }

// Parses a decimal integer in [min, max]. Rejects empty input and any
// non-digit character (Arduino's toInt() would silently return 0).
bool parseRange(const String& value, uint32_t min, uint32_t max, uint16_t& out) {
  if (value.length() == 0 || value.length() > 5 || !allChars(value, isDecimalDigit)) {
    return false;
  }
  const uint32_t parsed = static_cast<uint32_t>(value.toInt());
  if (parsed < min || parsed > max) {
    return false;
  }
  out = static_cast<uint16_t>(parsed);
  return true;
}

// Returns nullptr when `value` is valid for `kind`, otherwise the reason.
// For numeric kinds it also stores the parsed number in `number`.
const char* validate(Kind kind, const String& value, uint16_t& number) {
  switch (kind) {
    case Kind::Ssid:
      return (value.length() >= 1 && value.length() <= SSID_MAX) ? nullptr : "ssid must be 1-32 bytes";
    case Kind::Psk:
      return (value.length() >= PSK_MIN && value.length() <= PSK_MAX) ? nullptr
                                                                      : "psk must be 8-63 chars (WPA2)";
    case Kind::Host:
      return (value.length() >= 1 && value.length() <= HOST_MAX && allChars(value, isHostChar))
                 ? nullptr
                 : "host must be 1-63 chars of letters, digits, '.' or '-'";
    case Kind::Port:
      return parseRange(value, 1, 65535, number) ? nullptr : "port must be 1-65535";
    case Kind::HubId:
      return (value.length() >= 1 && value.length() <= HUB_ID_MAX && allChars(value, isHubIdChar))
                 ? nullptr
                 : "hubId must be 1-64 chars of letters, digits, '_' or '-'";
    case Kind::HubSecret:
      return (value.length() >= HUB_SECRET_MIN && value.length() <= HUB_SECRET_MAX &&
              allChars(value, isPrintableNoSpace))
                 ? nullptr
                 : "hubSecret must be 8-128 printable chars without spaces";
    case Kind::AccessType:
      return (value == "vehicular" || value == "pedestrian") ? nullptr
                                                             : "accessType must be 'vehicular' or 'pedestrian'";
    case Kind::PulseMs:
      return parseRange(value, MIN_CONFIG_PULSE_MS, MAX_CONFIG_PULSE_MS, number)
                 ? nullptr
                 : "pulseMs must be 100-1000";
  }
  return "unknown kind";
}

void applyDefault(const KeyDef& def, GateConfig& cfg) {
  if (def.text != nullptr) {
    *def.text(cfg) = "";
  } else {
    *def.number(cfg) = (def.kind == Kind::PulseMs) ? DEFAULT_PULSE_MS : 0;
  }
}

}  // namespace

void loadConfig(GateConfig& cfg) {
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, true)) {
    // Namespace not created yet (first boot): nothing is provisioned.
    return;
  }
  for (const KeyDef& def : KEYS) {
    if (!prefs.isKey(def.name)) {
      continue;
    }
    uint16_t number = 0;
    if (def.text != nullptr) {
      const String value = prefs.getString(def.name, "");
      if (validate(def.kind, value, number) == nullptr) {
        *def.text(cfg) = value;
      }
    } else {
      const String asText = String(prefs.getUShort(def.name, 0));
      if (validate(def.kind, asText, number) == nullptr) {
        *def.number(cfg) = number;
      }
    }
  }
  prefs.end();
}

const char* missingConfig(const GateConfig& cfg) {
  if (cfg.hubId.length() == 0) {
    return "hubId is not set";
  }
  if (cfg.hubSecret.length() == 0) {
    return "hubSecret is not set";
  }
  if (cfg.accessType.length() == 0) {
    return "accessType is not set";
  }
  for (const NetProfile& net : cfg.net) {
    if (net.isUsable()) {
      return nullptr;
    }
  }
  return "no complete network profile (need ssid, psk, host and port)";
}

bool setConfigValue(GateConfig& cfg, const String& key, const String& value, String& error) {
  const KeyDef* def = findKey(key);
  if (def == nullptr) {
    error = "unknown key '" + key + "' (see 'help')";
    return false;
  }
  uint16_t number = 0;
  const char* reason = validate(def->kind, value, number);
  if (reason != nullptr) {
    error = reason;
    return false;
  }

  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) {
    error = "cannot open NVS";
    return false;
  }
  const size_t written = (def->text != nullptr) ? prefs.putString(def->name, value)
                                                : prefs.putUShort(def->name, number);
  prefs.end();
  if (written == 0) {
    error = "NVS write failed";
    return false;
  }

  if (def->text != nullptr) {
    *def->text(cfg) = value;
  } else {
    *def->number(cfg) = number;
  }
  return true;
}

bool clearConfigValue(GateConfig& cfg, const String& key, String& error) {
  const KeyDef* def = findKey(key);
  if (def == nullptr) {
    error = "unknown key '" + key + "' (see 'help')";
    return false;
  }
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) {
    error = "cannot open NVS";
    return false;
  }
  prefs.remove(def->name);
  prefs.end();
  applyDefault(*def, cfg);
  return true;
}

void printConfig(GateConfig& cfg, Print& out) {
  for (const KeyDef& def : KEYS) {
    out.print("  ");
    out.print(def.name);
    out.print(" = ");
    if (def.text != nullptr) {
      const String& value = *def.text(cfg);
      if (value.length() == 0) {
        out.println("(not set)");
      } else if (isSecret(def.kind)) {
        out.println("******** (set)");
      } else {
        out.println(value);
      }
    } else {
      const uint16_t value = *def.number(cfg);
      if (value == 0) {
        out.println("(not set)");
      } else {
        out.println(value);
      }
    }
  }
}

void printConfigKeys(Print& out) {
  for (const KeyDef& def : KEYS) {
    out.print("  ");
    out.println(def.name);
  }
}

}  // namespace gate
