#!/bin/sh
# Local gate. No network, no gh. Stops at the first failure.
set -eu
cd "$(dirname "$0")/.."

step() {
  name=$1
  shift
  if out=$("$@" 2>&1); then
    echo "gate: $name ok"
  else
    echo "gate: $name fail"
    printf '%s\n' "$out"
    exit 1
  fi
}

chrome_available() {
  [ "${GATE_ALLOW_NO_CHROME:-}" = 1 ] && return 0
  for candidate in "${CHROME:-}" "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do
    [ -x "$candidate" ] && [ -f "$candidate" ] && return 0
  done
  echo 'gate: Chrome-driven tests need Chrome: set CHROME (or GATE_ALLOW_NO_CHROME=1 to skip them knowingly)'
  return 1
}

step chrome chrome_available
step typecheck npm run typecheck
step lint npm run lint
step test npm test
step prerelease sh scripts/prerelease-check.sh
step tear npm run test:tear
step conformance npm run conformance
step node-check find . -name '*.mjs' -not -path './node_modules/*' -not -path './spikes/oc/*' -exec node --check {} \;

n=$(node --input-type=module -e '
import { readdirSync, readFileSync } from "node:fs"
let n = 0
for (const file of readdirSync("test")) {
  if (!file.endsWith(".ts") || file === "skips.test.ts") continue
  for (const line of readFileSync("test/" + file, "utf8").split("\n")) {
    if (/skip/.test(line) && /quarantined:/.test(line)) n++
  }
}
process.stdout.write(String(n))
')
echo "gate: $n quarantined"
echo "gate: ok"
