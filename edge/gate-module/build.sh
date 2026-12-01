#!/usr/bin/env bash
# Builds the gate module firmware and names the OTA artifact after the version
# declared in version.h: build/gate-module-<version>.bin
#
# Usage: ./build.sh            (arduino-cli must be on PATH)
#        ARDUINO_CLI=/path/to/arduino-cli ./build.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
CLI="${ARDUINO_CLI:-arduino-cli}"

VERSION="$(sed -n 's/.*FIRMWARE_VERSION\[\] = "\([0-9]*\.[0-9]*\.[0-9]*\)";.*/\1/p' version.h)"
if [[ -z "$VERSION" ]]; then
  echo "error: could not read FIRMWARE_VERSION from version.h" >&2
  exit 1
fi

"$CLI" compile --profile gate-module --warnings all --output-dir build .

cp build/gate-module.ino.bin "build/gate-module-${VERSION}.bin"
echo
echo "artifact: build/gate-module-${VERSION}.bin"
sha256sum "build/gate-module-${VERSION}.bin"
