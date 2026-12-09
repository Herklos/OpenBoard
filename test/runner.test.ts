import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, PASS, readyTask, tmpBoard, tmpProject } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { loadConfig, parseRunner, type RunnerConfig } from "../src/config.ts"
import { Runner } from "../src/runner.ts"
import { OWNER_TOOLS, TOOLS, runTool } from "../src/tools.ts"
import { Projections, projectionFiles, snapshotOf } from "../src/projections.ts"

type TB = ReturnType<typeof tmpBoard>
const limits: RunnerConfig = { enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, max_steps_per_session: 30, idle_stop_seconds: 120 }
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }
const types = (b: Board) => b.events.map((e) => e.type)
const events = (b: Board, type: string) => b.events.filter((e) => e.type === type).map((e) => e.data as any)

function rig(over: Partial<RunnerConfig> = {}, opts: { sandbox?: "on" | "off" | "unavailable"; env?: Record<string, string>; families?: Record<string, string> } = {}) {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  return build(t, () => now, (d) => { now = d }, over, opts)
}
function build(t: TB, clock: () => Date, setNow: (d: Date) => void, over: Partial<RunnerConfig>, opts: { sandbox?: "on" | "off" | "unavailable"; env?: Record<string, string>; families?: Record<string, string> }) {
  const cfg: RunnerConfig = { ...limits, ...over }
  const created: { agent: string; title: string }[] = []
  const prompts: { session: string; text: string }[] = []
  const interrupted: string[] = []
  const waits = new Map<string, () => void>()
  let n = 0
  const client = {
    async create(agent: string, title: string) { created.push({ agent, title }); return `ses-${++n}` },
    async prompt(session: string, text: string) { prompts.push({ session, text }) },
    wait: (session: string) => new Promise<void>((resolve) => waits.set(session, resolve)),
    async interrupt(session: string) { interrupted.push(session); waits.get(session)?.() },
  }
  const boardDir = join(t.dir, "b")
  const families = { builder: "openai", planner: "anthropic", reviewer: "anthropic", ...opts.families }
  const make = (board: Board) => new Runner({
    board, boardDir, now: clock, client, sandbox: opts.sandbox ?? "on", env: opts.env ?? { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async (agent) => families[agent as keyof typeof families], config: () => cfg,
  })
  return { t, cfg, created, prompts, interrupted, boardDir, end: (s: string) => waits.get(s)?.(), runner: make(t.board), make, setNow, clock }
}

test("the runner block of config.yaml is disabled by default and validated without breaking the board", () => {
  assert.deepEqual(parseRunner(undefined), { enabled: false, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, max_steps_per_session: 30, idle_stop_seconds: 120 })
  assert.equal(parseRunner({ enabled: true, max_concurrent: 3 }).max_concurrent, 3)
  for (const bad of [{ enabled: "yes" }, { max_concurrent: 0 }, { max_per_role: 1.5 }, { max_sessions_per_day: -1 }, { max_steps_per_session: "30" }, { idle_stop_seconds: 0 }, { max_concurent: 2 }, "on", []])
    assert.match(parseRunner(bad).error ?? "", /runner/, JSON.stringify(bad))
  const t = tmpBoard()
  writeFileSync(join(t.dir, "b/config.yaml"), readFileSync(join(t.dir, "b/config.yaml"), "utf8") + "runner:\n  enabled: true\n  max_concurrent: 0\n")
  const cfg = loadConfig(join(t.dir, "b"))
  assert.match(cfg.runner.error ?? "", /max_concurrent/)
  assert.ok(cfg.roles.builder)
})

test("nothing starts unless config enables it AND OPENBOARD_RUNNER=1", async () => {
  for (const [name, over, env] of [["disabled in config", { enabled: false }, { OPENBOARD_RUNNER: "1" }], ["no env", {}, {}], ["env 0", {}, { OPENBOARD_RUNNER: "0" }]] as const) {
    const r = rig(over, { env })
    readyTask(r.t)
    await r.runner.trigger()
    assert.equal(r.created.length, 0, name)
    assert.ok(!types(r.t.board).includes("runner_started"), name)
  }
  const r = rig()
  readyTask(r.t, "Sentinel-title-77")
  await r.runner.trigger()
  assert.deepEqual(r.created.map((c) => c.agent), ["builder"])
  assert.equal(r.prompts.length, 1)
  assert.match(r.prompts[0]!.text, /board_claim/)
  assert.match(r.prompts[0]!.text, /build/)
  assert.ok(!r.prompts[0]!.text.includes("Sentinel-title-77"), "no record text in the prompt")
  assert.deepEqual(events(r.t.board, "runner_started").map((d) => [d.role, d.session, d.agent]), [["builder", "ses-1", "builder"]])
})

test("an invalid runner config refuses to start and says why, the board stays usable", async () => {
  const r = rig({ error: "runner.max_concurrent must be a positive integer" })
  readyTask(r.t)
  await r.runner.trigger()
  assert.equal(r.created.length, 0)
  assert.match(events(r.t.board, "runner_refused")[0].reason, /max_concurrent/)
  assert.equal(events(r.t.board, "runner_refused").length, 1)
  await r.runner.trigger()
  assert.equal(events(r.t.board, "runner_refused").length, 1, "said once")
})

test("no sandbox, no session; the owner role never gets one", async () => {
  const r = rig({}, { sandbox: "unavailable" })
  readyTask(r.t)
  await r.runner.trigger()
  assert.equal(r.created.length, 0)
  assert.match(events(r.t.board, "runner_refused")[0].reason, /sandbox/)
  const o = rig()
  readyTask(o.t)
  o.t.board.config.roles.owner = { class: "manager", writes: [], skill: "plan" }
  const real = o.t.board.eligible.bind(o.t.board)
  o.t.board.eligible = (role: string) => role === "owner" ? real("builder") : real(role)
  assert.ok(o.t.board.eligible("owner").length > 0)
  const ownerOnly = new Runner({ ...(o.runner as any).deps, config: () => ({ ...limits, max_concurrent: 5, max_per_role: 5 }) })
  await ownerOnly.trigger()
  assert.ok(o.created.length > 0 && !o.created.some((c) => c.agent === "owner"))
})

test("limits: total concurrency, per role, per day, steps, idle and claim none twice", async () => {
  const r = rig({ max_concurrent: 1 })
  readyTask(r.t)
  r.t.board.file({ kind: "spec_row", title: "needs a planner" }, "planner")
  await r.runner.trigger()
  assert.equal(r.created.length, 1, "max_concurrent 1 across roles")
  await r.runner.trigger()
  assert.equal(r.created.length, 1)
  r.runner.toolCalled("ses-1", "board_submit", true)
  r.end("ses-1")
  await settle()
  assert.equal(r.created.length, 2, "a stop frees the slot and the work still waiting gets a new session")

  const p = rig({ max_concurrent: 5, max_per_role: 1 })
  readyTask(p.t); readyTask(p.t, "second")
  await p.runner.trigger()
  assert.equal(p.created.filter((c) => c.agent === "builder").length, 1, "max_per_role")
  const q = rig({ max_concurrent: 5, max_per_role: 2 })
  readyTask(q.t); readyTask(q.t, "second")
  await q.runner.trigger()
  assert.equal(q.created.filter((c) => c.agent === "builder").length, 2)

  const s = rig({ max_steps_per_session: 3 })
  readyTask(s.t)
  await s.runner.trigger()
  s.runner.toolCalled("ses-1", "board_claim", true)
  s.runner.toolCalled("ses-1", "bash", true)
  assert.deepEqual(s.interrupted, [])
  s.runner.toolCalled("ses-1", "bash", true)
  await settle()
  assert.deepEqual(s.interrupted, ["ses-1"])
  assert.equal(events(s.t.board, "runner_stopped")[0].reason, "max_steps")

  const i = rig({ idle_stop_seconds: 60 })
  readyTask(i.t)
  await i.runner.trigger()
  i.setNow(new Date("2026-12-09T10:00:30Z"))
  await i.runner.sweep()
  assert.deepEqual(i.interrupted, [])
  i.runner.toolCalled("ses-1", "board_claim", true)
  i.setNow(new Date("2026-12-09T10:01:20Z"))
  await i.runner.sweep()
  assert.deepEqual(i.interrupted, [])
  i.setNow(new Date("2026-12-09T10:02:31Z"))
  await i.runner.sweep()
  assert.deepEqual(i.interrupted, ["ses-1"])
  assert.equal(events(i.t.board, "runner_stopped")[0].reason, "idle")

  const c = rig()
  readyTask(c.t)
  await c.runner.trigger()
  c.runner.toolCalled("ses-1", "board_claim", true, true)
  assert.deepEqual(c.interrupted, [])
  c.runner.toolCalled("ses-1", "board_claim", true, true)
  await settle()
  assert.deepEqual(c.interrupted, ["ses-1"])
  assert.equal(events(c.t.board, "runner_stopped")[0].reason, "claim_none")
  const k = rig()
  readyTask(k.t)
  await k.runner.trigger()
  k.runner.toolCalled("ses-1", "board_claim", true, true)
  k.runner.toolCalled("ses-1", "board_claim", true, false)
  k.runner.toolCalled("ses-1", "board_claim", true, true)
  assert.deepEqual(k.interrupted, [], "only two in a row stop it")
})

test("sessions per day are counted in the journal and survive a restart; a new UTC day resets them", async () => {
  const r = rig({ max_sessions_per_day: 1, max_concurrent: 5 })
  readyTask(r.t)
  await r.runner.trigger()
  r.runner.toolCalled("ses-1", "board_submit", true)
  r.end("ses-1")
  await settle()
  assert.equal(r.created.length, 1)
  readyTask(r.t, "second")
  await r.runner.trigger()
  assert.equal(r.created.length, 1, "limit reached")
  r.t.board.close()
  const b2 = r.t.reopen()
  assert.equal(Object.values(b2.runner.days).reduce((a, b) => a + b, 0), 1)
  const again = r.make(b2)
  await again.trigger()
  assert.equal(r.created.length, 1, "still reached after a restart")
  r.setNow(new Date("2026-12-10T00:00:01Z"))
  await again.trigger()
  assert.equal(r.created.length, 2, "the next day starts again")
})

test("three consecutive failures suspend the role with a Needs you line; no automatic restart; an owner resumes it", async () => {
  const r = rig()
  const id = readyTask(r.t)
  for (let n = 1; n <= 3; n++) {
    await r.runner.trigger()
    assert.equal(r.created.length, n)
    r.end(`ses-${n}`)
    await settle()
  }
  assert.deepEqual(Object.keys(r.t.board.runner.suspended), ["builder"])
  assert.equal(events(r.t.board, "runner_suspended")[0].failures, 3)
  await r.runner.trigger()
  assert.equal(r.created.length, 3)
  const needs = JSON.parse(runTool(TOOLS.find((x) => x.name === "board_list")!, r.t.board, { session: "x", model: "", agent: "owner" }, { needs_you: true }).text)
  assert.ok(needs.some((x: any) => x.kind === "runner" && x.id === "runner:builder" && /suspended/.test(x.title)))
  const plain = JSON.parse(runTool(TOOLS.find((x) => x.name === "board_list")!, r.t.board, { session: "x", model: "", agent: "owner" }, {}).text)
  assert.ok(!plain.some((x: any) => x.kind === "runner"))
  const p = new Projections(r.t.dir, r.t.board)
  p.regenerate()
  const md = projectionFiles(r.t.board)["BOARD.md"]!
  const needsSection = md.slice(md.indexOf("## Needs you"), md.indexOf("## Leases"))
  assert.match(needsSection, /runner suspended/)
  assert.match(needsSection, /builder/)
  const resume = OWNER_TOOLS.find((x) => x.name === "board_runner_resume")!
  assert.equal(JSON.parse(runTool(resume, r.t.board, { session: "o", model: "", agent: "owner" }, { role: "builder" }).text).resumed, "builder")
  assert.equal(runTool(resume, r.t.board, { session: "o", model: "", agent: "owner" }, { role: "builder" }).ok, false, "not suspended any more")
  await r.runner.trigger()
  assert.equal(r.created.length, 4)
  assert.ok(id)
})

test("a session that advanced a record is a success and resets the failure count; a stop by the runner holds the lease no longer", async () => {
  const r = rig()
  readyTask(r.t)
  for (let n = 1; n <= 2; n++) { await r.runner.trigger(); r.end(`ses-${n}`); await settle() }
  assert.equal(r.t.board.runner.failures.builder, 2)
  await r.runner.trigger()
  r.t.board.claim("builder", { ...A, session: "ses-3" })
  r.runner.toolCalled("ses-3", "board_claim", true)
  r.t.board.submit("ses-3", "T-1", { evidence: PASS })
  r.runner.toolCalled("ses-3", "board_submit", true)
  r.end("ses-3")
  await settle()
  assert.equal(r.t.board.runner.failures.builder, 0)
  assert.deepEqual(events(r.t.board, "runner_stopped").map((d) => d.outcome), ["failed", "failed", "advanced"])
  assert.deepEqual(Object.keys(r.t.board.runner.suspended), [])

  const h = rig()
  readyTask(h.t)
  await h.runner.trigger()
  h.t.board.claim("builder", { ...A, session: "ses-1" })
  h.end("ses-1")
  await settle()
  assert.equal(h.t.board.get("T-1").run.phase, "queued", "the stopped session's lease is released")
})

test("hot disable: a config change or .board/runner.stop stops running sessions at the next trigger, without counting a failure", async () => {
  const r = rig()
  readyTask(r.t)
  await r.runner.trigger()
  r.cfg.enabled = false
  await r.runner.trigger()
  assert.deepEqual(r.interrupted, ["ses-1"])
  const stopped = events(r.t.board, "runner_stopped")[0]
  assert.equal(stopped.reason, "disabled")
  assert.equal(stopped.outcome, "neutral")
  assert.equal(r.t.board.runner.failures.builder ?? 0, 0)
  r.cfg.enabled = true
  await r.runner.trigger()
  assert.equal(r.created.length, 2)
  mkdirSync(r.boardDir, { recursive: true })
  writeFileSync(join(r.boardDir, "runner.stop"), "")
  await r.runner.trigger()
  assert.deepEqual(r.interrupted, ["ses-1", "ses-2"])
  assert.equal(events(r.t.board, "runner_stopped")[1].reason, "stop_file")
  await r.runner.trigger()
  assert.equal(r.created.length, 2, "the file blocks new sessions")
})

test("an independent role waits until a submission of another family exists", async () => {
  const same = rig({}, { families: { reviewer: "openai" } })
  const id = readyTask(same.t)
  await same.runner.trigger()
  same.runner.toolCalled("ses-1", "board_claim", true)
  same.t.board.claim("builder", { ...A, session: "ses-1" })
  same.t.board.submit("ses-1", id, { evidence: PASS })
  same.runner.toolCalled("ses-1", "board_submit", true)
  same.end("ses-1")
  await settle()
  assert.equal(same.created.length, 1, "no reviewer of the builder's own family")
  for (let k = 0; k < 3; k++) await same.runner.trigger()
  assert.equal(same.created.length, 1)
  assert.ok(!events(same.t.board, "runner_started").some((d) => d.role === "reviewer"))

  const other = rig({}, { families: { reviewer: "anthropic" } })
  const id2 = readyTask(other.t)
  other.t.board.claim("builder", A)
  other.t.board.submit(A.session, id2, { evidence: PASS })
  await other.runner.trigger()
  assert.deepEqual(other.created.map((c) => c.agent), ["reviewer"])

  const unknown = rig({}, { families: { reviewer: undefined as any } })
  const id3 = readyTask(unknown.t)
  unknown.t.board.claim("builder", A)
  unknown.t.board.submit(A.session, id3, { evidence: PASS })
  await unknown.runner.trigger()
  assert.equal(unknown.created.length, 0, "an unknown family of the agent is not guessed")
})

test("runner state lives in the snapshot (format 2); runner events keep snapshot + tail equal to a full replay", () => {
  const t = tmpBoard(() => new Date("2026-12-09T10:00:00Z"))
  new Projections(t.dir, t.board).attach()
  readyTask(t)
  t.board.note("runner_started", { role: "builder", session: "ses-1", agent: "builder" })
  t.board.note("runner_stopped", { role: "builder", session: "ses-1", reason: "ended", outcome: "failed" })
  t.board.note("runner_suspended", { role: "builder", failures: 3, reason: "3 consecutive failures" })
  const snapPath = join(t.dir, "state/snapshot.json")
  const snap = JSON.parse(readFileSync(snapPath, "utf8"))
  assert.equal(snap.format, 2)
  assert.deepEqual(Object.keys(snap.state.runner.suspended), ["builder"])
  assert.equal(Object.values(snap.state.runner.days)[0], 1)
  t.board.close()
  const b2 = t.reopen()
  b2.note("runner_started", { role: "reviewer", session: "ses-2", agent: "reviewer" })
  b2.note("runner_resumed", { role: "builder" })
  b2.close()
  const fast = Board.openReadOnly(t.logPath, t.board.config, undefined, true)
  const full = Board.openReadOnly(t.logPath, t.board.config, undefined, false)
  assert.ok(fast.fromSnapshot > 0 && fast.fromSnapshot < fast.events.length)
  assert.deepEqual(fast.runner, full.runner)
  assert.deepEqual(full.runner.suspended, {})
  assert.equal(Object.values(full.runner.days)[0], 2)
  assert.deepEqual(projectionFiles(fast), projectionFiles(full))
  assert.equal(snapshotOf(fast), snapshotOf(full))
  writeFileSync(snapPath, JSON.stringify({ ...snap, format: 1 }))
  assert.equal(Board.openReadOnly(t.logPath, t.board.config).fromSnapshot, 0, "a format 1 snapshot is ignored")
})

test("verify stays at zero differences after runner events, and doctor reports the runner", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  new Projections(join(p.dir, ".board"), board).attach()
  board.note("runner_started", { role: "builder", session: "s1", agent: "builder" })
  board.note("runner_stopped", { role: "builder", session: "s1", reason: "ended", outcome: "failed" })
  board.note("runner_suspended", { role: "builder", failures: 3, reason: "3 consecutive failures" })
  board.close()
  const v = p.cli(["verify"])
  assert.equal(v.code, 0, v.out)
  assert.match(v.out, /projections ok/)
  assert.match(readFileSync(join(p.dir, ".board/BOARD.md"), "utf8"), /runner suspended/)
  assert.match(p.cli(["doctor"]).out, /runner: .*disabled/)
  assert.match(p.cli(["list", "--needs-you"]).out, /runner:builder/)
})

test("a start that throws (create or prompt) is a failed stop, and runner_started precedes the prompt", async () => {
  for (const failAt of ["create", "prompt"] as const) {
    const r = rig()
    readyTask(r.t)
    const client = {
      create: async (agent: string, title: string) => { if (failAt === "create") throw new Error("boom"); r.created.push({ agent, title }); return "ses-x" },
      prompt: async () => { assert.equal(events(r.t.board, "runner_started").length, 1, "audit line before the prompt"); throw new Error("boom") },
      wait: () => new Promise<void>(() => {}),
      interrupt: async () => {},
    }
    const runner = new Runner({ ...(r.runner as any).deps, client })
    await runner.trigger()
    const stopped = events(r.t.board, "runner_stopped")
    assert.equal(stopped[0].outcome, "failed", failAt)
    assert.equal(stopped[0].reason, "start_failed")
    assert.equal(r.t.board.runner.failures.builder, 1)
  }
})

test("a slow create with overlapping triggers still respects max_concurrent and the daily limit", async () => {
  const r = rig({ max_concurrent: 1, max_sessions_per_day: 1 })
  readyTask(r.t)
  readyTask(r.t)
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const client = {
    create: async (agent: string, title: string) => { await gate; r.created.push({ agent, title }); return `slow-${r.created.length}` },
    prompt: async () => {},
    wait: () => new Promise<void>(() => {}),
    interrupt: async () => {},
  }
  const runner = new Runner({ ...(r.runner as any).deps, client })
  const storm = [runner.trigger(), runner.trigger(), runner.sweep(), runner.trigger()]
  release()
  await Promise.all(storm)
  await runner.trigger()
  assert.equal(r.created.length, 1)
  assert.equal(events(r.t.board, "runner_started").length, 1)
})

test("the unsafe sandbox override is refused for unattended sessions", async () => {
  const r = rig({}, { sandbox: "off" })
  readyTask(r.t)
  await r.runner.trigger()
  assert.equal(r.created.length, 0)
  assert.match(events(r.t.board, "runner_refused")[0].reason, /not enforced/)
})

test("a session that finds nothing to claim from the start is neutral and never suspends a role", async () => {
  const r = rig()
  readyTask(r.t)
  for (let n = 1; n <= 4; n++) {
    await r.runner.trigger()
    r.runner.toolCalled(`ses-${n}`, "board_claim", true, true)
    r.runner.toolCalled(`ses-${n}`, "board_claim", true, true)
    await settle()
  }
  const stopped = events(r.t.board, "runner_stopped")
  assert.ok(stopped.length >= 3 && stopped.every((e: any) => e.outcome === "neutral"), JSON.stringify(stopped))
  assert.deepEqual(Object.keys(r.t.board.runner.suspended), [])
})

test("a session that claimed a record and then stopped without progress still counts as a failure", async () => {
  const r = rig()
  readyTask(r.t)
  await r.runner.trigger()
  r.runner.toolCalled("ses-1", "board_claim", true, false)
  r.runner.toolCalled("ses-1", "board_claim", true, true)
  r.runner.toolCalled("ses-1", "board_claim", true, true)
  await settle()
  assert.equal(events(r.t.board, "runner_stopped")[0].outcome, "failed")
})
