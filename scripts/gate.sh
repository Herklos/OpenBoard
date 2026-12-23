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

MIN_TESTS=${MIN_TESTS:-1000}
COUNT_FILE=$(mktemp)

run_tests() {
  log=$(mktemp)
  rc=0
  node --test --test-concurrency="${TEST_CONCURRENCY:-2}" --test-reporter=spec "test/**/*.test.ts" >"$log" 2>&1 || rc=$?
  cat "$log"
  if [ "$rc" -ne 0 ]; then
    failed=$(sed -n 's/^test at \(test\/[^:]*\):.*/\1/p' "$log" | sort -u)
    if [ -n "$failed" ]; then
      echo "gate: rerunning failed files once, serially: $failed"
      rc=0
      for file in $failed; do [ -f "$file" ] || rc=1; done
      node --test --test-concurrency=1 --test-reporter=spec $failed || rc=1
    fi
  fi
  node scripts/test-floor.mjs "$MIN_TESTS" <"$log" >"$COUNT_FILE" || rc=1
  rm -f "$log"
  return $rc
}

step chrome chrome_available
step typecheck npm run typecheck
step lint npm run lint
step test run_tests
echo "gate: $(cat "$COUNT_FILE")"
rm -f "$COUNT_FILE"
step prerelease sh scripts/prerelease-check.sh
step tear npm run test:tear
step conformance npm run conformance
step node-check find . -name '*.mjs' -not -path './node_modules/*' -not -path './spikes/oc/*' -exec node --check {} \;

n=$(node --input-type=module -e '
import { readdirSync, readFileSync } from "node:fs"
let n = 0
const walk = (dir) => {
  for (const file of readdirSync(dir)) {
    const path = dir + "/" + file
    if (file === "skips.test.ts") continue
    try {
      if (readdirSync(path)) { walk(path); continue }
    } catch { /* a file */ }
    if (!file.endsWith(".test.ts")) continue
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (/skip/.test(line) && /quarantined:/.test(line)) n++
    }
  }
}
walk("test")
process.stdout.write(String(n))
')
echo "gate: $n quarantined"
echo "gate: ok"
