import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs"
import { join } from "node:path"
import { tmpProject } from "./helpers.ts"

function project() {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  assert.equal(p.cli(["domain", "install", "ops"]).code, 0)
  return p
}
const lines = (out: string) => out.split("\n").filter((l) => /\bdomains:/.test(l))

test("doctor lists missing full domains without writing; all installed prints only the file check", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  assert.equal(p.cli(["domain", "install", "projects"]).code, 0)
  const snapshot = () => readdirSync(join(p.dir, ".board"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const path = join(e.parentPath, e.name)
      return { path, contents: readFileSync(path), mtimeMs: statSync(path).mtimeMs }
    })
    .sort((a, b) => a.path.localeCompare(b.path))
  const before = snapshot()
  const l = lines(p.cli(["doctor"]).out)
  assert.deepEqual(snapshot(), before)
  assert.equal(l.length, 2, l.join("\n"))
  assert.match(l[0]!, /^ok\s+domains: \d+ files match installed\.json/)
  assert.equal(l[1], "ok    domains: available, not installed: ops, product. Install: openboard domain install ops, openboard domain install product")
  for (const name of ["ops", "product"]) assert.equal(p.cli(["domain", "install", name]).code, 0)
  const full = lines(p.cli(["doctor"]).out)
  assert.equal(full.length, 1, full.join("\n"))
  assert.match(full[0]!, /^ok\s+domains: \d+ files match installed\.json/)
})

test("doctor: missing domain file is blocking; modified warns; shared path is one missing line", () => {
  const p = project()
  assert.equal(p.cli(["domain", "install", "security"]).code, 0)
  const manifest = JSON.parse(readFileSync(join(p.dir, ".board/domains/installed.json"), "utf8"))
  const files = Object.keys(manifest.domains.ops.files).filter((f: string) => f.endsWith(".yaml"))
  assert.ok(files.length >= 2, "ops installs workflow files")
  const [gone, edited] = files as [string, string]
  appendFileSync(join(p.dir, edited), "\n# mine\n")
  assert.match(lines(p.cli(["doctor"]).out).join("\n"), new RegExp(`warn\\s+domains: ${edited.replaceAll(".", "\\.")} is modified \\(yours; kept on upgrade\\)`))
  rmSync(join(p.dir, gone))
  const fail = p.cli(["doctor"])
  assert.equal(fail.code, 1, fail.out)
  assert.match(lines(fail.out).join("\n"), new RegExp(`FAIL\\s+domains: ${gone.replaceAll(".", "\\.")} is missing`))
  const shared = ".board/workflows/coding-task.yaml"
  assert.ok(Object.hasOwn(manifest.domains.engineering.files, shared) && Object.hasOwn(manifest.domains.security.files, shared))
  rmSync(join(p.dir, shared), { force: true })
  const sharedFail = p.cli(["doctor"])
  assert.equal(sharedFail.code, 1, sharedFail.out)
  const missing = lines(sharedFail.out).filter((l) => l.includes(shared))
  assert.equal(missing.length, 1, lines(sharedFail.out).join("\n"))
  assert.match(missing[0]!, /FAIL\s+domains: .* is missing/)
})

test("doctor: no or invalid installed.json is non-blocking warn or silent", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  rmSync(join(p.dir, ".board/domains/installed.json"), { force: true })
  assert.equal(lines(p.cli(["doctor"]).out).length, 0)
  writeFileSync(join(p.dir, ".board/domains/installed.json"), "{ not json")
  assert.deepEqual(lines(p.cli(["doctor"]).out), ["warn  domains: installed.json is unreadable or invalid"])
})
