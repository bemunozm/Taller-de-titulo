#pragma once

#include <Arduino.h>

#include "gate_config.h"

namespace gate {

// Payload of the backend `hub:ota` event.
struct OtaRequest {
  String version;
  String file;
  String sha256;
  uint32_t size = 0;
};

// Callbacks the OTA download uses to keep the rest of the firmware alive
// (watchdog, socket) and to report progress (25 / 50 / 75 %).
struct OtaHooks {
  void (*keepAlive)();
  void (*progress)(uint8_t percent);
};

// Returns nullptr when the request is acceptable, otherwise the reason.
// Checks version format, the exact file name pattern
// `gate-module-<major>.<minor>.<patch>.bin` (and that it matches `version`),
// the SHA-256 hex format and the size bounds.
const char* validateOtaRequest(const OtaRequest& request);

// Downloads `http://<host>:<port>/api/v1/hubs/firmware/<file>` with the hub
// credentials, streams it into the inactive OTA partition and verifies the
// SHA-256 against both the event payload and the `X-Firmware-Sha256` response
// header before committing. Returns nullptr on success (caller reboots) or
// the failure reason (the running firmware stays untouched).
const char* runOtaUpdate(const OtaRequest& request, const NetProfile& net, const GateConfig& cfg,
                         const OtaHooks& hooks);

}  // namespace gate
