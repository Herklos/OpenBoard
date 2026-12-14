import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { join } from "node:path"
import { test } from "node:test"
import { formatEvent, repeatedAgentChange } from "../src/tail.ts"
import { waitingLine } from "../src/status.ts"
import { localTime } from "../src/clock.ts"
import { suspensionLine } from "../src/cause.ts"
import type { BoardEvent } from "../src/events.ts"
import { startUpLog, upLine } from "../src/up-log.ts"
import { Board } from "../src/store.ts"
import { loadConfig, CLASS_LIMITS } from "../src/config.ts"
import { Runner } from "../src/runner.ts"
import { readyTask, tmp, tmpBoard, tmpProject } from "./helpers.ts"

const ts = "2026-12-12T10:00:00.000Z"
const line = (type: string, data: Record<string, unknown>, at = ts) => JSON.stringify({ ts: at, type, data }) + "\n"

async function waitForLine(lines: string[], text: string) {
  for (let i = 0; i < 80 && !lines.some((s) => s.includes(text)); i++) await delay(25)
  assert.ok(lines.some((s) => s.includes(text)), `missing log line containing ${text}`)
}

const failed = {
  role: "planner", session: "ses_x", outcome: "failed",
  cause: { kind: "no_progress", message: "0 steps, never claimed a card · reply «I cannot find the board tools»" },
  diag: { claimed: false, steps: 0, duration_ms: 41_000, reply: "I cannot find the board tools" },
}
const failedLine = "planner failed after 41s: no_progress (0 steps, no claim yet) · reply «I cannot find the board tools» · next: opencode session export ses_x"

test("a tty log line keeps a whole emoji when the second cut lands on it", () => {
  const previous = process.stdout.isTTY
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true })
  try {
    const at = new Date("2026-12-12T10:00:00.000Z")
    const message = `${"x".repeat(171)}😀yyyy`
    const line = upLine(at, "flow", message)
    assert.equal(line.isWellFormed(), true)
    assert.equal(line.includes("\uD83D") && !line.includes("😀"), false)
  } finally {
    Object.defineProperty(process.stdout, "isTTY", { value: previous, configurable: true })
  }
})

test("plain tail includes runner diagnostics", () => {
  assert.equal(formatEvent({ ts, type: "runner_stopped", data: failed } as BoardEvent), `10:00:00 ✗ ${failedLine}`)
})

test("a redirected up line uses the short local clock without colour", () => {
  const previous = process.stdout.isTTY
  Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true })
  try {
    const at = new Date("2026-12-14T04:48:54.366Z")
    const line = upLine(at, "planner", "working")
    assert.equal(line.includes("\x1b"), false)
    assert.match(line, /^\d{2}:\d{2}:\d{2}  planner   working$/)
    assert.equal(line.includes(at.toISOString().slice(0, 10)), false)
  } finally {
    Object.defineProperty(process.stdout, "isTTY", { value: previous, configurable: true })
  }
})

test("a redirected up line keeps the full session id in the export hint", () => {
  const previous = process.stdout.isTTY
  Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true })
  try {
    const session = `ses_${"a".repeat(26)}`
    const event = {
      ts, type: "runner_stopped", data: {
        role: "strategist", session, outcome: "failed",
        cause: { kind: "no_progress", message: "stopped" },
        diag: { claimed: true, card: "T-1".padEnd(16, "1"), steps: 11, last_tool: "board_status", duration_ms: 11_000, reply: "still working on the board" },
      },
    } as BoardEvent
    const entry = formatEvent(event, { domainTitle: () => "", secrets: [] })
    const line = upLine(new Date(ts), entry!.tag, entry!.message)
    assert.equal(line.length <= 200, true)
    assert.ok(line.endsWith(session), line)
  } finally {
    Object.defineProperty(process.stdout, "isTTY", { value: previous, configurable: true })
  }
})

test("a verify reject that sends a record back names the reason and the round", () => {
  const sent = { ts, type: "advanced", data: { id: "S-1", pos: 1, phase: "queued", loops: 1, reason: "clause 2 is untestable" } } as BoardEvent
  assert.equal(formatEvent(sent), "10:00:00 ↩ S-1 sent back: “clause 2 is untestable”")
  const up = formatEvent(sent, { domainTitle: () => "", secrets: [], sentTo: "planner" })
  assert.equal(up && "message" in up ? up.message : "", "↩ S-1 sent back to planner: “clause 2 is untestable”")
})

test("held names its reason and a quota cause on HTTP 200 has no status", () => {
  const held = { ts, type: "held", data: { id: "T-1", phase: "held", reason: "loop_exhausted: tests" } } as BoardEvent
  assert.equal(formatEvent(held), "10:00:00 T-1 held: loop_exhausted: tests")
  const up = formatEvent(held, { domainTitle: () => "", secrets: [] })
  assert.equal(up && "message" in up ? up.message : "", "T-1 · held: loop_exhausted: tests")
  const cause = { kind: "quota", status: 200, message: "slow" }
  const stopped = formatEvent({ ts, type: "runner_stopped", data: { role: "builder", outcome: "failed", cause } } as BoardEvent) as string
  assert.equal(stopped.includes("(200)"), false)
  assert.match(stopped, /quota/)
})

test("a role in retry backoff names the time and the cause", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const now = new Date(ts)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => now)
  board.file({ kind: "spec_row", title: "Queued" }, "planner")
  board.note("runner_stopped", { role: "planner", session: "s", outcome: "failed", cause: { kind: "quota", message: "slow" } })
  const retry = waitingLine(p.dir, p.log, now)
  board.note("runner_suspended", { role: "planner", until: "2026-12-12T18:50:00.000Z", failures: 3, cause: { kind: "quota", message: "slow" } })
  const suspended = waitingLine(p.dir, p.log, now)
  board.close()
  rmSync(p.dir, { recursive: true, force: true })
  assert.match(retry ?? "", /planner retry at 10:00 UTC \(quota\)/)
  assert.match(suspended ?? "", /planner suspended until 18:50 UTC \(quota/)
})

test("retry backoff names the stop that set it, not an older cause", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const now = new Date("2026-12-12T10:05:00.000Z")
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => now)
  board.file({ kind: "spec_row", title: "Queued" }, "planner")
  board.note("runner_stopped", { role: "planner", session: "s", outcome: "failed", cause: { kind: "quota", message: "slow" } })
  board.note("runner_stopped", { role: "planner", session: "s2", outcome: "idle" })
  const retry = waitingLine(p.dir, p.log, now)
  board.close()
  rmSync(p.dir, { recursive: true, force: true })
  assert.match(retry ?? "", /planner retry at 10:05 UTC \(unknown\)/)
  assert.doesNotMatch(retry ?? "", /quota/)
})

for (const level of ["quiet", "info", "verbose"] as const) {
  test(`up journal output at ${level} level`, async (t) => {
    const root = tmp()
    const logPath = join(root, "events.ndjson")
    writeFileSync(logPath, line("filed", { id: "B-3", kind: "brief", domain: "product", title: "history" }))
    const lines: string[] = []
    const log = startUpLog({
      root, logPath, level, out: (s) => lines.push(s), now: () => new Date(ts),
      domainTitles: new Map([["product", "Product"], ["projects", "Projects"]]),
    })
    t.after(() => { log.stop(); rmSync(root, { recursive: true, force: true }) })
    appendFileSync(logPath, [
      line("server_started", { runner: "on", why: "enabled" }),
      line("filed", { id: "E-1", kind: "epic", domain: "projects", handoff: { from: "B-3" } }),
      line("filed", { id: "T-4", kind: "task", title: "Add \x1b]0;unsafe title\x07\x1b[31mretry\n", body: "secret evidence" }),
      line("runner_started", { role: "builder", session: "ses_ab12" }),
      line("claimed", { id: "E-1", step: "builder.build", lease: { session: "ses_ab12", role: "builder" } }),
      line("released", { id: "E-1", session: "ses_ab12" }),
      line("runner_stopped", { role: "builder", session: "ses_ab12", outcome: "advanced", steps: 14 }, "2026-12-12T10:03:12.000Z"),
      line("runner_stopped", { role: "builder", reason: "idle", idle_seconds: 120 }),
      line("runner_stopped", { role: "builder", reason: "step_limit", limit: 30 }),
      line("runner_stopped", { role: "builder", outcome: "failed", cause: { kind: "auth", message: "Authorization: Basic secret" } }),
      line("runner_stopped", failed),
      line("runner_suspended", { role: "builder", until: ts, cause: { kind: "quota", message: "slow down" } }),
      line("runner_refused", { cause: { kind: "auth", message: "Bearer secret" } }),
      line("runner_model", { role: "builder", kind: "mismatch", message: "configured model differs" }),
      line("advanced", { id: "E-1", pos: 2, phase: "awaiting_approval", last: { summary: "secret" } }),
      line("held", { id: "T-4", phase: "held", reason: "needs review" }),
      line("decided", { id: "E-1", via: "form" }),
      line("inbox_applied", { action: "approve", result: { id: "E-1" }, via: "web" }),
      line("inbox_refused", { error: { code: "stale_approval", message: "secret" } }),
      line("chat_message", { text: "secret chat" }),
      line("filed", { id: "T-5", kind: "task", title: "long ".repeat(20) }),
      line("filed", { id: "T-6", kind: "task", title: "torn" }).trimEnd(),
    ].join(""))
    await waitForLine(lines, level === "quiet" ? "builder failed: auth" : "T-5")
    const flow = [
      ["up", "server ready · runner on (enabled)"],
      ["handoff", "B-3 (brief, Product) → E-1 (epic, Projects)"],
      ["flow", "filed T-4 task “Add retry” by owner"],
    ]
    const verboseOnly = [
      ["runner", "builder started (ses_ab12)"],
      ["flow", "builder claimed E-1 (builder.build)"],
      ["flow", "released E-1"],
      ["runner", "builder done E-1 · advanced · 14 steps · 3m12s"],
    ]
    const failures = [
      ["runner", "✗ builder timed out: no activity for 120s"],
      ["runner", "✗ builder hit the 30 step limit"],
      ["runner", "✗ builder failed: auth Authorization: [redacted]"],
      ["runner", `✗ ${failedLine}`],
      ["runner", "builder suspended until 10:00 UTC: quota slow down"],
      ["runner", "runner refused: auth Bearer [redacted]"],
      ["runner", "builder model mismatch: configured model differs"],
      ["flow", "E-1 · approval needed from you"],
      ["flow", "T-4 · held: needs review"],
    ]
    const rest = [
      ["flow", "E-1 decided via form"],
      ["inbox", "approve E-1 via web"],
      ["inbox", "rejected: stale_approval"],
      ["flow", `filed T-5 task “${"long ".repeat(12)}” by owner`],
    ]
    const expected = level === "quiet" ? failures : [...flow, ...(level === "verbose" ? verboseOnly : []), ...failures, ...rest]
    const stamp = (iso: string) => new Date(iso).toTimeString().slice(0, 8)
    assert.deepEqual(lines.filter((s) => !/  (status|tick:)/.test(s)), expected.map(([tag, message]) =>
      `${stamp(message!.includes("3m12s") ? "2026-12-12T10:03:12.000Z" : ts)}  ${tag!.padEnd(8)}  ${message}`))
    assert.ok(lines.every((s) => s.length <= 200 && !/secret|[\x00-\x1f]/.test(s)))
    if (level !== "quiet") {
      appendFileSync(logPath, "\n")
      await waitForLine(lines, "T-6")
      assert.equal(lines.filter((s) => s.includes("T-6")).length, 1)
    }
  })
}

test("status prints after a minute of silence and never says pulse", async (t) => {
  const root = tmp()
  const logPath = join(root, "events.ndjson")
  let clock = Date.parse(ts)
  const lines: string[] = []
  const log = startUpLog({ root, logPath, level: "verbose", out: (s) => lines.push(s), now: () => new Date(clock) })
  t.after(() => { log.stop(); rmSync(root, { recursive: true, force: true }) })

  appendFileSync(logPath, line("filed", { id: "T-1", kind: "task", title: "Work" }))
  await waitForLine(lines, "filed T-1")
  clock += 60_000
  appendFileSync(logPath, line("heartbeat", {}))
  await waitForLine(lines, "0 running · 0 need you · 1 queued · 0 sessions today")
  assert.equal(lines.some((s) => s.includes("pulse")), false)
  clock += 60_000
  appendFileSync(logPath, line("runner_started", { role: "builder", session: "ses_1" }, "2026-12-12T09:59:00.000Z") +
    line("claimed", { id: "T-2", step: "builder.build", lease: { role: "builder", session: "ses_1" } }))
  await waitForLine(lines, "builder started")
  clock += 60_000
  appendFileSync(logPath, line("heartbeat", { n: 2 }))
  await waitForLine(lines, "builder · T-2 · builder.build")
  assert.equal(lines.some((s) => s.includes("pulse")), false)
})

test("an unchanged idle status line is not printed again", async (t) => {
  const root = tmp()
  const logPath = join(root, "events.ndjson")
  let clock = Date.parse(ts)
  const lines: string[] = []
  const log = startUpLog({ root, logPath, level: "normal", out: (s) => lines.push(s), now: () => new Date(clock) })
  t.after(() => { log.stop(); rmSync(root, { recursive: true, force: true }) })
  appendFileSync(logPath, line("filed", { id: "T-1", kind: "task", title: "Work" }))
  await waitForLine(lines, "filed T-1")
  clock += 60_000
  appendFileSync(logPath, line("heartbeat", {}))
  await waitForLine(lines, "0 running · 0 need you · 1 queued · 0 sessions today")
  const count = () => lines.filter((s) => s.includes("0 running · 0 need you · 1 queued · 0 sessions today")).length
  assert.equal(count(), 1)
  clock += 60_000
  appendFileSync(logPath, line("heartbeat", { n: 2 }))
  await delay(80)
  assert.equal(count(), 1)
})


test("tail skips an identical agent change inside one save burst", () => {
  const first = repeatedAgentChange(undefined, ["builder.md"], 1_000)
  assert.equal(first.skip, false)
  const second = repeatedAgentChange(first.mark, ["builder.md"], 1_400)
  assert.equal(second.skip, true)
  const later = repeatedAgentChange(second.mark, ["builder.md"], 4_000)
  assert.equal(later.skip, false)
})

test("one agent-file save prints once, and a model change reloads opencode once", async (t) => {
  const root = tmp()
  const logPath = join(root, "events.ndjson")
  const lines: string[] = []
  const roles: string[][] = []
  const log = startUpLog({
    root, logPath, level: "info", out: (s) => lines.push(s), now: () => new Date(ts),
    reloadModels(changed) { roles.push(changed); return true },
  })
  t.after(() => { log.stop(); rmSync(root, { recursive: true, force: true }) })
  const event = (at: string, data: Record<string, unknown>) => line("agents_changed", data, at)
  appendFileSync(logPath, event("2026-12-12T10:00:00.000Z", { files: ["builder.md"] }))
  appendFileSync(logPath, event("2026-12-12T10:00:00.200Z", { files: ["builder.md"] }))
  await waitForLine(lines, "agent files changed: builder.md")
  await delay(50)
  assert.equal(lines.filter((s) => s.includes("agent files changed")).length, 1)
  assert.equal(roles.length, 0)
  lines.length = 0
  appendFileSync(logPath, event("2026-12-12T10:00:02.000Z", { files: ["builder.md"], models: ["builder"] }))
  appendFileSync(logPath, event("2026-12-12T10:00:02.300Z", { files: ["builder.md"], models: ["builder"] }))
  await waitForLine(lines, "reloaded opencode: builder model changed")
  await delay(50)
  assert.equal(roles.length, 1)
  assert.deepEqual(roles[0], ["builder"])
  assert.equal(lines.filter((s) => s.includes("agent files changed")).length, 1)
  assert.doesNotMatch(lines.find((s) => s.includes("agent files changed"))!, /opencode reload/)
  lines.length = 0
  const failed: string[][] = []
  log.stop()
  const again = startUpLog({
    root, logPath, level: "info", out: (s) => lines.push(s), now: () => new Date("2026-12-12T10:05:00.000Z"),
    reloadModels(changed) { failed.push(changed); return false },
  })
  t.after(() => again.stop())
  appendFileSync(logPath, event("2026-12-12T10:05:00.000Z", { files: ["reviewer.md"], models: ["reviewer"] }))
  await waitForLine(lines, "run opencode reload or restart openboard up if a model changed")
  assert.equal(failed.length, 1)
  assert.equal(lines.filter((s) => s.includes("reloaded opencode")).length, 0)
})

test("config events have matching tail and up messages", () => {
  const context = { domainTitle: (name: string) => name, secrets: [] }
  for (const [type, data, level, message] of [
    ["config_reloaded", { changed: ["roles", "workflows"] }, "info", "config reloaded: roles, workflows"],
    ["config_reloaded", { changed: [], recovered: true }, "info", "config reloaded: recovered (no changes)"],
    ["config_reload_failed", { error: "Bearer secret" }, "warn", "config reload failed: Bearer [redacted] (last good config kept)"],
    ["agents_changed", { files: ["builder.md"] }, "info", "agent files changed: builder.md"],
    ["agents_changed", { files: ["builder.md"], models: ["builder"] }, "info", "agent files changed: builder.md (run opencode reload or restart openboard up if a model changed)"],
  ] as const) {
    const event = { ts, type, data } as BoardEvent
    assert.equal(formatEvent(event), `10:00:00 ${message}`)
    assert.deepEqual(formatEvent(event, context), { tag: "config", level, message })
  }
})

test("status names a suspended role while queued and omits that reason while a session runs", async (t) => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date(ts))
  board.note("server_started", { runner: "on" })
  let clock = Date.parse(ts)
  const lines: string[] = []
  const log = startUpLog({ root: p.dir, logPath: p.log, level: "info", pinned: true, out: (s) => lines.push(s), now: () => new Date(clock) })
  t.after(() => { log.stop(); board.close(); rmSync(p.dir, { recursive: true, force: true }) })

  board.note("runner_suspended", { role: "planner", until: "2026-12-12T18:50:00.000Z" })
  board.file({ kind: "spec_row", title: "Queued work" }, "planner")
  await waitForLine(lines, "filed")
  clock += 60_000
  board.note("heartbeat", {})
  await waitForLine(lines, "waiting: planner suspended until 18:50 UTC (openboard runner resume planner)")
  assert.equal(lines.some((s) => s.includes("pulse")), false)
  board.note("runner_started", { role: "builder", session: "ses_1" })
  clock += 60_000
  board.note("heartbeat", { n: 2 })
  await waitForLine(lines, "builder ·")
  assert.doesNotMatch(lines.find((s) => s.includes("builder ·"))!, /waiting:/)
})

test("times show in the local zone with its abbreviation", () => {
  const zone = process.env.TZ
  process.env.TZ = "Europe/Paris"
  try {
    assert.equal(localTime("2030-01-03T18:50:00.000Z"), "19:50 CET (18:50 UTC)")
    assert.equal(localTime("2030-07-03T18:50:00.000Z", true), "2030-07-03 20:50 CEST (18:50 UTC)")
    assert.match(suspensionLine("planner", 3, "2030-01-03T18:50:00.000Z"), /resume at 19:50 CET \(18:50 UTC\)/)
    assert.equal(formatEvent({ ts, type: "runner_suspended", data: { role: "planner", until: "2030-01-03T18:50:00.000Z", cause: { kind: "quota", message: "slow" } } } as BoardEvent, { domainTitle: () => "", secrets: [] })?.message, "planner suspended until 19:50 CET (18:50 UTC): quota slow")
  } finally { process.env.TZ = zone }
  assert.equal(localTime("not a time"), "not a time")
})

test("a released claim is not 'no claim yet', and the stop log says so", async (t) => {
  const root = tmp()
  const logPath = join(root, "events.ndjson")
  let clock = Date.parse(ts)
  const lines: string[] = []
  const log = startUpLog({ root, logPath, level: "info", out: (s) => lines.push(s), now: () => new Date(clock) })
  t.after(() => { log.stop(); rmSync(root, { recursive: true, force: true }) })
  appendFileSync(logPath, line("filed", { id: "T-1", kind: "task" }))
  await waitForLine(lines, "filed")
  clock += 60_000
  appendFileSync(logPath, line("runner_started", { role: "builder", session: "ses_1" }, ts)
    + line("claimed", { id: "T-1", lease: { role: "builder", session: "ses_1" } })
    + line("released", { id: "T-1", session: "ses_1" }))
  clock += 60_000
  appendFileSync(logPath, line("heartbeat", {}))
  await waitForLine(lines, "builder ·")
  assert.doesNotMatch(lines.find((s) => s.includes("builder ·"))!, /no claim yet/)
  clock += 60_000
  appendFileSync(logPath, line("runner_started", { role: "reviewer", session: "ses_2" }, "2026-12-12T10:02:00.000Z") + line("heartbeat", { n: 2 }))
  await waitForLine(lines, "reviewer ·")
  const idle = formatEvent({ ts, type: "runner_stopped", data: { ...failed, diag: { ...failed.diag, last_tool: "bash" } } } as BoardEvent)
  assert.match(String(idle), /last tool bash/)
  assert.doesNotMatch(String(idle), /no claim yet|never claimed a card/)
  assert.match(formatEvent({ ts, type: "runner_stopped", data: failed } as BoardEvent) ?? "", /no claim yet/)
})

test("a real tool call clears no claim yet on the live pulse", async (t) => {
  let now = new Date(ts)
  const board = tmpBoard(() => now)
  const lines: string[] = []
  const log = startUpLog({ root: board.dir, logPath: board.logPath, level: "verbose", out: (s) => lines.push(s), now: () => now })
  t.after(() => { log.stop(); board.board.close(); rmSync(board.dir, { recursive: true, force: true }) })
  readyTask(board)
  const waits = new Map<string, () => void>()
  const runner = new Runner({
    board: board.board,
    boardDir: join(board.dir, "b"),
    now: () => now,
    sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai",
    config: () => ({
      enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 },
      max_steps_per_session: 30, idle_stop_seconds: 120, global_steps: true, global_idle: true, class_limits: CLASS_LIMITS,
      triggers: [], require_configured_model: true,
    }),
    client: {
      async create() { return "ses-tool" },
      async prompt() {},
      wait: (session: string) => new Promise<void>((resolve) => waits.set(session, resolve)),
      async interrupt(session: string) { waits.get(session)?.() },
    },
  })
  await runner.trigger()
  await waitForLine(lines, "claimed")
  now = new Date(now.getTime() + 60_000)
  board.board.note("heartbeat", {})
  await waitForLine(lines, "builder ·")
  assert.match(lines.find((s) => s.includes("builder ·"))!, /0 steps/)
  runner.toolCalled("ses-tool", "bash", true)
  assert.ok(board.board.events.some((event) => event.type === "runner_tool" && event.data.session === "ses-tool" && event.data.tool === "bash"))
  now = new Date(now.getTime() + 60_000)
  board.board.note("heartbeat", { n: 2 })
  await waitForLine(lines, "bash")
  assert.match(lines.find((s) => s.includes("bash"))!, /builder ·/)
})

test("up redacts a suspension time it cannot parse", () => {
  const event = { ts, type: "runner_suspended", data: { role: "builder", until: "bad\u0001secret-time", cause: { kind: "quota", message: "slow" } } } as BoardEvent
  const message = formatEvent(event, { domainTitle: () => "", secrets: ["secret"] })?.message ?? ""
  assert.equal(message.includes("secret"), false)
  assert.equal(message.includes("\u0001"), false)
  assert.match(message, /builder suspended until /)
})

test("the waiting banner keeps a later suspension when earlier roles are ready to start", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const now = new Date(ts)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => now)
  board.note("server_started", { runner: "on", why: "enabled" })
  const spec = board.file({ kind: "spec_row", title: "Spec" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-rev", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.file({ kind: "spec_row", title: "Next" }, "planner")
  board.file({ kind: "task", title: "Build", cites: [spec.id] }, "planner")
  const reviewing = board.file({ kind: "task", title: "Check", cites: [spec.id] }, "planner")
  board.claim("builder", { session: "s-b", model: "anthropic/claude-opus-5-5", agent: "builder" }, reviewing.id)
  board.submit("s-b", reviewing.id, { evidence: { check: "npm test", exit_code: 0 } })
  board.note("runner_suspended", { role: "reviewer", until: "2026-12-12T18:50:00.000Z", failures: 3, cause: { kind: "quota", message: "slow" } })
  const waiting = waitingLine(p.dir, p.log, now)
  board.close()
  rmSync(p.dir, { recursive: true, force: true })
  assert.match(waiting ?? "", /reviewer suspended until/)
  assert.doesNotMatch(waiting ?? "", /\+1/)
})

test("the startup banner does not announce a role that is about to start", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const now = new Date(ts)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => now)
  board.file({ kind: "spec_row", title: "Queued" }, "planner")
  board.close()
  const line = waitingLine(p.dir, p.log, now)
  rmSync(p.dir, { recursive: true, force: true })
  assert.equal(line, undefined)
})

test("a paused login says what to run in the pulse and the needs-you line", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const now = new Date(ts)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => now)
  board.file({ kind: "spec_row", title: "Queued" }, "planner")
  const cause = { kind: "auth", provider: "xai", message: "Incorrect API key" }
  board.note("runner_suspended", { role: "planner", until: "2026-12-12T18:50:00.000Z", failures: 0, cause })
  const pulse = waitingLine(p.dir, p.log, now)
  board.close()
  rmSync(p.dir, { recursive: true, force: true })
  assert.match(pulse ?? "", /xai login expired or invalid: run `openboard login xai` \(planner\)/)
  const line = suspensionLine("planner", 0, "2026-12-12T18:50:00.000Z", cause)
  assert.doesNotMatch(line, /after 0 failures/)
  assert.match(line, /login expired or invalid: run `openboard login xai`/)
})

test("up hot-reloads usage thresholds and prints each status warning once per local day", async (t) => {
  const root = tmp()
  const board = join(root, ".board")
  mkdirSync(board)
  const cfg = join(board, "config.yaml")
  writeFileSync(cfg, "{}")
  const logPath = join(root, "events.ndjson")
  const stopped = { role: "builder", session: "s", diag: { tokens: { input: 2_100_000 }, cost: 5.2 } }
  writeFileSync(logPath, line("runner_stopped", stopped))
  let at = new Date(ts)
  const lines: string[] = []
  const log = startUpLog({ root, logPath, out: (row) => lines.push(row), now: () => at, level: "quiet" })
  t.after(() => log.stop())
  const tokens = "Usage today: 2.1M tokens (warn at 2M)"
  const cost = "Usage today: $5.20 (warn at $5)"
  writeFileSync(cfg, "usage: { warn: { tokens: 2000000 } }")
  await waitForLine(lines, tokens)
  writeFileSync(cfg, "usage: { warn: { tokens: 2000000, cost: 5 } }")
  await waitForLine(lines, cost)
  at = new Date("2026-12-13T00:00:00.000Z")
  appendFileSync(logPath, line("runner_stopped", { ...stopped, session: "s-next" }, at.toISOString()))
  for (let i = 0; i < 80 && lines.filter((row) => row.includes(tokens)).length < 2; i++) await delay(25)
  assert.deepEqual(lines.filter((row) => row.includes("Usage today")).map((row) => row.split(/  status +/)[1]), [
    tokens, cost, tokens, cost,
  ])
})
