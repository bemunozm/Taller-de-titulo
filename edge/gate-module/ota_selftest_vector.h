#pragma once

// Boot-time cryptographic self-test vector. The key below is a THROWAWAY test
// key (its private half was discarded); it is NOT one of the production keys in
// ota_pubkeys.h and must never be trusted for anything but this test.
// The test runs through exactly the code that verifies a real OTA.
// tools/sign-firmware.test.mjs re-verifies this vector with node:crypto.

#include <Arduino.h>

namespace gate {

inline constexpr uint8_t SELFTEST_PUBKEY[65] = {
    0x04, 0x26, 0x01, 0x1b, 0x7f, 0xc8, 0xc0, 0x2b, 0xb6, 0x19, 0x73, 0x69, 0xbe,
    0xd5, 0xfd, 0xe4, 0x7a, 0x35, 0x36, 0x4d, 0x88, 0xc0, 0xfe, 0x1b, 0x03, 0xf7,
    0xa0, 0x28, 0xa0, 0xce, 0x14, 0xc2, 0xec, 0x12, 0xeb, 0x2a, 0x06, 0xed, 0xa6,
    0x3e, 0x22, 0xf2, 0x37, 0x1c, 0x8a, 0x59, 0xbd, 0xef, 0x4e, 0xd2, 0xe7, 0x3d,
    0x2a, 0xee, 0xe2, 0x5c, 0xaf, 0x8b, 0x03, 0xd9, 0xbe, 0xf7, 0xe3, 0xb8, 0x24,
};
inline constexpr char SELFTEST_VERSION[] = "0.0.1";
inline constexpr char SELFTEST_SHA256[] = "cafe540abbe8d12c73f5869f7d0a3a80e4e7146e8b921029cfb157efb717d98d";
// Valid signature over (SELFTEST_VERSION, SELFTEST_SHA256).
inline constexpr char SELFTEST_SIGNATURE_VALID[] = "MEQCIGfVak3IbMcVv5Zw3OFNqnjXoEbGDGXMoJvbJt4MO4/TAiBIp3koD78t48etnzFpZzlQKiAizgQXKJy5JCxXeD3wtw==";
// Authentic signature by the same key, but over a different digest: must be rejected.
inline constexpr char SELFTEST_SIGNATURE_INVALID[] = "MEUCIQDsiTduxVBUcWSB5rhL/YcqVKkX1BV1Y9knBJrlptW6XwIgWfMQDYqMQ9D8MF8ZPXFRFoIbQfplZJkeBXuM/YzbRTI=";

}  // namespace gate
