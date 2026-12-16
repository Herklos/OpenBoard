import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, tmp, tmpProject } from "./helpers.ts"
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
  assert.match(r.out, /S-2.*lease expired 2020-01-01T00:40:00.000Z/)
  assert.doesNotMatch(r.out, /S-2\s+\S+\s+\S+\s+leased\s/)
  const show = p.cli(["show", "S-2"])
  assert.match(show.out, /lease expired 2020-01-01T00:40:00.000Z/)
  assert.doesNotMatch(show.out, /lease: .* until /)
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
  assert.match(h.out, /openboard domain install <name> \[--force\]\s+install a domain; safe to rerun/)
  assert.match(h.out, /--force can replace only unmodified OpenBoard originals with a newer template, or files OpenBoard did not install\./)
  assert.match(h.out, /Modified OpenBoard-tracked files are reported as left alone, even with --force\./)
})

test("--help and -h after a subcommand print only that command's usage and exit 0", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const file = p.cli(["file", "--help"])
  assert.equal(file.code, 0, file.out)
  assert.match(file.out, /openboard file --kind/)
  assert.doesNotMatch(file.out, /Unknown flag/)
  assert.doesNotMatch(file.out, /openboard init/)
  assert.doesNotMatch(file.out, /openboard approve/)
  const short = p.cli(["web", "-h"])
  assert.equal(short.code, 0, short.out)
  assert.match(short.out, /openboard web/)
  assert.match(short.out, /--open opens the printed URL/)
  assert.doesNotMatch(short.out, /openboard up /)
  const install = p.cli(["domain", "install", "--help"])
  assert.equal(install.code, 0, install.out)
  assert.match(install.out, /openboard domain install <name>/)
  assert.match(install.out, /Unchanged files are left alone/)
  assert.doesNotMatch(install.out, /openboard domain list/)
  assert.doesNotMatch(install.out, /Unknown flag/)
})

test("--version, -v and version print the package version and exit 0 outside a project", () => {
  const dir = tmp()
  const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string
  const expected = `openboard ${version}`
  const p = tmpProject()
  for (const spelling of ["--version", "-v", "version"]) {
    const r = p.cli([spelling], {}, dir)
    assert.equal(r.code, 0, spelling)
    assert.equal(r.out.trim(), expected, spelling)
    assert.equal(existsSync(join(dir, ".board")), false)
  }
  const help = p.cli(["--help"], {}, dir)
  assert.equal(help.code, 0)
  assert.match(help.out, /openboard --version \| -v \| version/)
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

test("doctor: a verified opencode is ok, any other version is a warning", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const p = project()
  const bin = tmp()
  const write = (text: string) => {
    writeFileSync(join(bin, "opencode"), `#!/bin/sh\necho '${text}'\n`)
    chmodSync(join(bin, "opencode"), 0o755)
  }
  const e = { ...env(tmp()), PATH: `${bin}:/usr/bin:/bin` }
  write("2.5.1")
  const ok = p.cli(["doctor"], e)
  assert.match(ok.out, /ok\s+opencode: 2\.5\.1/)
  assert.doesNotMatch(ok.out, /FAIL\s+opencode/)
  write("opencode v9.9.9")
  const warn = p.cli(["doctor"], e)
  assert.match(warn.out, /warn\s+opencode: version v9\.9\.9 not verified/)
  assert.doesNotMatch(warn.out, /FAIL\s+opencode/)
})

test("doctor: a missing or altered install is reported, a broken journal fails", { skip: !withSandbox && "sandbox not usable" }, () => {
  const p = project()
  const e = { ...env(tmp()), PATH: "/usr/bin:/bin" }
  rmSync(join(p.dir, ".opencode/agents/owner.md"))
  const r = p.cli(["doctor"], e)
  assert.equal(r.code, 1)
  assert.match(r.out, /FAIL.*owner\.md/)
  assert.match(r.out, /ok\s+protected: .* created at first start/)
  assert.equal(p.cli(["init", p.dir]).code, 0)
  writeFileSync(join(p.dir, ".opencode/agents/builder.md"), "mine\n")
  writeFileSync(join(p.dir, ".board/config.yaml"), readFileSync(join(p.dir, ".board/config.yaml"), "utf8") + "\n")
  const quiet = p.cli(["doctor"], e)
  assert.equal(quiet.code, 0, quiet.out)
  assert.doesNotMatch(quiet.out, /warn\s+install:.*agents\/builder\.md/)
  assert.doesNotMatch(quiet.out, /warn\s+install:.*config\.yaml/)
  writeFileSync(join(p.dir, ".opencode/skills/build/SKILL.md"), "mine\n")
  const w = p.cli(["doctor"], e)
  assert.equal(w.code, 0, w.out)
  assert.match(w.out, /warn.*SKILL\.md is modified/)
  writeFileSync(join(p.dir, ".opencode/plugins/openboard.js"), "// tampered\n")
  assert.match(p.cli(["doctor"], e).out, /FAIL.*openboard\.js/)
  const lines = readFileSync(p.log, "utf8").split("\n")
  lines[0] = lines[0]!.replace("Retries are bounded", "x")
  writeFileSync(p.log, lines.join("\n"))
  const broken = p.cli(["doctor"], e)
  assert.equal(broken.code, 1)
  assert.match(broken.out, /FAIL {2}journal: hash chain broken at line 1\. See docs\/OPERATING\.md \(journal corrompu\)\./)
})

test("show last verify is the rejection that exhausted the review loop", () => {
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
  assert.equal(shown.code, 0, shown.out)
  assert.match(shown.out, /last verify: reject by reviewer — loop_exhausted: miss 3/)
  assert.match(shown.out, /evidence:.*round-3/)
  assert.doesNotMatch(shown.out, /last verify:.*miss 2/)
  assert.doesNotMatch(shown.out, /evidence:.*round-2/)
})

test("show evidence is the submission the last verifier judged", () => {
  const p = project()
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  b.decide(p.spec, "approve")
  b.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, p.spec)
  b.file({ kind: "task", title: "Bound retries", cites: [p.spec] }, "planner")
  b.submit("s-split", p.spec, { evidence: "unreviewed split", summary: "split now" })
  b.close()
  const shown = p.cli(["show", p.spec])
  assert.equal(shown.code, 0, shown.out)
  assert.match(shown.out, /last verify: accept by reviewer\n {2}evidence: draft/)
  assert.doesNotMatch(shown.out, /evidence: unreviewed split/)
})

test("list rejects an unknown status and an unknown flag; show names the step, the last verdict and history", () => {
  const p = project()
  const bad = p.cli(["list", "--status", "nope"])
  assert.equal(bad.code, 1)
  assert.match(bad.out, /Unknown status/)
  assert.match(bad.out, /openboard list/)
  const flag = p.cli(["list", "--nope"])
  assert.equal(flag.code, 1)
  assert.match(flag.out, /Unknown flag/)
  const row = p.cli(["list"])
  assert.match(row.out, /S-1\s+spec_row\s+open\s+awaiting_approval\s+human\.approve/)
  const show = p.cli(["show", "S-1"])
  assert.match(show.out, /step: 3\/4/)
  assert.match(show.out, /last verify: accept by reviewer/)
  assert.match(show.out, / {2}evidence: draft/)
  assert.match(show.out, /history:/)
  assert.match(show.out, /filed planner/)
  assert.doesNotMatch(show.out, /undefined/)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  b.decide(p.spec, "approve")
  const task = b.file({ kind: "task", title: "Bound retries", cites: [p.spec] }, "builder")
  b.claim("builder", A)
  b.submit(A.session, task.id, { evidence: PASS })
  b.claim("reviewer", { session: "s-rev-done", model: "anthropic/claude-opus-5-5", agent: "reviewer" })
  b.verify("s-rev-done", task.id, { verdict: "accept" })
  b.close()
  const done = p.cli(["show", task.id])
  assert.equal(done.code, 0, done.out)
  assert.match(done.out, /step: done/)
  const missing = p.cli(["show", "X-9"])
  assert.match(missing.out, /openboard list/)
  assert.doesNotMatch(missing.out, /board_list/)
})

test("openboard status names a family that cannot be read and a family that matches the work, and does not write", () => {
  const unread = project()
  const b = Board.open(unread.log, loadConfig(join(unread.dir, ".board")))
  b.decide(unread.spec, "approve")
  const task = b.file({ kind: "task", title: "Bound retries", cites: [unread.spec] }, "builder")
  b.claim("builder", A)
  b.submit(A.session, task.id, { evidence: PASS })
  b.close()
  writeFileSync(join(unread.dir, ".opencode/agents/reviewer.md"), "---\ndescription: reviewer\nmode: primary\n---\n")
  const log = readFileSync(unread.log)
  const missing = unread.cli(["status"])
  assert.equal(missing.code, 0, missing.out)
  assert.match(missing.out, /blocked: the family of reviewer cannot be read/)
  assert.deepEqual(readFileSync(unread.log), log)

  const same = project()
  const board = Board.open(same.log, loadConfig(join(same.dir, ".board")))
  board.decide(same.spec, "approve")
  const work = board.file({ kind: "task", title: "Bound retries", cites: [same.spec] }, "builder")
  board.claim("builder", A)
  board.submit(A.session, work.id, { evidence: PASS })
  board.close()
  writeFileSync(join(same.dir, ".opencode/agents/reviewer.md"), "---\ndescription: reviewer\nmode: primary\nmodel: openai/gpt-6.2-sol\n---\n")
  const blocked = same.cli(["status"])
  assert.equal(blocked.code, 0, blocked.out)
  assert.match(blocked.out, /blocked: same family as the work \(openai\)/)
})

test("openboard tail --once prints a journal line and does not write", () => {
  const p = project()
  const before = readFileSync(p.log)
  const tail = p.cli(["tail", "--once"])
  assert.equal(tail.code, 0, tail.out)
  assert.match(tail.out, /filed S-1/)
  assert.deepEqual(readFileSync(p.log), before)
})

test("status and tail outside a project refuse like list", () => {
  const p = tmpProject()
  const l = p.cli(["list"])
  for (const cmd of [["status"], ["tail", "--once"]] as const) {
    const r = p.cli([...cmd])
    assert.equal(r.code, l.code)
    assert.equal(r.out, l.out)
  }
})

test("verify outside a project refuses like list", () => {
  const p = tmpProject()
  const v = p.cli(["verify"])
  const l = p.cli(["list"])
  assert.equal(v.code, l.code)
  assert.equal(v.out, l.out)
})

test("init counts domain files and says when it created the directory", () => {
  const p = tmpProject()
  const missing = join(p.dir, "fresh")
  const r = p.cli(["init", missing])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, new RegExp(`created ${missing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  const m = r.out.match(/(\d+) created \((\d+) files, (\d+) domain files\)/)
  assert.ok(m, r.out)
  assert.equal(Number(m![1]), Number(m![2]) + Number(m![3]))
  assert.ok(Number(m![3]) > 0)
})

test("FORCE_COLOR and NO_COLOR set together are removed from the CLI child", () => {
  const p = tmpProject()
  const r = p.cli(["--help"], { FORCE_COLOR: "1", NO_COLOR: "1" })
  assert.equal(r.code, 0, r.out)
  assert.doesNotMatch(r.out, /NO_COLOR.*FORCE_COLOR|FORCE_COLOR.*NO_COLOR/)
})

test("doctor families: different, same, unknown and missing model", () => {
  const p = project()
  const e = { ...env(tmp()), PATH: "/usr/bin:/bin" }
  const ok = p.cli(["doctor"], e)
  assert.match(ok.out, /ok\s+families:/)
  const agents = join(p.dir, ".opencode/agents")
  const read = (n: string) => readFileSync(join(agents, n), "utf8")
  const writeModel = (n: string, model: string) => writeFileSync(join(agents, n), read(n).replace(/^model:.*$/m, `model: ${model}`))
  writeModel("builder.md", "anthropic/claude-opus-5-5")
  writeModel("reviewer.md", "anthropic/claude-opus-5-5")
  assert.match(p.cli(["doctor"], e).out, /warn\s+families:.*both anthropic/)
  writeModel("builder.md", "acme/widget")
  assert.match(p.cli(["doctor"], e).out, /warn\s+families:.*unknown:/)
  writeFileSync(join(agents, "builder.md"), read("builder.md").replace(/^model:.*\n/m, ""))
  assert.match(p.cli(["doctor"], e).out, /warn\s+families:.*no model/)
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
  assert.match(present.out, /reviewer openai present/)
  assert.match(present.out, /presence only, validity and quota are not checked/)
  assert.equal(present.out.includes(xai), false)
  assert.equal(present.out.includes(openai), false)
  assert.doesNotMatch(present.out, /FAIL\s+providers/)
  const fromEnv = p.cli(["doctor"], { ...e, ANTHROPIC_API_KEY: envKey })
  assert.match(fromEnv.out, /planner anthropic present/)
  assert.equal(fromEnv.out.includes(envKey), false)
  assert.equal(fromEnv.out.includes(xai), false)
  assert.equal(fromEnv.out.includes(openai), false)
})

test("doctor checks opencode's stored provider IDs when auth.json is missing", () => {
  const p = project()
  const planner = join(p.dir, ".opencode/agents/planner.md")
  writeFileSync(planner, readFileSync(planner, "utf8").replace(/^model:.*$/m, "model: anthropic/claude-opus-5-5"))
  const home = tmp()
  const bin = tmp()
  const oc = join(bin, "opencode")
  const secret = "SENTINEL-SECRET-stored-do-not-print"
  writeFileSync(oc, `#!/bin/sh
case "$*" in
  --version) echo 2.5.1 ;;
  'auth list --format json')
    printf '%s\\n' '[{"id":"XAI","name":"xAI","connections":[{"type":"credential","label":"${secret}"}]},{"id":"OpenAI","name":"OpenAI","connections":[{"type":"credential","label":"API key"}]},{"id":"anthropic-other","name":"anthropic","connections":[{"type":"credential","label":"API key"}]}]'
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  const e = { ...env(home), XDG_DATA_HOME: join(home, "data"), PATH: bin, ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", XAI_API_KEY: "" }
  const listed = p.cli(["doctor"], e)
  assert.match(listed.out, /providers:.*builder xai present.*reviewer openai present/)
  assert.match(listed.out, /planner anthropic absent/)
  assert.equal(listed.out.includes(secret), false)

  writeFileSync(oc, `#!/bin/sh
if [ "$1" = "--version" ]; then echo 2.5.1; exit 0; fi
echo "${secret}" >&2
exit 1
`)
  for (const path of [bin, tmp()]) {
    const unavailable = p.cli(["doctor"], { ...e, PATH: path })
    assert.match(unavailable.out, /(?:ok|warn)\s+providers: unknown \(credentials are not in auth.json\)/)
    assert.equal(unavailable.out.includes(secret), false)
  }
})

test("doctor warns about a role whose model opencode does not offer", () => {
  const p = project()
  const planner = join(p.dir, ".opencode/agents/planner.md")
  writeFileSync(planner, readFileSync(planner, "utf8").replace(/^model:.*$/m, "model: xai/grok-0-missing"))
  const bin = tmp()
  writeFileSync(join(bin, "opencode"), `#!/bin/sh
case "$*" in
  --version) echo 2.5.1 ;;
  models) printf 'xai/grok-4.5\\nxai/grok-4.7\\nopenai/gpt-6.2-sol\\n' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  const out = p.cli(["doctor"], { ...env(tmp()), PATH: bin }).out
  assert.match(out, /warn\s+models: role planner: xai\/grok-0-missing is not offered by opencode; set another model: in \.opencode\/agents\/planner\.md, then run `opencode reload`/)
  assert.doesNotMatch(out, /role builder: .* is not offered/)

  const configured = tmp()
  writeFileSync(join(configured, "oc"), `#!/bin/sh
case "$*" in
  --version) echo 2.5.1 ;;
  models) printf 'xai/grok-0-missing\\n' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  const usingBin = p.cli(["doctor"], { ...env(tmp()), PATH: bin, OPENBOARD_OPENCODE_BIN: join(configured, "oc") }).out
  assert.doesNotMatch(usingBin, /role planner: .* is not offered/)

  const config = join(p.dir, ".board/config.yaml")
  writeFileSync(config, readFileSync(config, "utf8").replace(/require_configured_model:\s*\S+/, "require_configured_model: false"))
  const off = p.cli(["doctor"], { ...env(tmp()), PATH: bin }).out
  assert.doesNotMatch(off, /role planner: .* is not offered/)
})

test("bin/openboard runs the bundle", () => {
  const p = project()
  const r = spawnSync(join(ROOT, "bin/openboard"), ["list"], { cwd: p.dir, encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /S-1/)
})

test("approve prints a long summary in full", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const summary = `kept ${"word ".repeat(120)}end`
  const s = b.file({ kind: "spec_row", title: "Long" }, "planner")
  b.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  b.submit("s-plan", s.id, { summary })
  b.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  b.verify("s-crit", s.id, { verdict: "accept" })
  b.close()
  const queued = p.cli(["approve", s.id, "--yes", "--wait", "0"])
  assert.match(queued.out, /summary: kept /)
  assert.ok(queued.out.includes(summary.replace(/\s+/g, " ").trim()), queued.out)
  assert.doesNotMatch(queued.out, /…/)
})

test("approve without a terminal refuses without --yes and queues the approval with --yes", () => {
  const p = project()
  const refused = p.cli(["approve", p.spec, "--wait", "0"])
  assert.equal(refused.code, 1)
  assert.match(refused.out, new RegExp(`approve needs --yes when there is no terminal\\. Run: openboard approve ${p.spec} --yes`))
  assert.doesNotMatch(refused.out, /Retries are bounded/)
  assert.equal(existsSync(join(p.dir, ".board/inbox")) ? readdirSync(join(p.dir, ".board/inbox")).filter((f) => f.endsWith(".json")).length : 0, 0)
  const queued = p.cli(["approve", p.spec, "--yes", "--wait", "0"])
  assert.match(queued.out, /Retries are bounded/)
  assert.match(queued.out, /summary: draft/)
  assert.doesNotMatch(queued.out, /^evidence:/m)
  assert.match(queued.out, /not applied yet/)
  assert.doesNotMatch(queued.out, /approved /)
  assert.doesNotMatch(queued.out, /needs --yes/)
  const files = readdirSync(join(p.dir, ".board/inbox")).filter((f) => f.endsWith(".json"))
  assert.equal(files.length, 1)
  assert.equal(JSON.parse(readFileSync(join(p.dir, ".board/inbox", files[0]!), "utf8")).action, "approve")
  mkdirSync(join(p.dir, ".board/state"), { recursive: true })
  writeFileSync(join(p.dir, ".board/state/reader.json"), "{\"seconds\":5}\n")
  const waiting = p.cli(["approve", p.spec, "--yes", "--wait", "0"])
  assert.equal(waiting.code, 0, waiting.out)
  assert.match(waiting.out, /queued for the server \(not applied yet\); openboard inbox shows it/)
  assert.doesNotMatch(waiting.out, /approved /)
  const expired = p.cli(["approve", p.spec, "--yes", "--wait", "1"])
  assert.equal(expired.code, 0, expired.out)
  assert.match(expired.out, /queued for the server \(not applied yet\); openboard inbox shows it/)
  assert.doesNotMatch(expired.out, /timed out waiting/)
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
    for (let i = 0; i < 50 && !readdirSync(join(boardDir, "inbox")).some((name) => name.endsWith(".json")); i++)
      await new Promise((resolve) => setTimeout(resolve, 20))
    await drainInbox(board, boardDir)
    const code = await new Promise<number>((resolve) => started.child.once("exit", (code) => resolve(code ?? 1)))
    return { code, out: started.text() }
  }
  const approved = await finish(["approve", p.spec, "--yes", "--wait", "3"])
  assert.equal(approved.code, 0, approved.out)
  assert.match(approved.out, /approved S-1 · now planner\.split_tasks \(queued\)/)
  assert.doesNotMatch(approved.out, /\{"id"/)
  const other = board.file({ kind: "spec_row", title: "Second gate" }, "planner")
  board.claim("planner", { session: "s-plan-2", model: "anthropic/claude-opus-5-5", agent: "planner" }, other.id)
  board.submit("s-plan-2", other.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-2", model: "openai/gpt-6.2-sol", agent: "reviewer" }, other.id)
  board.verify("s-rev-2", other.id, { verdict: "accept" })
  const rejected = await finish(["reject", other.id, "--note", "hold it", "--wait", "3"])
  assert.equal(rejected.code, 0, rejected.out)
  assert.match(rejected.out, new RegExp(`rejected ${other.id} · back to held`))
  const longTitle = `Plain output ${"and more detail".repeat(6)}`
  const filed = await finish(["file", "--kind", "spec_row", "--title", longTitle, "--wait", "3"])
  assert.equal(filed.code, 0, filed.out)
  assert.match(filed.out, new RegExp(`filed S-\\d+ · spec_row “${longTitle}” · next planner\\.draft_spec \\(queued\\)`))
  assert.equal(board.records().find((record) => record.kind === "spec_row" && record.title === longTitle)?.title, longTitle)
  assert.doesNotMatch(filed.out, /\{"id"/)
  const moved = run(["file", "--kind", "spec_row", "--title", "Moved before read", "--wait", "3"])
  const movedInbox = join(boardDir, "inbox")
  const movedUntil = Date.now() + 2000
  let movedName = ""
  while (!movedName && Date.now() < movedUntil) movedName = readdirSync(movedInbox).find((entry) => entry.endsWith(".json")) ?? ""
  assert.ok(movedName, "file item was not deposited")
  await drainInbox(board, boardDir)
  const movedId = board.records().find((record) => record.title === "Moved before read")!.id
  board.claim("planner", { session: "s-move", model: "anthropic/claude-opus-5-5", agent: "planner" }, movedId)
  board.submit("s-move", movedId, { summary: "draft" })
  const movedCode = await new Promise<number>((resolve) => moved.child.once("exit", (code) => resolve(code ?? 1)))
  assert.equal(movedCode, 0, moved.text())
  assert.match(moved.text(), new RegExp(`filed ${movedId} · spec_row “Moved before read” · next planner\\.draft_spec \\(queued\\)`))
  assert.doesNotMatch(moved.text(), /reviewer/)
  const requeued = await finish(["requeue", other.id, "--wait", "3"])
  assert.equal(requeued.code, 0, requeued.out)
  assert.match(requeued.out, new RegExp(`requeued ${other.id}`))
  assert.doesNotMatch(requeued.out, /\{"id"/)
  const held = board.file({ kind: "spec_row", title: "Race" }, "planner")
  board.claim("planner", { session: "s-plan-3", model: "anthropic/claude-opus-5-5", agent: "planner" }, held.id)
  board.submit("s-plan-3", held.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-3", model: "openai/gpt-6.2-sol", agent: "reviewer" }, held.id)
  board.verify("s-rev-3", held.id, { verdict: "accept" })
  const raced = run(["reject", held.id, "--note", "hold it", "--wait", "3"])
  const inbox = join(boardDir, "inbox")
  const deadline = Date.now() + 2000
  let name = ""
  while (!name && Date.now() < deadline) name = readdirSync(inbox).find((entry) => entry.endsWith(".json")) ?? ""
  assert.ok(name, "reject item was not deposited")
  const item = JSON.parse(readFileSync(join(inbox, name), "utf8"))
  board.note("inbox_applied", { item: item.id, action: "reject", result: { id: held.id, phase: "held", step: "human.approve" } })
  board.decide(held.id, "reject", "hold it")
  board.requeue(held.id)
  assert.equal(board.get(held.id).run.phase, "queued")
  mkdirSync(join(inbox, "done"), { recursive: true })
  writeFileSync(join(inbox, "done", name), JSON.stringify({ ...item, result: { id: held.id, phase: "held", step: "human.approve" } }) + "\n")
  rmSync(join(inbox, name))
  const racedCode = await new Promise<number>((resolve) => raced.child.once("exit", (code) => resolve(code ?? 1)))
  assert.equal(racedCode, 0, raced.text())
  assert.match(raced.text(), new RegExp(`rejected ${held.id} · back to held \\(human.approve\\)`))
  assert.doesNotMatch(raced.text(), /back to queued/)
  const again = board.file({ kind: "spec_row", title: "Recovered" }, "planner")
  board.claim("planner", { session: "s-plan-4", model: "anthropic/claude-opus-5-5", agent: "planner" }, again.id)
  board.submit("s-plan-4", again.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-4", model: "openai/gpt-6.2-sol", agent: "reviewer" }, again.id)
  board.verify("s-rev-4", again.id, { verdict: "accept" })
  const recovered = run(["reject", again.id, "--note", "hold it", "--wait", "3"])
  const until = Date.now() + 2000
  let recoveredName = ""
  while (!recoveredName && Date.now() < until) recoveredName = readdirSync(inbox).find((entry) => entry.endsWith(".json")) ?? ""
  assert.ok(recoveredName)
  const recoveredItem = JSON.parse(readFileSync(join(inbox, recoveredName), "utf8"))
  board.note("inbox_applied", { item: recoveredItem.id, action: "reject", result: { id: again.id, phase: "held", step: "human.approve" } })
  board.decide(again.id, "reject", "hold it")
  board.requeue(again.id)
  writeFileSync(join(inbox, "done", recoveredName), JSON.stringify({ ...recoveredItem, result: { already: true } }) + "\n")
  rmSync(join(inbox, recoveredName))
  const recoveredCode = await new Promise<number>((resolve) => recovered.child.once("exit", (code) => resolve(code ?? 1)))
  assert.equal(recoveredCode, 0, recovered.text())
  assert.match(recovered.text(), new RegExp(`rejected ${again.id} · back to held \\(human.approve\\)`))
  assert.doesNotMatch(recovered.text(), /already/)
  const crashed = board.file({ kind: "spec_row", title: "Crashed" }, "planner")
  board.claim("planner", { session: "s-plan-5", model: "anthropic/claude-opus-5-5", agent: "planner" }, crashed.id)
  board.submit("s-plan-5", crashed.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-5", model: "openai/gpt-6.2-sol", agent: "reviewer" }, crashed.id)
  board.verify("s-rev-5", crashed.id, { verdict: "accept" })
  const stopped = run(["reject", crashed.id, "--note", "hold it", "--wait", "3"])
  const crashUntil = Date.now() + 2000
  let crashName = ""
  while (!crashName && Date.now() < crashUntil) crashName = readdirSync(inbox).find((entry) => entry.endsWith(".json")) ?? ""
  assert.ok(crashName)
  const crashItem = JSON.parse(readFileSync(join(inbox, crashName), "utf8"))
  board.runStamped({ via: "cli", item: crashItem.id, by: { role: "owner" } }, () => {
    board.decide(crashed.id, "reject", "hold it")
  })
  board.requeue(crashed.id)
  assert.equal(board.get(crashed.id).run.phase, "queued")
  writeFileSync(join(inbox, "done", crashName), JSON.stringify({ ...crashItem, result: { already: true } }) + "\n")
  rmSync(join(inbox, crashName))
  const stoppedCode = await new Promise<number>((resolve) => stopped.child.once("exit", (code) => resolve(code ?? 1)))
  assert.equal(stoppedCode, 0, stopped.text())
  assert.match(stopped.text(), new RegExp(`rejected ${crashed.id} · back to held \\(human.approve\\)`))
  assert.doesNotMatch(stopped.text(), /\{"already":true\}/)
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

test("cancel without a note prints an example", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const cancel = p.cli(["cancel", "T-14"])
  assert.notEqual(cancel.code, 0)
  assert.match(cancel.out, /cancel needs --note "why"\. Example: openboard cancel T-14 --note "duplicate of T-8"/)
})
