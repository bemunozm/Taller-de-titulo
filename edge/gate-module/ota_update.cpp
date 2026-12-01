#include "ota_update.h"

#include "version.h"

#include <HTTPClient.h>
#include <Update.h>
#include <WiFi.h>
#include <mbedtls/sha256.h>

namespace gate {

namespace {

constexpr const char* FILE_PREFIX = "gate-module-";
constexpr const char* FILE_SUFFIX = ".bin";
constexpr const char* FIRMWARE_PATH = "/api/v1/hubs/firmware/";
constexpr const char* SHA_HEADER = "X-Firmware-Sha256";
constexpr size_t SHA256_HEX_LENGTH = 64;
// An app image smaller than this cannot be a real firmware; larger than the
// OTA slot of the default partition table (1.25 MiB) cannot fit anyway.
constexpr uint32_t MIN_IMAGE_BYTES = 100 * 1024;
constexpr uint32_t MAX_IMAGE_BYTES = 0x140000;
constexpr uint32_t CONNECT_TIMEOUT_MS = 8000;
constexpr uint32_t STALL_TIMEOUT_MS = 15000;
constexpr size_t CHUNK_BYTES = 1024;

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

bool isNewerThanRunning(const String& version) { return compareSemver(version, FIRMWARE_VERSION) > 0; }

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

}  // namespace

const char* validateOtaRequest(const OtaRequest& request) {
  if (!isSemver(request.version)) {
    return "invalid version";
  }
  if (!isNewerThanRunning(request.version)) {
    return "version is not newer than the running firmware";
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
  WiFiClient client;
  HTTPClient http;
  const String url = "http://" + net.host + ":" + String(net.port) + FIRMWARE_PATH + request.file;
  if (!http.begin(client, url)) {
    return "cannot start http request";
  }
  http.setConnectTimeout(CONNECT_TIMEOUT_MS);
  http.setTimeout(STALL_TIMEOUT_MS);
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
    if (got == 0) {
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
