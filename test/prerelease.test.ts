import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ROOT } from "./helpers.ts"

test("prerelease check fails a test tied to the first changelog section", () => {
  const gate = readFileSync(join(ROOT, "scripts/gate.sh"), "utf8")
  assert.match(gate, /prerelease-check\.sh/)
  const release = readFileSync(join(ROOT, "docs/RELEASE.md"), "utf8")
  assert.match(release, /prerelease-check\.sh/)
  const dir = mkdtempSync(join(tmpdir(), "prerelease-fix-"))
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", version: "0.1.0", type: "module" }) + "\n")
  writeFileSync(join(dir, "CHANGELOG.md"), "## Unreleased\n\n- alpha\n\n## 0.1.0 - 2020-01-01\n\n- old\n")
  mkdirSync(join(dir, "test"))
  writeFileSync(join(dir, "test/coupled.test.ts"), `
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
const root = new URL("..", import.meta.url).pathname
test("first section", () => {
  const text = readFileSync(root + "/CHANGELOG.md", "utf8")
  assert.match(text, /^## Unreleased\\n/)
})
`)
  writeFileSync(join(dir, "test/loose.test.ts"), `
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
const root = new URL("..", import.meta.url).pathname
test("version is semver", () => {
  const version = JSON.parse(readFileSync(root + "/package.json", "utf8")).version
  assert.match(version, /^\\d+\\.\\d+\\.\\d+$/)
})
`)
  const run = spawnSync("sh", [join(ROOT, "scripts/prerelease-check.sh"), dir], { encoding: "utf8" })
  assert.notEqual(run.status, 0, run.stdout + run.stderr)
  const out = run.stdout + run.stderr
  assert.match(out, /coupled\.test\.ts/)
  assert.doesNotMatch(out, /loose\.test\.ts/)
  rmSync(dir, { recursive: true, force: true })
})

test("prerelease check skips when the changelog has no Unreleased section", () => {
  const dir = mkdtempSync(join(tmpdir(), "prerelease-released-"))
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", version: "0.1.0", type: "module" }) + "\n")
  writeFileSync(join(dir, "CHANGELOG.md"), "## 0.1.0 - 2020-01-01\n\n- old\n")
  mkdirSync(join(dir, "test"))
  writeFileSync(join(dir, "test/coupled.test.ts"), `
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
const root = new URL("..", import.meta.url).pathname
test("version is the released one", () => {
  const version = JSON.parse(readFileSync(root + "/package.json", "utf8")).version
  assert.equal(version, "0.1.0")
})
`)
  const run = spawnSync("sh", [join(ROOT, "scripts/prerelease-check.sh"), dir], { encoding: "utf8" })
  const out = run.stdout + run.stderr
  assert.equal(run.status, 0, out)
  assert.match(out, /prerelease-check: no ## Unreleased section, nothing to simulate/)
  assert.doesNotMatch(out, /coupled\.test\.ts/)
  rmSync(dir, { recursive: true, force: true })
})
