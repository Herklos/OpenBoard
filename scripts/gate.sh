#!/bin/sh
# Local gate. No network, no gh. Stops at the first failure.
set -eu
cd "$(dirname "$0")/.."

echo "gate: typecheck"
npm run typecheck

echo "gate: test"
npm test

echo "gate: conformance"
npm run conformance

echo "gate: node --check"
files=$(find . -name '*.mjs' -not -path './node_modules/*' -not -path './spikes/oc/*')
for f in $files; do
  node --check "$f"
done

echo "gate: ok"
