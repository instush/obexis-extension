#!/bin/bash
# Zips the extension for the Chrome Web Store (or for sharing) into
# dist/obexis-<version>.zip, with manifest.json at the zip's root.
# Usage: scripts/package.sh
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(python3 -c 'import json; print(json.load(open("extension/manifest.json"))["version"])')
mkdir -p dist
OUT="dist/obexis-$VERSION.zip"
rm -f "$OUT"
(cd extension && zip -qr -X "../$OUT" . -x '.*' -x '*/.*')
echo "Packaged $(pwd)/$OUT ($(du -h "$OUT" | cut -f1 | tr -d ' '))"
