#!/usr/bin/env bash
# Builds the gate module firmware and names the OTA artifact after the version
# declared in version.h: build/gate-module-<version>.bin
#
# Partition table: partitions.csv in this folder (two OTA slots of 0x1E0000
# bytes plus the 'cfg' provisioning partition). It cannot be changed by OTA once
# a module is sealed.
#
# Usage: ./build.sh                       (arduino-cli must be on PATH)
#        ARDUINO_CLI=/path/to/arduino-cli ./build.sh
#        GATE_VERSION=1.1.2 ./build.sh    build a different version: it is passed to the
#                                         compiler as -DFIRMWARE_VERSION_TEXT, so
#                                         version.h is never edited (an interrupted
#                                         build cannot leave it changed); the
#                                         VIGILIA_FW marker and the artifact name
#                                         follow it.
#
# The build is NOT bit-for-bit reproducible (timestamps and paths end up in the
# binary): sign and publish exactly the file this script produced, never a rebuild.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
CLI="${ARDUINO_CLI:-arduino-cli}"
OTA_SLOT_BYTES=$((0x1E0000))

if [[ -n "${GATE_VERSION:-}" ]]; then
  if [[ ! "$GATE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "error: GATE_VERSION must look like 1.2.3" >&2
    exit 1
  fi
  VERSION="$GATE_VERSION"
  EXTRA_ARGS=(--build-property "compiler.cpp.extra_flags=-DFIRMWARE_VERSION_TEXT=\"${VERSION}\"")
  echo "building version ${VERSION} (compiler define; version.h untouched)"
else
  VERSION="$(sed -n 's/.*define FIRMWARE_VERSION_TEXT "\([0-9]*\.[0-9]*\.[0-9]*\)".*/\1/p' version.h)"
  EXTRA_ARGS=()
fi
if [[ -z "$VERSION" ]]; then
  echo "error: could not read FIRMWARE_VERSION_TEXT from version.h" >&2
  exit 1
fi

"$CLI" compile --profile gate-module --warnings all ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"} --output-dir build .

# The marker inside the binary must be the version this script is naming it after.
if ! grep -a -q "VIGILIA_FW=${VERSION}" build/gate-module.ino.bin; then
  echo "error: build/gate-module.ino.bin does not carry VIGILIA_FW=${VERSION} (stale objects?)" >&2
  exit 1
fi

cp build/gate-module.ino.bin "build/gate-module-${VERSION}.bin"
SIZE="$(stat -c %s "build/gate-module-${VERSION}.bin")"
if (( SIZE > OTA_SLOT_BYTES )); then
  echo "error: image is ${SIZE} bytes, the OTA slot holds ${OTA_SLOT_BYTES}" >&2
  exit 1
fi
echo
echo "artifact: build/gate-module-${VERSION}.bin (${SIZE} of ${OTA_SLOT_BYTES} bytes, margin $((OTA_SLOT_BYTES - SIZE)))"
sha256sum "build/gate-module-${VERSION}.bin"

# Files for a USB flash that must KEEP the NVS and the provisioning (offsets in the README):
#   0x1000  build/gate-module.ino.bootloader.bin
#   0x8000  build/gate-module.ino.partitions.bin
#   0xe000  boot_app0.bin (from the core: tools/partitions/boot_app0.bin)
#   0x10000 build/gate-module.ino.bin
# Never write 0x9000 (nvs) nor 0x3D0000 (cfg) on a provisioned module.
# build/gate-module.ino.merged.bin (from 0x0) overwrites EVERYTHING: new board only.

# Next step (NOT done here: the private key lives outside the repository):
# an OTA image is accepted by the module only if it is signed.
echo
echo "next: sign it with the OTA key kept outside the repo, e.g."
echo "  node tools/sign-firmware.mjs sign --key <ota-signing-primary.pem> --bin build/gate-module-${VERSION}.bin"
echo "then copy gate-module-${VERSION}.bin and gate-module-${VERSION}.bin.sig to the backend HUB_FIRMWARE_DIR."
