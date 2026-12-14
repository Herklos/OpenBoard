import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { removeDomain } from "../src/domain.ts"
import { ROOT, codeOf, tmpProject } from "./helpers.ts"

const main = join(ROOT, "src/main.ts")

function dropGeneral(dir: string) {
  const path = join(dir, ".board/domains/installed.json")
  const manifest = JSON.parse(readFileSync(path, "utf8"))
  delete manifest.domains.general
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n")
  rmSync(join(dir, ".board/domains/general.yaml"), { force: true })
}

function runUp(cwd: string): { child: ChildProcess; out: () => string } {
  let out = ""
  const child = spawn(process.execPath, [main, "up", "--port", "0", "--no-opencode"], { cwd, stdio: ["ignore", "pipe", "pipe"] })
  child.stdout?.setEncoding("utf8")
  child.stderr?.setEncoding("utf8")
  child.stdout?.on("data", (chunk) => { out += chunk })
  child.stderr?.on("data", (chunk) => { out += chunk })
  return { child, out: () => out }
}

async function waitFor(pred: () => boolean, ms = 15_000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error("timeout waiting")
    await new Promise((r) => setTimeout(r, 50))
  }
}

test("openboard init always installs the general domain", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const keys = () => Object.keys(JSON.parse(readFileSync(join(p.dir, ".board/domains/installed.json"), "utf8")).domains)
  assert.ok(keys().includes("general"))
  dropGeneral(p.dir)
  assert.equal(keys().includes("general"), false)
  assert.equal(p.cli(["init", p.dir]).code, 0)
  assert.ok(keys().includes("general"))
})

test("openboard domain remove general is refused with a code and one next step", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const refused = p.cli(["domain", "remove", "general"])
  assert.equal(refused.code, 1)
  assert.match(refused.out, /general_required/)
  assert.match(refused.out, /always installed/)
  assert.equal(refused.out.trim().split("\n").length, 1)
  assert.match(refused.out, /Leave general installed/)
  assert.equal(codeOf(() => removeDomain(p.dir, "general")), "general_required")
  assert.ok(Object.hasOwn(JSON.parse(readFileSync(join(p.dir, ".board/domains/installed.json"), "utf8")).domains, "general"))
})

test("openboard domain list shows general as always", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const list = p.cli(["domain", "list"])
  assert.match(list.out, /general\s+full\s+always\s+/)
  assert.doesNotMatch(list.out, /general\s+full\s+installed/)
  assert.match(list.out, /engineering\s+full\s+installed/)
})

test("doctor reports a missing general domain and doctor --fix installs it", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  dropGeneral(p.dir)
  const report = p.cli(["doctor"])
  assert.match(report.out, /FAIL\s+domains: general is not installed\. Run openboard doctor --fix/)
  assert.equal(p.cli(["doctor", "--fix"]).code, 0)
  assert.ok(Object.hasOwn(JSON.parse(readFileSync(join(p.dir, ".board/domains/installed.json"), "utf8")).domains, "general"))
  assert.doesNotMatch(p.cli(["doctor"]).out, /general is not installed/)
})

test("openboard up installs a missing general domain once and says so", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  dropGeneral(p.dir)
  const first = runUp(p.dir)
  await waitFor(() => /web: http:\/\//.test(first.out()))
  first.child.kill("SIGTERM")
  await waitFor(() => first.child.exitCode !== null || first.child.signalCode !== null)
  const mentions = first.out().split("\n").filter((line) => /installed general/.test(line))
  assert.deepEqual(mentions, ["installed general; it stays on every board"])
  assert.ok(Object.hasOwn(JSON.parse(readFileSync(join(p.dir, ".board/domains/installed.json"), "utf8")).domains, "general"))
  const second = runUp(p.dir)
  await waitFor(() => /web: http:\/\//.test(second.out()))
  second.child.kill("SIGTERM")
  await waitFor(() => second.child.exitCode !== null || second.child.signalCode !== null)
  assert.equal(second.out().split("\n").filter((line) => /installed general/.test(line)).length, 0)
})

test("README and --help say general is always installed", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  const domains = readme.split("## Domains")[1]?.split("\n## ")[0] ?? ""
  assert.match(domains, /general is always installed/)
  const help = tmpProject().cli(["--help"]).out
  assert.match(help, /general is always installed/)
})
