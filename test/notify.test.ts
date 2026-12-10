import { test } from "node:test"
import assert from "node:assert/strict"
import { createSessionNotice, sessionTitle } from "../src/notify.ts"
import { runnerAvailability, type RunnerGate } from "../src/runner.ts"
import type { RunnerConfig } from "../src/config.ts"
import type { StatusData } from "../src/status.ts"

const base = (over: Partial<StatusData> = {}): StatusData => ({
  server: { mode: "writer", pid: 1 },
  runner: { state: "on", why: "enabled by config" },
  roles: [],
  errors: [],
  attention: [],
  ...over,
})

test("session title is one short line from status", () => {
  assert.equal(sessionTitle(base(), { records: 12, needsYou: 2 }), "OpenBoard: 12 records, 2 need you, runner on")
  assert.equal(sessionTitle(base({ runner: { state: "off", why: "disabled in config" } }), { records: 0, needsYou: 0 }), "OpenBoard: runner off: disabled in config")
  assert.equal(
    sessionTitle(base({ server: { mode: "reader", holder: { pid: 4321, since: "t" } } }), { records: 0, needsYou: 0 }),
    "OpenBoard (read-only): journal held by pid 4321",
  )
  const stopped = sessionTitle(base({
    roles: [{ role: "planner", line: "suspended until 2026-12-10 12:00 UTC (level 1): quota" }],
    errors: [{ ts: "t", role: "planner", kind: "quota", message: "quota exceeded (429)\u0000", untrusted: true }],
  }), { records: 1, needsYou: 0 })
  assert.equal(stopped, "OpenBoard: planner stopped: quota exceeded (429)")
  assert.equal(stopped.length <= 120, true)
  assert.equal(/[\u0000-\u001F\u007F]/.test(stopped), false)
})

const gateOf = (over: Partial<RunnerConfig>, env: Record<string, string | undefined>, sandbox: "on" | "off" | "unavailable", stopFile: boolean): RunnerGate =>
  runnerAvailability({ enabled: true, ...over } as RunnerConfig, env, sandbox, stopFile)

const fromGate = (gate: RunnerGate): StatusData => base({
  runner: gate.refused ? { state: "refused", why: gate.why } : { state: gate.runner, why: gate.why },
})

test("runner on keeps the record counts", () => {
  const gate = gateOf({}, {}, "on", false)
  assert.equal(gate.runner, "on")
  assert.equal(sessionTitle(fromGate(gate), { records: 12, needsYou: 2 }), "OpenBoard: 12 records, 2 need you, runner on")
})

test("runner off keeps each why status() exposes", () => {
  const cases: Array<[Partial<RunnerConfig>, Record<string, string | undefined>, "on" | "off" | "unavailable", boolean, string]> = [
    [{ enabled: false }, {}, "on", false, "OpenBoard: runner off: disabled in config"],
    [{}, {}, "on", true, "OpenBoard: runner off: stop file"],
    [{}, { OPENBOARD_RUNNER: "0" }, "on", false, "OpenBoard: runner off: disabled by OPENBOARD_RUNNER=0"],
  ]
  for (const [over, env, sandbox, stopFile, title] of cases) {
    const gate = gateOf(over, env, sandbox, stopFile)
    assert.equal(gate.runner, "off")
    assert.equal(gate.refused, undefined)
    assert.equal(sessionTitle(fromGate(gate), { records: 0, needsYou: 0 }), title)
  }
})

test("runner refused names the sanitized cause from status()", () => {
  const sandboxOff = gateOf({}, {}, "off", false)
  const sandboxMissing = gateOf({}, {}, "unavailable", false)
  const broken = gateOf({ error: "bad yaml\u0000" }, {}, "on", false)
  for (const gate of [sandboxOff, sandboxMissing, broken]) {
    assert.equal(gate.runner, "off")
    assert.ok(gate.refused)
  }
  assert.equal(sessionTitle(fromGate(sandboxOff), { records: 0, needsYou: 0 }), "OpenBoard: runner refused: sandbox unavailable")
  assert.equal(sessionTitle(fromGate(sandboxMissing), { records: 0, needsYou: 0 }), "OpenBoard: runner refused: sandbox unavailable")
  assert.equal(sessionTitle(fromGate(broken), { records: 0, needsYou: 0 }), "OpenBoard: runner refused: config error: bad yaml")
})

test("a suspended role is named while the runner is on", () => {
  const gate = gateOf({}, {}, "on", false)
  assert.equal(gate.runner, "on")
  const title = sessionTitle(base({
    runner: { state: "on", why: gate.why },
    roles: [{ role: "planner", line: "suspended until 2026-12-10 12:00 UTC (level 1): quota" }],
    errors: [{ ts: "t", role: "planner", kind: "quota", message: "quota exceeded (429)", untrusted: true }],
  }), { records: 1, needsYou: 0 })
  assert.equal(title, "OpenBoard: planner stopped: quota exceeded (429)")
})

test("one OpenBoard session is reused, and a session error does not throw", async () => {
  const updates: string[] = []
  let created = 0
  const notice = createSessionNotice({
    now: () => 0,
    log: () => {},
    status: () => base(),
    counts: () => ({ records: 1, needsYou: 0 }),
    list: async () => [{ id: "ses_a", title: "OpenBoard: old" }, { id: "ses_b", title: "OpenBoard approvals" }],
    create: async () => { created++; return "new" },
    update: async (_id, title) => { updates.push(title) },
  })
  await notice.sync("start")
  await notice.sync("start")
  assert.equal(created, 0)
  assert.deepEqual(updates, ["OpenBoard: 1 records, 0 need you, runner on"])

  const logs: string[] = []
  const broken = createSessionNotice({
    now: () => 0,
    log: (message) => logs.push(message),
    status: () => base(),
    counts: () => ({ records: 0, needsYou: 0 }),
    list: async () => { throw new Error("session list down") },
    create: async () => "x",
    update: async () => {},
  })
  await broken.sync("start")
  assert.deepEqual(logs, ["session list down"])
})

test("a role cause is written at most once per 10 minutes", async () => {
  let now = 1_000
  const updates: string[] = []
  const quota = (message: string): StatusData => base({
    roles: [{ role: "planner", line: "suspended until later (level 1): quota" }],
    errors: [{ ts: "t", role: "planner", kind: "quota", message, untrusted: true }],
  })
  let message = "quota exceeded (429)"
  let mode: "ready" | "cause" | "resume" = "ready"
  let held: { id: string; title: string } | undefined
  const notice = createSessionNotice({
    now: () => now,
    log: () => {},
    status: () => mode === "cause" ? quota(message) : base(),
    counts: () => ({ records: 3, needsYou: 1 }),
    list: async () => held ? [{ ...held }] : [],
    create: async (title) => { held = { id: "ses", title }; return "ses" },
    update: async (id, title) => { held = { id, title }; updates.push(title) },
  })
  await notice.sync("start")
  mode = "cause"
  await notice.sync("cause", "planner")
  message = "quota exceeded again"
  await notice.sync("cause", "planner")
  assert.equal(updates.length, 1)
  now += 10 * 60 * 1000
  await notice.sync("cause", "planner")
  assert.equal(updates.length, 2)
  assert.match(updates[1]!, /quota exceeded again/)
  mode = "resume"
  await notice.sync("resume")
  assert.equal(updates.length, 3)
})

test("a reader keeps its own session and does not retitle the writer's", async () => {
  const sessions: { id: string; title: string }[] = []
  let n = 0
  const notice = (status: () => StatusData) => createSessionNotice({
    now: () => 0,
    log: () => {},
    status,
    counts: () => ({ records: 1, needsYou: 0 }),
    list: async () => sessions.map((row) => ({ ...row })),
    create: async (title) => {
      const id = "s" + (++n)
      sessions.push({ id, title })
      return id
    },
    update: async (id, title) => {
      const row = sessions.find((item) => item.id === id)
      if (row) row.title = title
    },
  })
  const writer = notice(() => base())
  const reader = notice(() => base({ server: { mode: "reader", holder: { pid: 9, since: "t" } } }))
  await reader.sync("start")
  assert.equal(sessions.length, 1)
  assert.match(sessions[0]!.title, /^OpenBoard \(read-only\):/)
  await writer.sync("start")
  assert.equal(sessions.length, 1)
  assert.match(sessions[0]!.title, /^OpenBoard: \d/)
  const writerTitle = sessions[0]!.title
  await reader.sync("start")
  assert.equal(sessions.length, 2)
  assert.equal(sessions[0]!.title, writerTitle)
  assert.match(sessions[1]!.title, /^OpenBoard \(read-only\):/)
  await writer.sync("start")
  assert.equal(sessions.length, 2)
  assert.equal(sessions.filter((row) => row.title.startsWith("OpenBoard:") && !row.title.startsWith("OpenBoard (read-only):")).length, 1)
  assert.equal(sessions[0]!.title, writerTitle)
})
