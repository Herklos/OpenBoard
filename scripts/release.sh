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
# Probe the flag (bsdtar supports these even when --help omits them). Before -f.
tar_supports() {
  tar "$1" -cf /dev/null -T /dev/null >/dev/null 2>&1
}
TAR_FLAGS=()
if tar_supports --no-xattrs; then
  TAR_FLAGS+=(--no-xattrs)
fi
if tar_supports --no-mac-metadata; then
  TAR_FLAGS+=(--no-mac-metadata)
fi
# bash 3.2 + set -u: empty "${arr[@]}" is unbound; ${arr[@]+"${arr[@]}"} is safe.
tar ${TAR_FLAGS[@]+"${TAR_FLAGS[@]}"} -czf "$OUT/$NAME.tar.gz" -C "$STAGE" "$NAME"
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
