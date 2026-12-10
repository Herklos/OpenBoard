#!/bin/bash
# One-time setup: the engine's dependency, and the opencode versions under test in oc/<version>/ (about 1.4 GB each).
set -e
cd "$(dirname "$0")"
(cd .. && npm ci)
VERSIONS=${VERSIONS:-"2.5.1 2.5.0 2.4.6"}
for v in $VERSIONS; do
  mkdir -p oc/$v
  (cd oc/$v && { [ -f package.json ] || npm init -y >/dev/null; } && npm install --no-audit --no-fund @opencode/cli@$v @opencode/plugin@$v @opencode/sdk@$v)
done
ln -sfn oc/${VERSIONS%% *}/node_modules node_modules
