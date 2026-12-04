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
  String signature;  // base64 (standard alphabet) of a DER ECDSA P-256 signature.
};

// Callbacks the OTA download uses to keep the rest of the firmware alive
// (watchdog, socket) and to report progress (25 / 50 / 75 %).
struct OtaHooks {
  void (*keepAlive)();
  void (*progress)(uint8_t percent);
  void (*verified)();  // Called once, right after the signature verified, before any network use.
};

// Failure reasons reported for a missing / bad signature.
constexpr const char* OTA_SIGNATURE_MISSING = "signature_missing";
constexpr const char* OTA_SIGNATURE_INVALID = "signature_invalid";

// Returns nullptr when the request is acceptable, otherwise the reason.
// Version rules: it must be newer than the compiled version (otherwise
// "version is not newer than the running firmware") and newer than the persisted
// floor (otherwise "below_version_floor"). Checks the signature FORMAT (present, base64, strict DER ECDSA structure),
// the version format, the exact file name pattern
// `gate-module-<major>.<minor>.<patch>.bin` (and that it matches `version`),
// the SHA-256 hex format and the size bounds. It does not verify the signature.
const char* validateOtaRequest(const OtaRequest& request);

// Verifies the ECDSA P-256 signature over
//   "vigilia-gate-ota-v1\n" + version + "\n" + lowercase sha256 hex
// (hashed with SHA-256) against the two embedded public keys. Returns nullptr
// when ONE of them verifies it, otherwise OTA_SIGNATURE_MISSING or
// OTA_SIGNATURE_INVALID. Needs no network and never touches the flash.
const char* verifyOtaSignature(const OtaRequest& request);

// Boot-time cryptographic self-test: runs a built-in vector (throwaway test key,
// one valid and one invalid signature) through the SAME code path that verifies
// a real OTA (base64/DER parsing, message construction, mbedtls). Returns true
// only if the valid signature is accepted and every bad one is rejected, and the
// production keys do not accept the test signature.
bool runCryptoSelfTest();

// Persistent version floor: the highest version ever CONFIRMED on this module
// (NVS namespace "gatefw"). validateOtaRequest requires an OTA to be newer than
// max(compiled version, floor). loadVersionFloor() must run once at boot;
// persistConfirmedVersion() writes at most once per confirmed OTA (it does
// nothing if the floor is already >= the version).
void loadVersionFloor();
String versionFloor();
bool persistConfirmedVersion(const char* version);

// Verifies the signature (the single ECDSA verification of an OTA), then downloads
// `http://<host>:<port>/api/v1/hubs/firmware/<file>` with the hub credentials,
// streams it into the inactive OTA partition and verifies the SHA-256 against
// both the event payload and the `X-Firmware-Sha256` response header before
// committing. There is no way to install an image whose signature did not
// verify. Returns nullptr on success (caller reboots) or the failure reason
// (the running firmware stays untouched). Aborts after 5 minutes in total or
// after 15 s without body data. Calls hooks.verified() and hooks.progress(0) once
// the signature verified. Known limit: HTTPClient restarts its read timer with
// every response-header line, so a peer that trickles headers can hold http.GET()
// until the 30 s task watchdog resets the module (a recoverable reboot; the image
// in flash is untouched).
const char* runOtaUpdate(const OtaRequest& request, const NetProfile& net, const GateConfig& cfg,
                         const OtaHooks& hooks);

}  // namespace gate
