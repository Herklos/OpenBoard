import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createSessionNotice, sessionTitle } from "../src/notify.ts"
import { runnerAvailability, Runner, type RunnerGate } from "../src/runner.ts"
import { CLASS_LIMITS, loadConfig, type RunnerConfig } from "../src/config.ts"
import { projectionFacts, statusData, statusText, type StatusData } from "../src/status.ts"
import { readyTask, tmpBoard, tmpProject } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { processStart } from "../src/lock.ts"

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

test("a local suspension time keeps the cause and the resume clock", () => {
  const title = sessionTitle(base({
    roles: [{ role: "builder", line: "suspended until 2026-12-10 13:02 CET (12:02 UTC) (level 0): idle. Fix: wait" }],
  }), { records: 1, needsYou: 0 })
  assert.equal(title, "OpenBoard: builder suspended: idle ×3, resumes 13:02 CET")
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

test("three idle stops suspend the builder and the title follows that suspension until resume", async () => {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  t.board.note("server_started", { pid: 1, runner: "on", why: "enabled by config" })
  readyTask(t)
  const waits = new Map<string, () => void>()
  let n = 0
  const runner = new Runner({
    board: t.board,
    boardDir: join(t.dir, "b"),
    now: () => now,
    sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai",
    config: () => ({
      enabled: true, max_concurrent: 2, max_per_role: 1, max_sessions_per_day: 3, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 30,
      global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true,
    }),
    client: {
      async create() { return `ses-${++n}` },
      async prompt() {},
      wait: (session: string) => new Promise<void>((resolve) => waits.set(session, resolve)),
      async interrupt(session: string) { waits.get(session)?.() },
    },
  })
  const titles: string[] = []
  let held: { id: string; title: string } | undefined
  const shown = () => statusData(t.board, { ...projectionFacts(t.board), server: { mode: "writer", pid: 1 }, runner: { state: "on", why: "enabled by config" } })
  const notice = createSessionNotice({
    now: () => now.getTime(),
    log: () => {},
    status: shown,
    counts: () => ({ records: t.board.list().length, needsYou: t.board.list({ needsYou: true }).length }),
    list: async () => held ? [{ ...held }] : [],
    create: async (title) => { held = { id: "ses", title }; titles.push(title); return "ses" },
    update: async (id, title) => { held = { id, title }; titles.push(title) },
  })
  const note = t.board.note.bind(t.board)
  t.board.note = (type, data) => {
    note(type, data)
    const role = typeof data.role === "string" ? data.role : ""
    if (type === "runner_stopped" || type === "runner_refused" || type === "runner_suspended") void notice.sync("cause", role)
    else if (type === "runner_resumed") void notice.sync("resume")
  }
  let at = now.getTime()
  for (let i = 0; i < 3; i++) {
    now = new Date(at)
    await runner.trigger()
    runner.toolCalled(`ses-${i + 1}`, "bash", true)
    at += 31_000
    now = new Date(at)
    await runner.sweep()
    at += 130_000
  }
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
  const suspended = shown()
  assert.equal(suspended.errors.filter((item) => item.role === "builder").length, 0)
  assert.match(suspended.roles.find((role) => role.role === "builder")!.line, /^suspended until /)
  const title = sessionTitle(suspended, { records: t.board.list().length, needsYou: 0 })
  assert.match(title, /^OpenBoard: builder suspended: idle ×3, resumes \d{2}:\d{2} UTC$/)
  assert.equal(title.length <= 120, true)
  assert.equal(titles.at(-1), title)
  now = new Date(Date.parse(t.board.runner.suspended.builder!.until) + 1000)
  await runner.sweep()
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
  const resumed = sessionTitle(shown(), { records: t.board.list().length, needsYou: 0 })
  assert.match(resumed, /^OpenBoard: \d+ records, \d+ need you, runner on$/)
  assert.equal(titles.at(-1), resumed)
  t.board.close()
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

test("a restarted writer keeps its own session and leaves the reader session, in either list order", async () => {
  const orders = [
    [
      { id: "reader", title: "OpenBoard (read-only): journal held by pid 9" },
      { id: "writer", title: "OpenBoard: 1 records, 0 need you, runner on" },
    ],
    [
      { id: "writer", title: "OpenBoard: 1 records, 0 need you, runner on" },
      { id: "reader", title: "OpenBoard (read-only): journal held by pid 9" },
    ],
  ]
  for (const seed of orders) {
    const sessions = seed.map((row) => ({ ...row }))
    const updated: string[] = []
    let created = 0
    const notice = createSessionNotice({
      now: () => 0,
      log: () => {},
      status: () => base(),
      counts: () => ({ records: 4, needsYou: 1 }),
      list: async () => sessions.map((row) => ({ ...row })),
      create: async (title) => {
        created++
        sessions.push({ id: "new", title })
        return "new"
      },
      update: async (id, title) => {
        updated.push(id)
        const row = sessions.find((item) => item.id === id)
        if (row) row.title = title
      },
    })
    await notice.sync("start")
    assert.equal(created, 0)
    assert.deepEqual(updated, ["writer"])
    assert.equal(sessions.filter((row) => row.title.startsWith("OpenBoard:") && !row.title.startsWith("OpenBoard (read-only):")).length, 1)
    assert.equal(sessions.find((row) => row.id === "reader")!.title, "OpenBoard (read-only): journal held by pid 9")
    assert.match(sessions.find((row) => row.id === "writer")!.title, /^OpenBoard: 4 records, 1 need you, runner on$/)
  }
})

test("a held lock with no armed retry does not say it is already retrying", () => {
  const text = statusText(base({
    server: {
      mode: "reader",
      holder: { pid: 4321, since: "Thu Dec 10 12:00:00 2026" },
      retry: { seconds: 5 },
    },
  }))
  assert.match(text, /Server: read-only \(held by pid 4321, started 12:00 UTC\)\. Takes the lock on the first write, then retries every 5 s\./)
  assert.doesNotMatch(text, /Retrying every/)
  assert.doesNotMatch(text, /last try/)
})

test("resume retitles the session from reader to writer and demotion retitles it to reader", async (t) => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const holder = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  t.after(() => holder.close())
  const sessions: { id: string; title: string }[] = []
  const titles: string[] = []
  let n = 0
  const registered = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: string }>>()
  const ctx = {
    location: { directory: p.dir },
    tool: { transform: (f: Function) => f({ add: (def: any) => registered.set(def.name, def.execute) }), hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      list: async () => sessions.map((row) => ({ ...row })),
      create: async (input: { title?: string }) => {
        const id = "s" + (++n)
        if (typeof input?.title === "string") {
          sessions.push({ id, title: input.title })
          titles.push(input.title)
        }
        return { id }
      },
      update: async (input: { sessionID: string; title: string }) => {
        titles.push(input.title)
        const row = sessions.find((item) => item.id === input.sessionID)
        if (row) row.title = input.title
      },
      get: async () => ({}),
      context: async () => [],
      prompt: async () => {},
      form: { create: async () => ({ id: "f" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: {} }) },
  }
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1", OPENBOARD_RUNNER: "0", OPENBOARD_SWEEP_MS: "30" }
  let close: (() => Promise<void>) | undefined
  try {
    close = await plugin.setup(ctx)
    const own = () => sessions.find((row) => row.title.startsWith("OpenBoard"))
    assert.match(own()!.title, /^OpenBoard \(read-only\):/)
    assert.equal(sessions.length, 1)
    holder.close()
    const filed = JSON.parse((await registered.get("board_file")!({ kind: "spec_row", title: "After resume" }, { sessionID: "owner", agent: "owner" })).content)
    assert.equal(filed.id, "S-1")
    assert.equal(sessions.length, 1)
    assert.match(sessions[0]!.title, /^OpenBoard:/)
    assert.doesNotMatch(sessions[0]!.title, /read-only/)
    const before = readFileSync(p.log, "utf8")
    const start = processStart(process.pid) ?? "unknown"
    writeFileSync(join(p.dir, ".board/log/.lock"), JSON.stringify({ pid: process.pid, start, id: "other-holder" }))
    const begun = Date.now()
    // Ceiling only: the title flips when the lock is noticed; the deadline is not the normal wait.
    while (Date.now() - begun < 2000 && !/^OpenBoard \(read-only\):/.test(sessions[0]!.title)) {
      await new Promise((r) => setTimeout(r, 20))
    }
    assert.match(sessions[0]!.title, /^OpenBoard \(read-only\):/)
    assert.equal(sessions.length, 1)
    assert.equal(readFileSync(p.log, "utf8"), before)
    assert.ok(titles.some((title) => title.startsWith("OpenBoard (read-only):")))
    assert.ok(titles.some((title) => title.startsWith("OpenBoard:") && !title.startsWith("OpenBoard (read-only):")))
  } finally {
    await close?.()
    process.env = original
  }
})
