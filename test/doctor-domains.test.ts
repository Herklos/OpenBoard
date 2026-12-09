import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs"
import { join } from "node:path"
import { tmpProject } from "./helpers.ts"

function project() {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  assert.equal(p.cli(["domain", "install", "ops"]).code, 0)
  return p
}
const lines = (out: string) => out.split("\n").filter((l) => /\bdomains:/.test(l))

test("doctor: installed domain files that match installed.json are one ok line", () => {
  const p = project()
  const l = lines(p.cli(["doctor"]).out)
  assert.equal(l.length, 1, l.join("\n"))
  assert.match(l[0]!, /^ok\s+domains: \d+ files match installed\.json/)
})

test("doctor: a missing domain file is a blocking failure, a modified one a warning that names the file", () => {
  const p = project()
  const manifest = JSON.parse(readFileSync(join(p.dir, ".board/domains/installed.json"), "utf8"))
  const files = Object.keys(manifest.domains.ops.files).filter((f: string) => f.endsWith(".yaml"))
  assert.ok(files.length >= 2, "ops installs workflow files")
  const [gone, edited] = files as [string, string]
  appendFileSync(join(p.dir, edited), "\n# mine\n")
  const warn = p.cli(["doctor"])
  assert.match(lines(warn.out).join("\n"), new RegExp(`warn\\s+domains: ${edited.replaceAll(".", "\\.")} is modified \\(yours; kept on upgrade\\)`))
  assert.doesNotMatch(lines(warn.out).join("\n"), /FAIL/)
  rmSync(join(p.dir, gone))
  const fail = p.cli(["doctor"])
  assert.equal(fail.code, 1, fail.out)
  assert.match(lines(fail.out).join("\n"), new RegExp(`FAIL\\s+domains: ${gone.replaceAll(".", "\\.")} is missing`))
})

test("doctor: no installed.json is not a failure and prints no domains line", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  rmSync(join(p.dir, ".board/domains/installed.json"), { force: true })
  const r = p.cli(["doctor"])
  assert.equal(lines(r.out).length, 0, r.out)
  writeFileSync(join(p.dir, ".board/domains/installed.json"), "{ not json")
  assert.match(lines(p.cli(["doctor"]).out).join("\n"), /warn\s+domains: .*installed\.json/)
})
