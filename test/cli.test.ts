import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, tmp, tmpProject, waitForInbox } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { drainInbox } from "../src/inbox.ts"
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

test("list, show and expired leases read the journal and never write it", () => {
  const p = project()
  const before = readFileSync(p.log)
  const all = p.cli(["list"])
  assert.equal(all.code, 0, all.out)
  assert.match(all.out, /S-1.*awaiting_approval.*Retries are bounded/)
  assert.match(all.out, /S-2.*queued.*Second row/)
  assert.match(p.cli(["list", "--needs-you"]).out, /S-1/)
  assert.doesNotMatch(p.cli(["list", "--needs-you"]).out, /S-2/)
  assert.match(p.cli(["list", "--status", "open"]).out, /S-2/)
  assert.equal(p.cli(["list", "--status", "done"]).out.trim(), "")
  const show = p.cli(["show", "S-1"])
  assert.equal(show.code, 0)
  assert.match(show.out, /Retries are bounded/)
  assert.match(show.out, /awaiting_approval/)
  assert.equal(p.cli(["show", "S-99"]).code, 1)
  assert.deepEqual(readFileSync(p.log), before)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2020-01-01T00:00:00Z"))
  b.claim("planner", { session: "s-p2", model: "anthropic/claude-opus-5-5", agent: "planner" })
  b.close()
  const afterLease = readFileSync(p.log)
  assert.match(p.cli(["list"]).out, /S-2.*lease expired 2020-01-01T00:40:00.000Z/)
  assert.match(p.cli(["show", "S-2"]).out, /lease expired 2020-01-01T00:40:00.000Z/)
  assert.deepEqual(readFileSync(p.log), afterLease)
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

test("list, status, tail and verify outside a project refuse the same way; unknown commands fail", () => {
  const p = tmpProject()
  const list = p.cli(["list"])
  assert.equal(list.code, 1)
  assert.match(list.out, /openboard init/)
  for (const cmd of [["status"], ["tail", "--once"], ["verify"]] as const) {
    const r = p.cli([...cmd])
    assert.equal(r.code, list.code)
    assert.equal(r.out, list.out)
  }
  assert.equal(p.cli(["nope"]).code, 1)
})

test("--help, -h and --version cover usage and package version", () => {
  const p = tmpProject()
  const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string
  const h = p.cli(["--help"])
  assert.equal(h.code, 0)
  for (const c of ["init", "list", "show", "verify", "doctor"]) assert.match(h.out, new RegExp(c))
  assert.match(h.out, /openboard --version \| -v \| version/)
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const file = p.cli(["file", "--help"])
  assert.equal(file.code, 0, file.out)
  assert.match(file.out, /openboard file --kind/)
  assert.doesNotMatch(file.out, /openboard init/)
  assert.equal(p.cli(["web", "-h"]).code, 0)
  const dir = tmp()
  for (const spelling of ["--version", "-v", "version"]) {
    const r = p.cli([spelling], {}, dir)
    assert.equal(r.code, 0, spelling)
    assert.equal(r.out.trim(), `openboard ${version}`, spelling)
  }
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

test("doctor: no bwrap is a blocking failure; opencode checks use PATH and omit the server password", { skip: process.platform !== "linux" && "sandbox not usable" }, () => {
  const p = project()
  const bin = tmp()
  const trace = join(bin, "trace")
  writeFileSync(join(bin, "opencode"), `#!/bin/sh\necho "$@ $OPENCODE_SERVER_PASSWORD" >> ${trace}\necho "opencode v9.9.9"\n`)
  chmodSync(join(bin, "opencode"), 0o755)
  const r = p.cli(["doctor"], { ...env(tmp()), PATH: bin + ":/nonexistent" })
  assert.equal(r.code, 1)
  assert.match(r.out, /FAIL.*sandbox/i)
  assert.match(r.out, /v9\.9\.9/)
  assert.equal(readFileSync(trace, "utf8"), "--version \nauth list --format json \nmodels \n")
  const none = p.cli(["doctor"], { ...env(tmp()), PATH: "/nonexistent" })
  assert.match(none.out, /warn.*opencode/i)
})

test("doctor: missing install and broken journal fail; verified opencode is ok", { skip: !withSandbox && "sandbox not usable" }, () => {
  const p = project()
  const e = { ...env(tmp()), PATH: "/usr/bin:/bin" }
  rmSync(join(p.dir, ".opencode/agents/owner.md"))
  const r = p.cli(["doctor"], e)
  assert.equal(r.code, 1)
  assert.match(r.out, /FAIL.*owner\.md/)
  assert.equal(p.cli(["init", p.dir]).code, 0)
  writeFileSync(join(p.dir, ".opencode/plugins/openboard.js"), "// tampered\n")
  assert.match(p.cli(["doctor"], e).out, /FAIL.*openboard\.js/)
  const lines = readFileSync(p.log, "utf8").split("\n")
  lines[0] = lines[0]!.replace("Retries are bounded", "x")
  writeFileSync(p.log, lines.join("\n"))
  const broken = p.cli(["doctor"], e)
  assert.equal(broken.code, 1)
  assert.match(broken.out, /FAIL {2}journal: hash chain broken at line 1/)
  const q = project()
  const bin = tmp()
  writeFileSync(join(bin, "opencode"), `#!/bin/sh\necho '2.5.1'\n`)
  chmodSync(join(bin, "opencode"), 0o755)
  assert.match(q.cli(["doctor"], { ...env(tmp()), PATH: `${bin}:/usr/bin:/bin` }).out, /ok\s+opencode: 2\.5\.1/)
})

test("show last verify and evidence are the last judged submission", () => {
  const p = project()
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  b.decide(p.spec, "approve")
  b.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, p.spec)
  const task = b.file({ kind: "task", title: "Bound retries", cites: [p.spec] }, "planner")
  b.submit("s-split", p.spec, { summary: "split" })
  for (let i = 1; i <= 3; i++) {
    b.claim("builder", { session: `b${i}`, model: "openai/gpt-6.2-sol", agent: "builder" }, task.id)
    b.submit(`b${i}`, task.id, { evidence: { ...PASS, note: `round-${i}` }, summary: `round-${i}` })
    b.claim("reviewer", { session: `r${i}`, model: "anthropic/claude-opus-5-5", agent: "reviewer" }, task.id)
    b.verify(`r${i}`, task.id, { verdict: "reject", reason: `miss ${i}` })
  }
  b.close()
  const shown = p.cli(["show", task.id])
  assert.match(shown.out, /last verify: reject by reviewer — loop_exhausted: miss 3/)
  assert.match(shown.out, /evidence:.*round-3/)
  assert.doesNotMatch(shown.out, /evidence:.*round-2/)
  const q = project()
  const b2 = Board.open(q.log, loadConfig(join(q.dir, ".board")))
  b2.decide(q.spec, "approve")
  b2.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, q.spec)
  b2.file({ kind: "task", title: "Bound retries", cites: [q.spec] }, "planner")
  b2.submit("s-split", q.spec, { evidence: "unreviewed split", summary: "split now" })
  b2.close()
  const evidence = q.cli(["show", q.spec])
  assert.match(evidence.out, /last verify: accept by reviewer\n {2}evidence: draft/)
  assert.doesNotMatch(evidence.out, /evidence: unreviewed split/)
})

test("list rejects unknown status; show names step, last verdict and history", () => {
  const p = project()
  assert.match(p.cli(["list", "--status", "nope"]).out, /Unknown status/)
  assert.match(p.cli(["list", "--nope"]).out, /Unknown flag/)
  const show = p.cli(["show", "S-1"])
  assert.match(show.out, /step: 3\/4/)
  assert.match(show.out, /last verify: accept by reviewer/)
  assert.match(show.out, /history:/)
  assert.match(show.out, /filed planner/)
})

test("status names unread and same-family blockers and does not write; tail --once is read-only", () => {
  const unread = project()
  const b = Board.open(unread.log, loadConfig(join(unread.dir, ".board")))
  b.decide(unread.spec, "approve")
  const task = b.file({ kind: "task", title: "Bound retries", cites: [unread.spec] }, "builder")
  b.claim("builder", A)
  b.submit(A.session, task.id, { evidence: PASS })
  b.close()
  writeFileSync(join(unread.dir, ".opencode/agents/reviewer.md"), "---\ndescription: reviewer\nmode: primary\n---\n")
  const log = readFileSync(unread.log)
  assert.match(unread.cli(["status"]).out, /blocked: the family of reviewer cannot be read/)
  assert.deepEqual(readFileSync(unread.log), log)
  const same = project()
  const board = Board.open(same.log, loadConfig(join(same.dir, ".board")))
  board.decide(same.spec, "approve")
  const work = board.file({ kind: "task", title: "Bound retries", cites: [same.spec] }, "builder")
  board.claim("builder", A)
  board.submit(A.session, work.id, { evidence: PASS })
  board.close()
  writeFileSync(join(same.dir, ".opencode/agents/reviewer.md"), "---\ndescription: reviewer\nmode: primary\nmodel: openai/gpt-6.2-sol\n---\n")
  assert.match(same.cli(["status"]).out, /blocked: same family as the work \(openai\)/)
  const p = project()
  const before = readFileSync(p.log)
  assert.match(p.cli(["tail", "--once"]).out, /filed S-1/)
  assert.deepEqual(readFileSync(p.log), before)
})

test("doctor providers reports presence only and never prints auth values", () => {
  const p = project()
  const home = tmp()
  const data = join(home, "data")
  mkdirSync(join(data, "opencode"), { recursive: true })
  const xai = "SENTINEL-SECRET-xai-do-not-print"
  const openai = "SENTINEL-SECRET-openai-do-not-print"
  const envKey = "SENTINEL-SECRET-env-do-not-print"
  writeFileSync(join(data, "opencode", "auth.json"), JSON.stringify({
    xai: { type: "api", key: xai },
    openai: { type: "api", key: openai },
  }))
  const agents = join(p.dir, ".opencode/agents")
  const read = (n: string) => readFileSync(join(agents, n), "utf8")
  const writeModel = (n: string, model: string) => writeFileSync(join(agents, n), read(n).replace(/^model:.*$/m, `model: ${model}`))
  writeModel("builder.md", "xai/grok-4.5")
  writeModel("reviewer.md", "openai/gpt-6.2-sol")
  writeModel("planner.md", "anthropic/claude-opus-5-5")
  const e = { ...env(home), XDG_DATA_HOME: data, PATH: "/usr/bin:/bin" }
  const present = p.cli(["doctor"], e)
  assert.match(present.out, /warn\s+providers:.*planner anthropic absent/)
  assert.match(present.out, /builder xai present/)
  assert.match(present.out, /presence only, validity and quota are not checked/)
  assert.equal(present.out.includes(xai), false)
  assert.equal(present.out.includes(openai), false)
  const fromEnv = p.cli(["doctor"], { ...e, ANTHROPIC_API_KEY: envKey })
  assert.match(fromEnv.out, /planner anthropic present/)
  assert.equal(fromEnv.out.includes(envKey), false)
})

test("approve without a terminal refuses without --yes and queues with --yes", () => {
  const p = project()
  const refused = p.cli(["approve", p.spec, "--wait", "0"])
  assert.equal(refused.code, 1)
  assert.match(refused.out, new RegExp(`approve needs --yes when there is no terminal\\. Run: openboard approve ${p.spec} --yes`))
  assert.equal(existsSync(join(p.dir, ".board/inbox")) ? readdirSync(join(p.dir, ".board/inbox")).filter((f) => f.endsWith(".json")).length : 0, 0)
  const queued = p.cli(["approve", p.spec, "--yes", "--wait", "0"])
  assert.match(queued.out, /Retries are bounded/)
  assert.match(queued.out, /summary: draft/)
  assert.match(queued.out, /not applied yet/)
  assert.doesNotMatch(queued.out, /approved /)
  const files = readdirSync(join(p.dir, ".board/inbox")).filter((f) => f.endsWith(".json"))
  assert.equal(files.length, 1)
  assert.equal(JSON.parse(readFileSync(join(p.dir, ".board/inbox", files[0]!), "utf8")).action, "approve")
})

test("approve, reject and requeue print the new state", async () => {
  const p = project()
  const boardDir = join(p.dir, ".board")
  mkdirSync(join(boardDir, "state"), { recursive: true })
  writeFileSync(join(boardDir, "state/reader.json"), "{\"seconds\":5}\n")
  const board = Board.open(p.log, loadConfig(boardDir))
  const run = (args: string[]) => {
    const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), ...args], { cwd: p.dir })
    let out = ""
    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", (chunk) => { out += chunk })
    child.stderr?.on("data", (chunk) => { out += chunk })
    return { child, text: () => out }
  }
  const finish = async (args: string[]) => {
    const started = run(args)
    await waitForInbox(join(boardDir, "inbox"), { child: started.child })
    await drainInbox(board, boardDir)
    const code = await new Promise<number>((resolve) => started.child.once("exit", (code) => resolve(code ?? 1)))
    return { code, out: started.text() }
  }
  const approved = await finish(["approve", p.spec, "--yes", "--wait", "3"])
  assert.equal(approved.code, 0, approved.out)
  assert.match(approved.out, /approved S-1 · now planner\.split_tasks \(queued\)/)
  const other = board.file({ kind: "spec_row", title: "Second gate" }, "planner")
  board.claim("planner", { session: "s-plan-2", model: "anthropic/claude-opus-5-5", agent: "planner" }, other.id)
  board.submit("s-plan-2", other.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-2", model: "openai/gpt-6.2-sol", agent: "reviewer" }, other.id)
  board.verify("s-rev-2", other.id, { verdict: "accept" })
  const rejected = await finish(["reject", other.id, "--note", "hold it", "--wait", "3"])
  assert.equal(rejected.code, 0, rejected.out)
  assert.match(rejected.out, new RegExp(`rejected ${other.id} · back to held`))
  const filed = await finish(["file", "--kind", "spec_row", "--title", "Plain output", "--wait", "3"])
  assert.equal(filed.code, 0, filed.out)
  assert.match(filed.out, /filed S-\d+ · spec_row “Plain output” · next planner\.draft_spec \(queued\)/)
  assert.doesNotMatch(filed.out, /\{"id"/)
  const requeued = await finish(["requeue", other.id, "--wait", "3"])
  assert.equal(requeued.code, 0, requeued.out)
  assert.match(requeued.out, new RegExp(`requeued ${other.id}`))
  board.close()
})

test("doctor reports plugin version drift with doctor --fix remedy", { skip: !withSandbox && "sandbox not usable" }, () => {
  const p = project()
  const e = { ...env(tmp()), PATH: "/usr/bin:/bin" }
  const installPath = join(p.dir, ".board/install.json")
  const install = JSON.parse(readFileSync(installPath, "utf8"))
  install.version = "0.0.1"
  writeFileSync(installPath, JSON.stringify(install, null, 2) + "\n")
  const r = p.cli(["doctor"], e)
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /FAIL\s+install:.*(?:drift|plugin|version)/i)
  assert.match(r.out, /openboard doctor --fix/)
})

test("openboard web prints a plugin drift warning and keeps serving", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const installPath = join(p.dir, ".board/install.json")
  const install = JSON.parse(readFileSync(installPath, "utf8"))
  install.version = "0.0.1"
  writeFileSync(installPath, JSON.stringify(install, null, 2) + "\n")
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--port", "0"], { cwd: p.dir, stdio: ["ignore", "pipe", "pipe"] })
  let out = ""
  child.stdout?.setEncoding("utf8")
  child.stderr?.setEncoding("utf8")
  child.stdout?.on("data", (c) => { out += c })
  child.stderr?.on("data", (c) => { out += c })
  const started = Date.now()
  while (!/http:\/\/\S+/.test(out) && Date.now() - started < 15_000) await new Promise((r) => setTimeout(r, 50))
  assert.match(out, /warning: this project's OpenBoard plugin is 0\.0\.1, the CLI is .+\. Run openboard doctor --fix, then restart openboard up\./)
  child.kill("SIGTERM")
  await new Promise((r) => child.once("exit", r))
})

test("file queues typed fields and refs and refuses invalid input", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  for (const domain of ["projects", "product"]) assert.equal(p.cli(["domain", "install", domain]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(p.log, loadConfig(boardDir))
  try {
    const brief = board.file({ kind: "brief", title: "Source" }, "strategist")
    assert.equal(brief.id, "B-1")
    const file = (...flags: string[]) => p.cli(["file", "--kind", "epic", "--title", "Follow-up", "--wait", "0", ...flags])
    const queued = file("--field", "acceptance=true", "--field", "priority=2", "--ref", "B-1")
    assert.equal(queued.code, 0, queued.out)
    await drainInbox(board, boardDir)
    assert.deepEqual(board.get("E-1").fields, { acceptance: "true", priority: 2 })
    assert.deepEqual(board.get("E-1").refs, ["B-1"])
    for (const [flags, message] of [
      [["--field", "=bad"], /key=value/],
      [["--field", "priority=2", "--field", "priority=3"], /priority.*(repeat|already)|duplicate.*priority/i],
    ] as const) {
      const invalid = file(...flags)
      assert.equal(invalid.code, 1, invalid.out)
      assert.match(invalid.out, message)
    }
    const missing = file("--ref", "B-99")
    assert.equal(missing.code, 0, missing.out)
    await drainInbox(board, boardDir)
    assert.equal(board.events.at(-1)?.type, "inbox_refused")
    assert.equal(board.events.at(-1)?.data.error.code, "ref_missing")
  } finally { board.close() }
})
