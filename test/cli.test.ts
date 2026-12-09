import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, tmp, tmpProject } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { sandboxUsable } from "../src/sandbox.ts"
import { loadConfig } from "../src/config.ts"
import { A, PASS } from "./helpers.ts"

function project() {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const s = b.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  b.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  b.submit("s-plan", s.id, { summary: "draft" })
  b.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  b.verify("s-crit", s.id, { verdict: "accept" })
  b.file({ kind: "spec_row", title: "Second row" }, "planner")
  b.close()
  return { ...p, spec: s.id }
}

test("list, list --needs-you, list --status and show read the journal and never write it", () => {
  const p = project()
  const before = readFileSync(p.log)
  const all = p.cli(["list"])
  assert.equal(all.code, 0, all.out)
  assert.match(all.out, /S-1.*awaiting_approval.*Retries are bounded/)
  assert.match(all.out, /S-2.*queued.*Second row/)
  const needs = p.cli(["list", "--needs-you"])
  assert.match(needs.out, /S-1/)
  assert.doesNotMatch(needs.out, /S-2/)
  const open = p.cli(["list", "--status", "open"])
  assert.match(open.out, /S-2/)
  assert.equal(p.cli(["list", "--status", "done"]).out.trim(), "")
  const show = p.cli(["show", "S-1"])
  assert.equal(show.code, 0)
  assert.match(show.out, /Retries are bounded/)
  assert.match(show.out, /awaiting_approval/)
  assert.equal(p.cli(["show", "S-99"]).code, 1)
  assert.deepEqual(readFileSync(p.log), before)
})

test("an expired lease shows as expired in list, without writing the journal", () => {
  const p = project()
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2020-01-01T00:00:00Z"))
  b.claim("planner", { session: "s-p2", model: "anthropic/claude-opus-5-5", agent: "planner" })
  b.close()
  const before = readFileSync(p.log)
  const r = p.cli(["list"])
  assert.match(r.out, /S-2.*lease expired/)
  assert.deepEqual(readFileSync(p.log), before)
})

test("verify: clean chain, torn last line reported but not fixed, broken chain exits 1", () => {
  const p = project()
  assert.equal(p.cli(["verify"]).code, 0)
  assert.match(p.cli(["verify"]).out, /ok/i)
  appendFileSync(p.log, '{"seq":99,"ts":"x","ty')
  const torn = readFileSync(p.log)
  const r = p.cli(["verify"])
  assert.equal(r.code, 0)
  assert.match(r.out, /torn|truncated/i)
  assert.deepEqual(readFileSync(p.log), torn)
  const lines = readFileSync(p.log, "utf8").split("\n")
  lines[0] = lines[0]!.replace("Retries are bounded", "x")
  writeFileSync(p.log, lines.join("\n"))
  const bad = p.cli(["verify"])
  assert.equal(bad.code, 1)
  assert.match(bad.out, /line 1/)
})

test("a command outside an initialised project, an unknown command and --help", () => {
  const p = tmpProject()
  const r = p.cli(["list"])
  assert.equal(r.code, 1)
  assert.match(r.out, /openboard init/)
  assert.equal(p.cli(["nope"]).code, 1)
  const h = p.cli(["--help"])
  assert.equal(h.code, 0)
  for (const c of ["init", "list", "show", "verify", "doctor"]) assert.match(h.out, new RegExp(c))
})

const withSandbox = sandboxUsable()
const env = (home: string, extra: Record<string, string> = {}) => ({ HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", OPENCODE_SERVER_PASSWORD: "hunter2-secret", ...extra })

test("doctor: a healthy project passes, exit 0, no secret and no OPENCODE_ variable in the output", { skip: !withSandbox && "sandbox not usable" }, () => {
  const p = project()
  const r = p.cli(["doctor"], { ...env(tmp()), PATH: "/usr/bin:/bin" })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /node/i)
  assert.match(r.out, /sandbox/i)
  assert.match(r.out, /journal/i)
  assert.doesNotMatch(r.out, /hunter2|OPENCODE_/)
  assert.doesNotMatch(r.out, /FAIL/)
})

test("doctor: no bwrap is a blocking failure; opencode is only asked for its version when it is on the PATH", { skip: process.platform !== "linux" }, () => {
  const p = project()
  const bin = tmp()
  const trace = join(bin, "trace")
  writeFileSync(join(bin, "opencode"), `#!/bin/sh\necho "$@ $OPENCODE_SERVER_PASSWORD" >> ${trace}\necho "opencode v9.9.9"\n`)
  chmodSync(join(bin, "opencode"), 0o755)
  const r = p.cli(["doctor"], { ...env(tmp()), PATH: bin + ":/nonexistent" })
  assert.equal(r.code, 1)
  assert.match(r.out, /FAIL.*sandbox/i)
  assert.match(r.out, /v9\.9\.9/)
  assert.equal(readFileSync(trace, "utf8"), "--version \n")
  const none = p.cli(["doctor"], { ...env(tmp()), PATH: "/nonexistent" })
  assert.match(none.out, /warn.*opencode/i)
})

test("doctor: a missing or altered install is reported, a broken journal fails", { skip: !withSandbox && "sandbox not usable" }, () => {
  const p = project()
  const e = { ...env(tmp()), PATH: "/usr/bin:/bin" }
  rmSync(join(p.dir, ".opencode/agents/owner.md"))
  const r = p.cli(["doctor"], e)
  assert.equal(r.code, 1)
  assert.match(r.out, /FAIL.*owner\.md/)
  assert.equal(p.cli(["init", p.dir]).code, 0)
  writeFileSync(join(p.dir, ".opencode/agents/builder.md"), "mine\n")
  const w = p.cli(["doctor"], e)
  assert.equal(w.code, 0, w.out)
  assert.match(w.out, /warn.*builder\.md/)
  writeFileSync(join(p.dir, ".opencode/plugins/openboard.js"), "// tampered\n")
  assert.match(p.cli(["doctor"], e).out, /FAIL.*openboard\.js/)
  const lines = readFileSync(p.log, "utf8").split("\n")
  lines[0] = lines[0]!.replace("Retries are bounded", "x")
  writeFileSync(p.log, lines.join("\n"))
  assert.match(p.cli(["doctor"], e).out, /FAIL.*journal/i)
})

test("bin/openboard runs the bundle", () => {
  const p = project()
  const r = spawnSync(join(ROOT, "bin/openboard"), ["list"], { cwd: p.dir, encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /S-1/)
})
