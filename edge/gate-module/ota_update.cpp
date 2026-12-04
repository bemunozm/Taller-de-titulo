#include "ota_update.h"

#include "ota_pubkeys.h"
#include "ota_selftest_vector.h"
#include "version.h"

#include <HTTPClient.h>
#include <Preferences.h>
#include <Update.h>
#include <WiFi.h>
#include <mbedtls/bignum.h>
#include <mbedtls/ecdsa.h>
#include <mbedtls/ecp.h>
#include <mbedtls/sha256.h>

namespace gate {

namespace {

constexpr const char* FILE_PREFIX = "gate-module-";
constexpr const char* FILE_SUFFIX = ".bin";
constexpr const char* FIRMWARE_PATH = "/api/v1/hubs/firmware/";
constexpr const char* SHA_HEADER = "X-Firmware-Sha256";
constexpr size_t SHA256_HEX_LENGTH = 64;
// An app image smaller than this cannot be a real firmware; larger than the
// OTA slot of partitions.csv (0x1E0000 = 1.875 MiB) cannot fit anyway.
constexpr uint32_t MIN_IMAGE_BYTES = 100 * 1024;
constexpr uint32_t MAX_IMAGE_BYTES = 0x1E0000;
// http.GET() blocks for connect + response headers. With a well-behaved server
// that is at most 5 s + 10 s, inside the 30 s task watchdog (which cannot be fed
// from inside the call). HTTPClient restarts its read timer on every header line,
// so a server that trickles headers is not bounded by these timeouts: the watchdog
// then resets the module, a recoverable reboot (nothing was written yet).
constexpr uint32_t CONNECT_TIMEOUT_MS = 5000;
constexpr uint32_t HTTP_READ_TIMEOUT_MS = 10000;
// No data for this long during the body download aborts it (the loop feeds the
// watchdog on every pass).
constexpr uint32_t STALL_TIMEOUT_MS = 15000;
// Hard cap for the whole download, however slowly it makes progress.
constexpr uint32_t DOWNLOAD_DEADLINE_MS = 5UL * 60UL * 1000UL;
constexpr const char* FLOOR_NAMESPACE = "gatefw";
constexpr const char* FLOOR_KEY = "floor";

// Highest version ever CONFIRMED on this module (persisted in NVS); empty until
// the first confirmed OTA.
String confirmedFloor;
constexpr size_t CHUNK_BYTES = 1024;
constexpr const char* SIGNED_MESSAGE_PREFIX = "vigilia-gate-ota-v1\n";
// A DER ECDSA P-256 signature is at most 72 bytes (96 base64 chars); the
// backend contract caps the base64 text at 128 chars.
constexpr size_t SIGNATURE_BASE64_MIN = 16;
constexpr size_t SIGNATURE_BASE64_MAX = 128;
constexpr size_t SIGNATURE_DER_MAX = 96;
constexpr size_t SIGNED_MESSAGE_MAX = 160;

bool isDigits(const String& text) {
  if (text.length() == 0 || text.length() > 9) {
    return false;
  }
  for (size_t i = 0; i < text.length(); ++i) {
    if (text[i] < '0' || text[i] > '9') {
      return false;
    }
  }
  return true;
}

// Accepts exactly `<digits>.<digits>.<digits>`.
bool isSemver(const String& text) {
  const int firstDot = text.indexOf('.');
  const int secondDot = text.indexOf('.', firstDot + 1);
  if (firstDot < 0 || secondDot < 0 || text.indexOf('.', secondDot + 1) >= 0) {
    return false;
  }
  return isDigits(text.substring(0, firstDot)) && isDigits(text.substring(firstDot + 1, secondDot)) &&
         isDigits(text.substring(secondDot + 1));
}

// Compares two validated "a.b.c" strings numerically; <0, 0 or >0.
int compareSemver(const String& left, const String& right) {
  int start[2] = {0, 0};
  for (int part = 0; part < 3; ++part) {
    const int leftEnd = (part < 2) ? left.indexOf('.', start[0]) : left.length();
    const int rightEnd = (part < 2) ? right.indexOf('.', start[1]) : right.length();
    const long l = left.substring(start[0], leftEnd).toInt();
    const long r = right.substring(start[1], rightEnd).toInt();
    if (l != r) {
      return l < r ? -1 : 1;
    }
    start[0] = leftEnd + 1;
    start[1] = rightEnd + 1;
  }
  return 0;
}

// An OTA must be newer than max(compiled version, persisted floor): a module that
// once confirmed 1.3.0 can never be pushed back to 1.2.x, even after a rollback
// or a USB flash of an older image.
bool isNewerThanCompiled(const String& version) { return compareSemver(version, FIRMWARE_VERSION) > 0; }
bool isAboveFloor(const String& version) {
  return confirmedFloor.length() == 0 || compareSemver(version, confirmedFloor) > 0;
}

bool isHexDigest(const String& text) {
  if (text.length() != SHA256_HEX_LENGTH) {
    return false;
  }
  for (size_t i = 0; i < text.length(); ++i) {
    if (!isHexadecimalDigit(text[i])) {
      return false;
    }
  }
  return true;
}

String toHex(const uint8_t* digest, size_t length) {
  static const char HEX_CHARS[] = "0123456789abcdef";
  String hex;
  hex.reserve(length * 2);
  for (size_t i = 0; i < length; ++i) {
    hex += HEX_CHARS[digest[i] >> 4];
    hex += HEX_CHARS[digest[i] & 0x0F];
  }
  return hex;
}

// Aborts the flash write (if one is open) and returns the failure reason.
const char* fail(const char* reason, bool updateOpen) {
  if (updateOpen) {
    Update.abort();
  }
  return reason;
}

int base64Value(char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

// Strict standard base64 (with padding, no whitespace, no URL alphabet).
bool decodeBase64(const String& text, uint8_t* out, size_t capacity, size_t& outLength) {
  const size_t length = text.length();
  if (length == 0 || length % 4 != 0) {
    return false;
  }
  size_t produced = 0;
  for (size_t i = 0; i < length; i += 4) {
    const bool last = (i + 4 == length);
    int v[4];
    int pad = 0;
    for (int k = 0; k < 4; ++k) {
      const char c = text[i + k];
      if (c == '=') {
        if (!last || k < 2) {
          return false;
        }
        v[k] = 0;
        ++pad;
      } else if (pad > 0) {
        return false;  // Data after padding.
      } else {
        v[k] = base64Value(c);
        if (v[k] < 0) {
          return false;
        }
      }
    }
    const size_t bytes = 3 - pad;
    if (produced + bytes > capacity) {
      return false;
    }
    const uint32_t group = (static_cast<uint32_t>(v[0]) << 18) | (static_cast<uint32_t>(v[1]) << 12) |
                           (static_cast<uint32_t>(v[2]) << 6) | static_cast<uint32_t>(v[3]);
    out[produced++] = static_cast<uint8_t>(group >> 16);
    if (bytes > 1) out[produced++] = static_cast<uint8_t>(group >> 8);
    if (bytes > 2) out[produced++] = static_cast<uint8_t>(group);
  }
  outLength = produced;
  return true;
}

// A parsed DER ECDSA signature: offsets of the r and s magnitudes inside `der`.
struct DerSignature {
  uint8_t der[SIGNATURE_DER_MAX];
  size_t length = 0;
  size_t rOffset = 0;
  size_t rLength = 0;
  size_t sOffset = 0;
  size_t sLength = 0;
};

// Reads one positive, minimally encoded DER INTEGER of at most 33 bytes.
bool readDerInteger(const uint8_t* der, size_t length, size_t& position, size_t& offset, size_t& valueLength) {
  if (position + 2 > length || der[position] != 0x02) {
    return false;
  }
  const size_t size = der[position + 1];
  if (size == 0 || size > 33 || position + 2 + size > length) {
    return false;
  }
  const uint8_t* value = der + position + 2;
  if ((value[0] & 0x80) != 0) {
    return false;  // Negative.
  }
  if (size > 1 && value[0] == 0x00 && (value[1] & 0x80) == 0) {
    return false;  // Not minimal.
  }
  offset = position + 2;
  valueLength = size;
  position += 2 + size;
  return true;
}

// base64 -> strict DER SEQUENCE { INTEGER r, INTEGER s } with nothing after it.
bool parseSignature(const String& base64, DerSignature& out) {
  if (base64.length() < SIGNATURE_BASE64_MIN || base64.length() > SIGNATURE_BASE64_MAX) {
    return false;
  }
  if (!decodeBase64(base64, out.der, sizeof(out.der), out.length)) {
    return false;
  }
  const uint8_t* der = out.der;
  if (out.length < 8 || der[0] != 0x30 || der[1] >= 0x80 || static_cast<size_t>(der[1]) + 2 != out.length) {
    return false;
  }
  size_t position = 2;
  return readDerInteger(der, out.length, position, out.rOffset, out.rLength) &&
         readDerInteger(der, out.length, position, out.sOffset, out.sLength) && position == out.length;
}

bool verifyWithKey(const uint8_t* publicKey, const uint8_t* hash, const DerSignature& signature) {
  mbedtls_ecp_group group;
  mbedtls_ecp_point point;
  mbedtls_mpi r;
  mbedtls_mpi s;
  mbedtls_ecp_group_init(&group);
  mbedtls_ecp_point_init(&point);
  mbedtls_mpi_init(&r);
  mbedtls_mpi_init(&s);

  const bool valid =
      mbedtls_ecp_group_load(&group, MBEDTLS_ECP_DP_SECP256R1) == 0 &&
      mbedtls_ecp_point_read_binary(&group, &point, publicKey, OTA_PUBKEY_BYTES) == 0 &&
      mbedtls_ecp_check_pubkey(&group, &point) == 0 &&
      mbedtls_mpi_read_binary(&r, signature.der + signature.rOffset, signature.rLength) == 0 &&
      mbedtls_mpi_read_binary(&s, signature.der + signature.sOffset, signature.sLength) == 0 &&
      mbedtls_ecdsa_verify(&group, hash, 32, &point, &r, &s) == 0;

  mbedtls_mpi_free(&s);
  mbedtls_mpi_free(&r);
  mbedtls_ecp_point_free(&point);
  mbedtls_ecp_group_free(&group);
  return valid;
}

}  // namespace

// The one verification routine. Production calls it with the embedded keys; the
// boot self-test calls it with a throwaway key, through the very same parsing,
// message construction and mbedtls code.
const char* verifySignedRequest(const OtaRequest& request, const uint8_t* const* keys, size_t keyCount) {
  if (request.signature.length() == 0) {
    return OTA_SIGNATURE_MISSING;
  }
  DerSignature signature;
  if (!parseSignature(request.signature, signature)) {
    return OTA_SIGNATURE_INVALID;
  }
  // The message is built from the version and the LOWERCASE digest, exactly as
  // the signing tool does, so the version is authenticated together with the
  // binary (a signed old image cannot be relabelled as a newer version).
  if (!isSemver(request.version)) {
    return OTA_SIGNATURE_INVALID;
  }
  String digest = request.sha256;
  digest.toLowerCase();
  char message[SIGNED_MESSAGE_MAX];
  const int written = snprintf(message, sizeof(message), "%s%s\n%s", SIGNED_MESSAGE_PREFIX,
                               request.version.c_str(), digest.c_str());
  if (written <= 0 || static_cast<size_t>(written) >= sizeof(message) || !isHexDigest(digest)) {
    return OTA_SIGNATURE_INVALID;
  }
  uint8_t hash[32];
  if (mbedtls_sha256(reinterpret_cast<const unsigned char*>(message), static_cast<size_t>(written), hash, 0) != 0) {
    return OTA_SIGNATURE_INVALID;
  }
  for (size_t i = 0; i < keyCount; ++i) {
    if (verifyWithKey(keys[i], hash, signature)) {
      return nullptr;
    }
  }
  return OTA_SIGNATURE_INVALID;
}

const char* verifyOtaSignature(const OtaRequest& request) {
  const uint8_t* const keys[] = {OTA_PUBKEY_PRIMARY, OTA_PUBKEY_BACKUP};
  return verifySignedRequest(request, keys, 2);
}

bool runCryptoSelfTest() {
  OtaRequest request;
  request.version = SELFTEST_VERSION;
  request.sha256 = SELFTEST_SHA256;
  const uint8_t* const testKey[] = {SELFTEST_PUBKEY};

  request.signature = SELFTEST_SIGNATURE_VALID;
  const bool validAccepted = verifySignedRequest(request, testKey, 1) == nullptr;
  // The same valid signature must NOT verify against the production keys.
  const bool prodRejectsTestKey = verifyOtaSignature(request) != nullptr;

  request.signature = SELFTEST_SIGNATURE_INVALID;
  const bool invalidRejected = verifySignedRequest(request, testKey, 1) != nullptr;

  request.signature = SELFTEST_SIGNATURE_VALID;
  request.sha256 = String(SELFTEST_SHA256).substring(0, 63) + (SELFTEST_SHA256[63] == '0' ? "1" : "0");
  const bool tamperedRejected = verifySignedRequest(request, testKey, 1) != nullptr;

  return validAccepted && prodRejectsTestKey && invalidRejected && tamperedRejected;
}

void loadVersionFloor() {
  confirmedFloor = "";
  Preferences prefs;
  if (!prefs.begin(FLOOR_NAMESPACE, true)) {
    return;  // Namespace not created yet: no OTA has ever been confirmed.
  }
  const String stored = prefs.getString(FLOOR_KEY, "");
  prefs.end();
  if (isSemver(stored)) {
    confirmedFloor = stored;
  }
}

String versionFloor() { return confirmedFloor; }

bool persistConfirmedVersion(const char* version) {
  const String candidate = version;
  if (!isSemver(candidate)) {
    return false;
  }
  if (confirmedFloor.length() > 0 && compareSemver(candidate, confirmedFloor) <= 0) {
    return true;  // Already at or above: nothing to write.
  }
  Preferences prefs;
  if (!prefs.begin(FLOOR_NAMESPACE, false)) {
    return false;
  }
  const size_t written = prefs.putString(FLOOR_KEY, candidate);
  prefs.end();
  if (written == 0) {
    return false;
  }
  confirmedFloor = candidate;
  return true;
}

const char* validateOtaRequest(const OtaRequest& request) {
  if (request.signature.length() == 0) {
    return OTA_SIGNATURE_MISSING;
  }
  DerSignature signature;
  if (!parseSignature(request.signature, signature)) {
    return OTA_SIGNATURE_INVALID;
  }
  if (!isSemver(request.version)) {
    return "invalid version";
  }
  if (!isNewerThanCompiled(request.version)) {
    return "version is not newer than the running firmware";
  }
  if (!isAboveFloor(request.version)) {
    return "below_version_floor";
  }
  if (request.file != String(FILE_PREFIX) + request.version + FILE_SUFFIX) {
    return "file name does not match gate-module-<version>.bin";
  }
  if (!isHexDigest(request.sha256)) {
    return "invalid sha256";
  }
  if (request.size < MIN_IMAGE_BYTES || request.size > MAX_IMAGE_BYTES) {
    return "size out of range";
  }
  return nullptr;
}

const char* runOtaUpdate(const OtaRequest& request, const NetProfile& net, const GateConfig& cfg,
                         const OtaHooks& hooks) {
  // Gate zero: nothing below runs (no network, no flash) without a valid signature.
  // This is the single ECDSA verification of an OTA.
  const char* signatureFailure = verifyOtaSignature(request);
  if (signatureFailure != nullptr) {
    return signatureFailure;
  }
  const uint32_t startedMs = millis();
  hooks.verified();
  hooks.progress(0);

  WiFiClient client;
  HTTPClient http;
  const String url = "http://" + net.host + ":" + String(net.port) + FIRMWARE_PATH + request.file;
  if (!http.begin(client, url)) {
    return "cannot start http request";
  }
  http.setReuse(false);  // One request per connection: nothing lingers after an abort.
  http.setConnectTimeout(CONNECT_TIMEOUT_MS);
  http.setTimeout(HTTP_READ_TIMEOUT_MS);
  http.addHeader("X-Hub-Id", cfg.hubId);
  http.addHeader("X-Hub-Secret", cfg.hubSecret);
  const char* collected[] = {SHA_HEADER};
  http.collectHeaders(collected, 1);

  hooks.keepAlive();
  const int status = http.GET();
  if (status != HTTP_CODE_OK) {
    http.end();
    return "firmware download rejected (http status)";
  }
  if (http.getSize() < 0 || static_cast<uint32_t>(http.getSize()) != request.size) {
    http.end();
    return "content-length does not match announced size";
  }
  const String headerSha = http.header(SHA_HEADER);
  if (!headerSha.equalsIgnoreCase(request.sha256)) {
    http.end();
    return "X-Firmware-Sha256 header does not match announced sha256";
  }
  if (!Update.begin(request.size, U_FLASH)) {
    http.end();
    return "not enough space for the update";
  }

  mbedtls_sha256_context sha;
  mbedtls_sha256_init(&sha);
  mbedtls_sha256_starts(&sha, 0);

  WiFiClient* stream = http.getStreamPtr();
  uint8_t buffer[CHUNK_BYTES];
  uint32_t remaining = request.size;
  uint32_t lastDataMs = millis();
  uint8_t lastQuarter = 0;
  const char* error = nullptr;

  while (remaining > 0 && error == nullptr) {
    hooks.keepAlive();
    if (millis() - startedMs > DOWNLOAD_DEADLINE_MS) {
      error = "download deadline exceeded";
      continue;
    }
    const size_t available = stream->available();
    if (available == 0) {
      if (!http.connected()) {
        error = "connection lost during download";
      } else if (millis() - lastDataMs > STALL_TIMEOUT_MS) {
        error = "download stalled";
      } else {
        delay(2);
      }
      continue;
    }
    const size_t want = min<size_t>(min<size_t>(available, sizeof(buffer)), remaining);
    const size_t got = stream->readBytes(buffer, want);
    if (got == 0) {  // Counts toward the stall detection like "no data".
      if (millis() - lastDataMs > STALL_TIMEOUT_MS) {
        error = "download stalled";
      } else {
        delay(2);
      }
      continue;
    }
    if (Update.write(buffer, got) != got) {
      error = "flash write failed";
      continue;
    }
    mbedtls_sha256_update(&sha, buffer, got);
    remaining -= got;
    lastDataMs = millis();

    const uint8_t quarter = static_cast<uint8_t>(((request.size - remaining) * 4ULL) / request.size);
    if (quarter > lastQuarter && quarter < 4) {
      lastQuarter = quarter;
      hooks.progress(quarter * 25);
    }
  }
  http.end();

  uint8_t digest[32];
  mbedtls_sha256_finish(&sha, digest);
  mbedtls_sha256_free(&sha);
  if (error != nullptr) {
    return fail(error, true);
  }

  // Both sources were already required to be equal; compare against each
  // explicitly so the check stays valid if that precondition ever changes.
  const String computed = toHex(digest, sizeof(digest));
  if (!computed.equalsIgnoreCase(request.sha256)) {
    return fail("sha256 mismatch with announced value", true);
  }
  if (!computed.equalsIgnoreCase(headerSha)) {
    return fail("sha256 mismatch with response header", true);
  }
  if (!Update.end(true) || !Update.isFinished()) {
    return fail("flash finalization failed", false);
  }
  return nullptr;
}

}  // namespace gate
