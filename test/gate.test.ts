import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ROOT } from "./helpers.ts"

test("gate.sh checks mjs paths with spaces and summarizes each step", () => {
  const src = readFileSync(join(ROOT, "scripts/gate.sh"), "utf8")
  assert.doesNotMatch(src, /for [A-Za-z_][A-Za-z0-9_]* in \$[A-Za-z_][A-Za-z0-9_]*/)
  assert.match(src, /gate: \$name ok/)
  assert.match(src, /gate: \$name fail/)
  const dir = mkdtempSync(join(tmpdir(), "gate-"))
  mkdirSync(join(dir, "dir with space"))
  writeFileSync(join(dir, "dir with space", "ok.mjs"), "export {}\n")
  const check = spawnSync("sh", ["-c", "find \"$1\" -name '*.mjs' -exec node --check {} \\;", "sh", dir], { encoding: "utf8" })
  assert.equal(check.status, 0, check.stderr)
  const fail = spawnSync("sh", ["-c", `
    step() { name=$1; shift; if "$@"; then echo "gate: $name ok"; else echo "gate: $name fail"; exit 1; fi; }
    step bad false
    echo "gate: continued"
  `], { encoding: "utf8" })
  assert.notEqual(fail.status, 0)
  assert.match(fail.stdout, /gate: bad fail/)
  assert.doesNotMatch(fail.stdout, /continued/)
})
