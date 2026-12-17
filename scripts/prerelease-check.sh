#!/bin/sh
# Simulate the next changelog heading and package version, then run the tests that read them.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
if [ "${1:-}" != "" ]; then
  ROOT=$(cd "$1" && pwd)
fi
grep -q '^## Unreleased$' "$ROOT/CHANGELOG.md" || { echo "prerelease-check: no ## Unreleased section, nothing to simulate"; exit 0; }
work=$(mktemp -d)
cleanup() { rm -rf "$work"; }
trap cleanup EXIT
cp -a "$ROOT/." "$work/"
rm -rf "$work/.git"
git init -q "$work"
node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const root = process.argv[1]
const pkgPath = join(root, "package.json")
const raw = readFileSync(pkgPath, "utf8")
const version = JSON.parse(raw).version
const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
if (!m) { process.stderr.write("prerelease-check: bad version\n"); process.exit(1) }
const next = `${m[1]}.${m[2]}.${Number(m[3]) + 1}`
const today = new Date().toISOString().slice(0, 10)
const bumped = raw.replace(/"version"\s*:\s*"[^"]+"/, `"version": "${next}"`)
if (bumped === raw) { process.stderr.write("prerelease-check: version field missing\n"); process.exit(1) }
writeFileSync(pkgPath, bumped)
const clPath = join(root, "CHANGELOG.md")
const cl = readFileSync(clPath, "utf8")
writeFileSync(clPath, cl.replace(/^## Unreleased$/m, `## ${next} - ${today}`))
' "$work"
cd "$work"
unset NODE_TEST_CONTEXT NODE_TEST_WORKER_ID
fail=0
for f in $(find test -name '*.test.ts' -type f | sort); do
  [ -f "$f" ] || continue
  if grep -qE 'CHANGELOG\.md|package\.json' "$f"; then
    if out=$(node --test "$f" 2>&1); then
      :
    else
      echo "prerelease-check: fail $f"
      printf '%s\n' "$out"
      fail=1
    fi
  fi
done
exit "$fail"
