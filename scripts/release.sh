#!/bin/bash
# Build a local archive of this checkout and check that the extracted CLI can init and pass doctor.
# No tag, no upload, no network.
set -euo pipefail
export COPYFILE_DISABLE=1

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${OB_RELEASE_OUT:-$ROOT/release-out}
VERSION=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$ROOT/package.json")
NAME="openboard-${VERSION}"

STAGE=$(mktemp -d)
EXTRACT=$(mktemp -d)
HOME_TMP=$(mktemp -d)
PROJ=$(mktemp -d)
cleanup() { rm -rf "$STAGE" "$EXTRACT" "$HOME_TMP" "$PROJ"; }
trap cleanup EXIT

cd "$ROOT"
npm run build
test -f dist/tui.js

mkdir -p "$STAGE/$NAME"
cp -a bin dist templates docs LICENSE package.json README.md CHANGELOG.md "$STAGE/$NAME/"
mkdir -p "$STAGE/$NAME/test/fixtures"
cp -a test/fixtures/snapshots "$STAGE/$NAME/test/fixtures/"

mkdir -p "$OUT"
TAR_FLAGS=()
# Prefer flags that strip macOS extended attributes when the local tar supports them.
# These must come before -f; otherwise tar treats the next token as the archive path.
if tar --help 2>&1 | grep -q -- '--no-xattrs'; then
  TAR_FLAGS+=(--no-xattrs)
fi
if tar --help 2>&1 | grep -q -- '--no-mac-metadata'; then
  TAR_FLAGS+=(--no-mac-metadata)
fi
tar "${TAR_FLAGS[@]}" -czf "$OUT/$NAME.tar.gz" -C "$STAGE" "$NAME"

if command -v shasum >/dev/null 2>&1; then
  (cd "$OUT" && shasum -a 256 "$NAME.tar.gz" > SHA256SUMS)
else
  (cd "$OUT" && sha256sum "$NAME.tar.gz" > SHA256SUMS)
fi
HEX=$(awk '{print $1}' "$OUT/SHA256SUMS")
echo "sha256: $HEX"

tar -xzf "$OUT/$NAME.tar.gz" -C "$EXTRACT"
BIN="$EXTRACT/$NAME/bin/openboard"
HOME="$HOME_TMP" node "$BIN" init "$PROJ"
if ! (cd "$PROJ" && HOME="$HOME_TMP" node "$BIN" doctor); then
  echo "doctor failed in the extracted install under $PROJ" >&2
  exit 1
fi
echo "doctor ok"
echo "$OUT/$NAME.tar.gz"
