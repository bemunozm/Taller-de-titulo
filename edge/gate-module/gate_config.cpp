#include "gate_config.h"

#include <nvs.h>
#include <nvs_flash.h>

namespace gate {

namespace {

// Storage layout (see partitions.csv):
//  - "cfg"  (own NVS partition at 0x3D0000): provisioning. Nobody but this file
//           touches it, and it is NEVER erased automatically: the Arduino core
//           formats the default "nvs" partition when nvs_flash_init() reports
//           NO_FREE_PAGES / NEW_VERSION_FOUND, which would otherwise wipe the
//           credentials of a sealed module.
//  - "nvs"  (default partition): mutable / disposable values (pulseMs, version
//           floor, PHY calibration) and, on modules provisioned before the
//           "cfg" partition existed, the legacy provisioning (migrated once).
constexpr const char* CFG_PARTITION = "cfg";
constexpr const char* DEFAULT_PARTITION = "nvs";
constexpr const char* NVS_NAMESPACE = "gate";
constexpr const char* MIGRATED_KEY = "migrated";
constexpr size_t HUB_ID_MAX = 64;
constexpr size_t HUB_SECRET_MIN = 8;
constexpr size_t HUB_SECRET_MAX = 128;
constexpr size_t SSID_MAX = 32;
constexpr size_t PSK_MIN = 8;
constexpr size_t PSK_MAX = 63;
constexpr size_t HOST_MAX = 63;
constexpr size_t MAX_VALUE_BYTES = 200;

enum class Kind { Ssid, Psk, Host, Port, HubId, HubSecret, AccessType, PulseMs };

struct KeyDef {
  const char* name;  // Also the NVS key (NVS limits keys to 15 chars).
  Kind kind;
  String* (*text)(GateConfig&);      // Set for text values.
  uint16_t* (*number)(GateConfig&);  // Set for numeric values.
};

// Nothing below depends on the ORDER of this table: completeness is decided by
// missingConfig() and copies are compared key by key, so a half-written copy is
// detected whichever key happened to be written last.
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

StorageStatus storageStatus = StorageStatus::Error;
bool migrated = false;
bool sourceIsCfg = false;
int completeCopies = 0;
// Partition that holds the provisioning keys right now: "cfg", or the default
// partition on a module whose flash still has the old partition table.
const char* provisioningPartition = CFG_PARTITION;

const KeyDef* findKey(const String& name) {
  for (const KeyDef& def : KEYS) {
    if (name == def.name) {
      return &def;
    }
  }
  return nullptr;
}

bool isSecret(Kind kind) { return kind == Kind::Psk || kind == Kind::HubSecret; }
bool isProvisioningKey(const KeyDef& def) { return def.kind != Kind::PulseMs; }
const char* partitionFor(const KeyDef& def) { return isProvisioningKey(def) ? provisioningPartition : DEFAULT_PARTITION; }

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

// Dotted-quad IPv4 literal: four decimal octets 0-255.
bool isIpv4Literal(const String& value) {
  int octets = 0;
  size_t i = 0;
  while (i < value.length()) {
    size_t digits = 0;
    uint32_t octet = 0;
    while (i < value.length() && isDecimalDigit(value[i])) {
      octet = octet * 10 + static_cast<uint32_t>(value[i] - '0');
      ++digits;
      ++i;
      if (digits > 3) {
        return false;
      }
    }
    if (digits == 0 || octet > 255) {
      return false;
    }
    ++octets;
    if (i == value.length()) {
      break;
    }
    if (value[i] != '.') {
      return false;
    }
    ++i;
    if (i == value.length()) {
      return false;  // Trailing dot.
    }
  }
  return octets == 4;
}

// Returns nullptr when `value` is valid for `kind`, otherwise the reason.
// For numeric kinds it also stores the parsed number in `number`. `strict`
// applies the rules for NEW values (serial `set`); values already stored by an
// older firmware are loaded with strict = false.
const char* validate(Kind kind, const String& value, uint16_t& number, bool strict) {
  switch (kind) {
    case Kind::Ssid:
      return (value.length() >= 1 && value.length() <= SSID_MAX) ? nullptr : "ssid must be 1-32 bytes";
    case Kind::Psk:
      return (value.length() >= PSK_MIN && value.length() <= PSK_MAX) ? nullptr
                                                                      : "psk must be 8-63 chars (WPA2)";
    case Kind::Host:
      if (strict) {
        // A hostname makes the TCP connect resolve DNS without a bound, and the
        // library treats a negative lookup error as success: only literals.
        return (value.length() <= HOST_MAX && isIpv4Literal(value))
                   ? nullptr
                   : "host must be an IPv4 address (a.b.c.d), not a hostname";
      }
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

bool isEmpty(const KeyDef& def, GateConfig& cfg) {
  return (def.text != nullptr) ? def.text(cfg)->length() == 0 : *def.number(cfg) == 0;
}

// ---- Raw NVS access on a named partition -------------------------------------

bool openNamespace(const char* partition, bool write, nvs_handle_t& handle) {
  return nvs_open_from_partition(partition, NVS_NAMESPACE, write ? NVS_READWRITE : NVS_READONLY, &handle) == ESP_OK;
}

bool readText(nvs_handle_t handle, const char* key, String& out) {
  size_t length = 0;
  if (nvs_get_str(handle, key, nullptr, &length) != ESP_OK || length == 0 || length > MAX_VALUE_BYTES) {
    return false;
  }
  char buffer[MAX_VALUE_BYTES + 1];
  if (nvs_get_str(handle, key, buffer, &length) != ESP_OK) {
    return false;
  }
  out = buffer;
  return true;
}

// Loads the keys stored in `partition` that pass validation. `provisioningOnly`
// skips pulseMs. Returns false only if the namespace could not be opened.
bool loadKeys(const char* partition, GateConfig& cfg, bool provisioningOnly) {
  nvs_handle_t handle;
  if (!openNamespace(partition, false, handle)) {
    return false;
  }
  for (const KeyDef& def : KEYS) {
    if (provisioningOnly && !isProvisioningKey(def)) {
      continue;
    }
    uint16_t number = 0;
    if (def.text != nullptr) {
      String value;
      if (readText(handle, def.name, value) && validate(def.kind, value, number, false) == nullptr) {
        *def.text(cfg) = value;
      }
    } else {
      uint16_t stored = 0;
      if (nvs_get_u16(handle, def.name, &stored) == ESP_OK &&
          validate(def.kind, String(stored), number, false) == nullptr) {
        *def.number(cfg) = number;
      }
    }
  }
  nvs_close(handle);
  return true;
}

bool storeKey(const char* partition, const KeyDef& def, GateConfig& source, String& error) {
  nvs_handle_t handle;
  if (!openNamespace(partition, true, handle)) {
    error = "cannot open NVS";
    return false;
  }
  esp_err_t result;
  if (def.text != nullptr) {
    result = nvs_set_str(handle, def.name, def.text(source)->c_str());
  } else {
    result = nvs_set_u16(handle, def.name, *def.number(source));
  }
  if (result == ESP_OK) {
    result = nvs_commit(handle);
  }
  nvs_close(handle);
  if (result != ESP_OK) {
    error = String("NVS write failed (") + esp_err_to_name(result) + ")";
    return false;
  }
  return true;
}

// True if `target` holds, for every provisioning key that is set in `source`, the
// same value. (Extra keys in `target` are tolerated: repairs never delete.)
bool covers(GateConfig& target, GateConfig& source) {
  for (const KeyDef& def : KEYS) {
    if (!isProvisioningKey(def) || isEmpty(def, source)) {
      continue;
    }
    if (def.text != nullptr ? *def.text(target) != *def.text(source) : *def.number(target) != *def.number(source)) {
      return false;
    }
  }
  return true;
}

void copyProvisioning(const GateConfig& from, GateConfig& to) {
  for (size_t i = 0; i < NET_PROFILE_COUNT; ++i) {
    to.net[i] = from.net[i];
  }
  to.hubId = from.hubId;
  to.hubSecret = from.hubSecret;
  to.accessType = from.accessType;
}

bool migrationDone() {
  nvs_handle_t handle;
  if (!openNamespace(CFG_PARTITION, false, handle)) {
    return false;
  }
  uint8_t flag = 0;
  const bool done = nvs_get_u8(handle, MIGRATED_KEY, &flag) == ESP_OK && flag == 1;
  nvs_close(handle);
  return done;
}

// Writes every provisioning key that is set in `source` into `partition`, then
// re-reads and compares. Never deletes anything; identical values are no-ops in
// NVS, so a healthy pair costs no flash wear.
bool copyProvisioningTo(const char* partition, GateConfig& source) {
  String error;
  for (const KeyDef& def : KEYS) {
    if (!isProvisioningKey(def) || isEmpty(def, source)) {
      continue;
    }
    if (!storeKey(partition, def, source, error)) {
      Serial.printf("[cfg] repair write of %s into '%s' failed: %s\n", def.name, partition, error.c_str());
      return false;
    }
  }
  GateConfig verify;
  if (!loadKeys(partition, verify, true) || !covers(verify, source)) {
    Serial.printf("[cfg] repair of '%s' could not be verified\n", partition);
    return false;
  }
  return true;
}

bool markMigrated() {
  nvs_handle_t handle;
  if (!openNamespace(CFG_PARTITION, true, handle)) {
    return false;
  }
  const bool marked = nvs_set_u8(handle, MIGRATED_KEY, 1) == ESP_OK && nvs_commit(handle) == ESP_OK;
  nvs_close(handle);
  return marked;
}

bool eraseKey(const char* partition, const KeyDef& def, String& error) {
  nvs_handle_t handle;
  if (!openNamespace(partition, true, handle)) {
    error = "cannot open NVS";
    return false;
  }
  const esp_err_t removed = nvs_erase_key(handle, def.name);
  const esp_err_t committed = nvs_commit(handle);
  nvs_close(handle);
  if ((removed != ESP_OK && removed != ESP_ERR_NVS_NOT_FOUND) || committed != ESP_OK) {
    error = "NVS write failed";
    return false;
  }
  return true;
}

}  // namespace

// Provisioning lives in TWO places: "cfg" and the default NVS (same namespace and
// keys as firmware 1.0.x). Reading rule: use "cfg" if it is complete; otherwise,
// if the default NVS copy is complete, use THAT (the migration marker is not
// consulted); only if neither is complete is the module unprovisioned. At boot
// the incomplete / different side is repaired from the complete one (cfg wins when
// both are complete), at most once per boot, re-reading to verify and never
// deleting anything. A healthy pair (both equal) performs no write at all.
void loadConfig(GateConfig& cfg) {
  // The default partition was initialised by the Arduino core before setup().
  // The "cfg" partition is initialised here and, if THAT fails, it is NOT erased.
  const esp_err_t cfgInit = nvs_flash_init_partition(CFG_PARTITION);
  GateConfig legacy;
  loadKeys(DEFAULT_PARTITION, legacy, false);  // May be empty: that is fine.
  cfg.pulseMs = legacy.pulseMs;
  bool legacyComplete = missingConfig(legacy) == nullptr;

  if (cfgInit == ESP_ERR_NOT_FOUND) {
    // Old partition table (no "cfg"): provisioning keeps living in the default partition.
    storageStatus = StorageStatus::LegacyTable;
    provisioningPartition = DEFAULT_PARTITION;
    copyProvisioning(legacy, cfg);
    sourceIsCfg = false;
    completeCopies = legacyComplete ? 1 : 0;
    Serial.println("[cfg] no 'cfg' partition (old table): using the default NVS for provisioning");
    return;
  }
  if (cfgInit != ESP_OK) {
    // Never format it automatically and never write to it. Keep using the legacy
    // copy and report; writes to provisioning keys are refused.
    storageStatus = StorageStatus::Error;
    copyProvisioning(legacy, cfg);
    sourceIsCfg = false;
    completeCopies = legacyComplete ? 1 : 0;
    Serial.printf("[cfg] 'cfg' partition init failed (%s): NOT erased; using the legacy copy read-only\n",
                  esp_err_to_name(cfgInit));
    return;
  }

  storageStatus = StorageStatus::Ok;
  GateConfig fromCfg;
  loadKeys(CFG_PARTITION, fromCfg, true);
  bool cfgComplete = missingConfig(fromCfg) == nullptr;
  migrated = migrationDone();

  if (cfgComplete) {
    copyProvisioning(fromCfg, cfg);
    sourceIsCfg = true;
    if (!covers(legacy, fromCfg)) {
      if (copyProvisioningTo(DEFAULT_PARTITION, fromCfg)) {
        legacyComplete = true;
        Serial.println("[cfg] default NVS copy repaired from 'cfg'");
      }
    }
  } else if (legacyComplete) {
    copyProvisioning(legacy, cfg);
    sourceIsCfg = false;
    Serial.println("[cfg] 'cfg' is incomplete: running from the default NVS copy");
    if (copyProvisioningTo(CFG_PARTITION, legacy)) {
      cfgComplete = true;
      migrated = markMigrated() || migrated;
      Serial.println("[cfg] 'cfg' repaired from the default NVS copy (original kept)");
    }
  } else {
    copyProvisioning(fromCfg, cfg);  // Unprovisioned (or provisioned in part through the console).
    sourceIsCfg = true;
  }
  completeCopies = (cfgComplete ? 1 : 0) + (legacyComplete ? 1 : 0);
}

StorageStatus configStorageStatus() { return storageStatus; }

const char* configStorageName() {
  switch (storageStatus) {
    case StorageStatus::Ok:
      return "ok";
    case StorageStatus::LegacyTable:
      return "legacy_table";
    case StorageStatus::Error:
      return "error";
  }
  return "error";
}

bool configWasMigrated() { return migrated; }
const char* configSourceName() { return sourceIsCfg ? "cfg" : "legacy"; }
int configCopies() { return completeCopies; }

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
  const char* reason = validate(def->kind, value, number, true);
  if (reason != nullptr) {
    error = reason;
    return false;
  }
  if (isProvisioningKey(*def) && storageStatus == StorageStatus::Error) {
    error = "provisioning storage ('cfg') is unavailable";
    return false;
  }

  GateConfig staged;  // Holds just the new value so storeKey can write it.
  if (def->text != nullptr) {
    *def->text(staged) = value;
  } else {
    *def->number(staged) = number;
  }
  if (isProvisioningKey(*def) && storageStatus == StorageStatus::Ok) {
    // Two copies: "cfg" first (its failure fails the command), then the default
    // NVS (its failure is only reported).
    if (!storeKey(CFG_PARTITION, *def, staged, error)) {
      return false;
    }
    String second;
    if (!storeKey(DEFAULT_PARTITION, *def, staged, second)) {
      Serial.printf("[cfg] warning: %s saved in 'cfg' but not in the second copy: %s\n", def->name, second.c_str());
    }
  } else if (!storeKey(partitionFor(*def), *def, staged, error)) {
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
  if (isProvisioningKey(*def) && storageStatus == StorageStatus::Error) {
    error = "provisioning storage ('cfg') is unavailable";
    return false;
  }
  if (isProvisioningKey(*def) && storageStatus == StorageStatus::Ok) {
    if (!eraseKey(CFG_PARTITION, *def, error)) {
      return false;
    }
    String second;
    if (!eraseKey(DEFAULT_PARTITION, *def, second)) {
      Serial.printf("[cfg] warning: %s cleared in 'cfg' but not in the second copy: %s\n", def->name, second.c_str());
    }
  } else if (!eraseKey(partitionFor(*def), *def, error)) {
    return false;
  }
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
  out.printf("  storage: %s%s\n", configStorageName(), migrated ? " (migrated from the default NVS)" : "");
  out.printf("  source: %s, complete copies: %d\n", configSourceName(), configCopies());
}

void printConfigKeys(Print& out) {
  for (const KeyDef& def : KEYS) {
    out.print("  ");
    out.println(def.name);
  }
}

}  // namespace gate
