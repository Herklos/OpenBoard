#!/bin/bash
# Build a local archive of this checkout and check that the extracted CLI can init and pass doctor.
# No tag, no upload, no network.
set -euo pipefail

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

mkdir -p "$STAGE/$NAME"
cp -a bin dist templates docs LICENSE package.json README.md CHANGELOG.md "$STAGE/$NAME/"

mkdir -p "$OUT"
tar -czf "$OUT/$NAME.tar.gz" -C "$STAGE" "$NAME"

if command -v shasum >/dev/null 2>&1; then
  (cd "$OUT" && shasum -a 256 "$NAME.tar.gz" > "$NAME.tar.gz.sha256")
else
  (cd "$OUT" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")
fi
HEX=$(awk '{print $1}' "$OUT/$NAME.tar.gz.sha256")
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
