#pragma once

// Semantic version of this firmware. build.sh names the artifact after it
// (gate-module-<version>.bin) and the backend OTA payload must match it.
// It is a macro so the same text can be embedded in the binary as the
// searchable marker `VIGILIA_FW=<version>` (see gate-module.ino); the signing
// tool refuses to sign an image whose marker differs from the file name.
// `GATE_VERSION=x.y.z ./build.sh` overrides it with a compiler define, so this
// file is never edited to build another version.
#ifndef FIRMWARE_VERSION_TEXT
#define FIRMWARE_VERSION_TEXT "1.1.0"
#endif
inline constexpr char FIRMWARE_VERSION[] = FIRMWARE_VERSION_TEXT;
