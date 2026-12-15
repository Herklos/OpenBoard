import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { loadConfig } from "../src/config.ts"
import type { BoardEvent } from "../src/events.ts"
import { cardEvents, waitingReason } from "../src/observe.ts"
import { groupEvents } from "../src/web/app/model.ts"
import { formatEvent, formatStatus, formatToolGroup, renderTail, tailState } from "../src/tail.ts"
import { formatTokenCount } from "../src/text.ts"
import { startUpLog } from "../src/up-log.ts"
import { run } from "../src/cli.ts"
import { tmp, tmpProject } from "./helpers.ts"

const ts = "2026-12-12T10:00:00.000Z"
const ctx = { domainTitle: () => "", secrets: [] as string[], level: "normal" as const }
const act = (type: string, extra: Record<string, unknown> = {}) => ({ ts, session: "ses_1", role: "builder", type, ...extra })

async function waitFor(lines: string[], text: string) {
  for (let i = 0; i < 80 && !lines.some((s) => s.includes(text)); i++) await delay(25)
  assert.ok(lines.some((s) => s.includes(text)), lines.join("\n") || `missing ${text}`)
}

test("a filed card and a guard event stay named in the card timeline", () => {
  const page = cardEvents([
    { seq: 1, ts: "2026-01-01T23:58:00.000Z", type: "filed", data: { id: "T-1", by: { role: "owner" }, via: "cli" } },
    { seq: 2, ts: "2026-01-01T00:51:00.000Z", type: "block", data: { id: "T-1", kind: "dependency", cause: "no approved spec" } },
    { seq: 3, ts: "2026-01-01T00:52:00.000Z", type: "worktree_waiting", data: { id: "T-1", target: "T-1", branch: "board/T-1", base: "main" } },
    { seq: 4, ts: "2026-01-01T00:53:00.000Z", type: "worktree_waiting", data: { id: "T-9", target: "T-9", branch: "board/T-9", base: "main" } },
  ], [], "T-1")
  const labels = groupEvents(page.events).map((group) => group.label)
  assert.ok(labels.includes("Filed by You (cli)"))
  assert.ok(labels.includes("Guard check: no approved spec"))
  assert.ok(labels.includes("Guard check: merge board/T-1 into main first"))
  assert.equal(labels.includes("Guard check: merge board/T-9 into main first"), false)
  assert.equal(labels.includes("Moved to the next step"), false)
  const planner = cardEvents([
    { seq: 1, ts: "2026-01-01T23:58:00.000Z", type: "filed", data: { id: "T-2", by: { role: "planner" }, via: "web" } },
  ], [], "T-2")
  assert.equal(groupEvents(planner.events)[0]?.label, "Filed by planner (web)")
})

test("a runner stop keeps its outcome on the card timeline", () => {
  const page = cardEvents([
    { seq: 1, ts: "2026-01-01T17:23:00.000Z", type: "runner_started", data: { record: "T-1", role: "reviewer", session: "s2" } },
    { seq: 2, ts: "2026-01-01T17:24:00.000Z", type: "runner_stopped", data: { record: "T-1", role: "reviewer", session: "s2", outcome: "advanced" } },
    { seq: 3, ts: "2026-01-01T17:25:00.000Z", type: "runner_stopped", data: { record: "T-1", role: "builder", session: "s9", outcome: "failed", reason: "lease_expired" } },
  ], [], "T-1")
  const stops = page.events.filter((event) => event.verb === "Stopped")
  assert.deepEqual(stops.map((event) => event.outcome), ["advanced", "failed"])
  const groups = groupEvents(page.events)
  assert.equal(groups.find((group) => group.key === "session:s2")?.outcome, "ended")
  assert.equal(groups.find((group) => group.key === "session:s2")?.open, false)
  assert.equal(groups.find((group) => group.key === "session:s9")?.outcome, "failed")
})

test("waiting reasons are sentences, not raw guard names", () => {
  const gate = { on: true, why: "on", usageStopped: false }
  const base = { column: "queued", depends: [] as string[], gate, busy: false, leaseActive: false, triggered: true }
  const rows = [
    waitingReason({ ...base, busy: true }),
    waitingReason({ ...base, gate: { on: false, why: "usage stop", usageStopped: true } }),
    waitingReason({ ...base, leaseActive: true }),
    waitingReason({ ...base, gate: { on: false, why: "runner off", usageStopped: false } }),
    waitingReason({ ...base, triggered: false }),
    waitingReason({ ...base, depends: ["T-2"] }),
    waitingReason({ ...base, column: "needs_you" }),
    waitingReason({ ...base, column: "held", heldText: "Held until the dependency finishes." }),
    waitingReason({ ...base, leaseExpired: true }),
    waitingReason({ ...base, id: "T-1", events: [{ ts, type: "runner_stopped", data: { id: "T-1", reason: "step_limit" } }] }),
    waitingReason({ ...base, id: "T-1", events: [{ ts, type: "worktree_waiting", data: { id: "T-1", branch: "board/T-1", base: "main" } }] }),
    waitingReason({ ...base, id: "T-1", events: [{ ts, type: "runner_stopped", data: { id: "T-1", reason: "provider_error", cause: { status: 503, provider: "openai" } } }] }),
    waitingReason({ ...base, column: "queued", guard: { code: "spec_rows_not_approved", text: "T-1 can't start: needs an approved spec." } }),
  ]
  assert.equal(rows[0]?.code, "role_busy")
  assert.equal(rows[0]?.text, "The runner is at its session cap.")
  assert.equal(rows[1]?.code, "usage_stopped")
  assert.equal(rows[1]?.text, "Stopped: usage limit. New sessions are paused.")
  assert.equal(rows[2]?.code, "lease_active")
  assert.equal(rows[2]?.text, "A session is running on this card.")
  for (const row of rows) {
    const text = row?.text ?? ""
    assert.match(text, / /, text)
    assert.equal(/[a-z]+_[a-z0-9]+/.test(text), false, text)
  }
})

test("provider failing waiting text clips a long markup provider name", () => {
  const provider = "\u001b[31m<script>alert(1)</script>\n" + "P".repeat(400)
  const reason = waitingReason({
    column: "queued",
    depends: [],
    gate: { on: true, why: "on", usageStopped: false },
    busy: false,
    leaseActive: false,
    triggered: true,
    id: "T-1",
    events: [{
      ts,
      type: "runner_stopped",
      data: { id: "T-1", reason: "provider_error", cause: { status: 503, provider } },
    }],
  })
  assert.equal(reason?.code, "provider_failing")
  const text = reason?.text ?? ""
  assert.equal(text.includes("\u001b"), false)
  assert.equal(text.includes("\n"), false)
  const name = text.slice(0, text.indexOf(" is failing"))
  assert.ok(name.length > 0 && name.length <= 200)
  assert.match(text, /<script>alert\(1\)<\/script>/)
  assert.match(text, /HTTP 503/)
})

test("token totals stay under one decimal and use M from a million", () => {
  assert.equal(formatTokenCount(725), "725")
  assert.equal(formatTokenCount(725_000), "725k")
  assert.equal(formatTokenCount(12_300), "12.3k")
  assert.equal(formatTokenCount(12_000), "12k")
  assert.equal(formatTokenCount(1_000_000), "1M")
  assert.equal(formatTokenCount(1_280_000), "1.3M")
  assert.equal(formatEvent(act("end", { outcome: "advanced", steps: 1, duration_ms: 1000, tokens: { input: 1_280_000 } }) as never, ctx)?.message, "✓ advanced in 1s · 1 step · 1.3M tokens")
})

test("formatEvent renders each activity line, groups tools, and stays quiet", () => {
  assert.equal(formatEvent(act("start", { model: "openai/gpt" }) as never, ctx)?.message, "▶ started · openai/gpt")
  assert.equal(formatEvent(act("claim", { card: "T-1", step: "builder.build" }) as never, { ...ctx, title: "Retry", model: "openai/gpt" })?.message, "▶ T-1 “Retry” · builder.build · openai/gpt")
  assert.equal(formatEvent(act("tool", { tool: "read", target: "src/x.ts" }) as never, ctx)?.message, "read src/x.ts")
  assert.equal(formatEvent(act("tool", { tool: "bash", target: "npm test" }) as never, ctx)?.message, "bash npm test")
  assert.equal(formatToolGroup([{ tool: "read", target: "a.ts" }, { tool: "edit", target: "a.ts" }, { tool: "edit", target: "a.ts" }]), "read a.ts · edit a.ts (2)")
  assert.equal(formatEvent(act("text", { text: "looking" }) as never, ctx), undefined)
  assert.equal(formatEvent(act("text", { text: "looking" }) as never, { ...ctx, show: ["text"] })?.message, "“looking”")
  assert.equal(formatEvent(act("end", { outcome: "advanced", steps: 4, duration_ms: 90_000, tokens: { input: 30_000, output: 1_000 } }) as never, { ...ctx, card: "T-1" })?.message, "✓ T-1 advanced in 1m30s · 4 steps · 31k tokens")
  assert.equal(formatEvent(act("end", { outcome: "advanced", steps: 1, duration_ms: 1000 }) as never, ctx)?.message, "✓ advanced in 1s · 1 step")
  assert.equal(formatEvent(act("end", { outcome: "failed", steps: 2, duration_ms: 5000 }) as never, { ...ctx, level: "verbose" })?.message, "✗ failed in 5s · 2 steps")
  assert.equal(formatEvent(act("end", { outcome: "idle", steps: 0, duration_ms: 1000 }) as never, { ...ctx, level: "verbose" })?.message, "✗ idle in 1s · 0 steps")
  assert.equal(formatEvent(act("end", { outcome: "neutral", steps: 1, duration_ms: 1000 }) as never, ctx)?.message, "neutral in 1s · 1 step")
  assert.equal(formatEvent(act("end", { outcome: "failed", steps: 2, duration_ms: 5000 }) as never, ctx), undefined)
  assert.equal(formatEvent(act("end", { outcome: "limit", steps: 30, duration_ms: 1000 }) as never, ctx), undefined)
  assert.equal(formatEvent(act("start", { model: "m" }) as never, { ...ctx, level: "quiet" }), undefined)
  assert.equal(formatEvent(act("tool", { tool: "read", target: "a.ts" }) as never, { ...ctx, level: "verbose" })?.message, "read a.ts")
  const reject = { ts, type: "advanced", data: { id: "T-1", phase: "queued", loops: 1, reason: "clause 2" } } as BoardEvent
  assert.equal(formatEvent(reject, { ...ctx, sentTo: "builder" })?.message, "↩ T-1 sent back to builder: “clause 2”")
  assert.equal(formatEvent({ ts, type: "advanced", data: { id: "T-1", phase: "queued" } } as BoardEvent, ctx), undefined)
  assert.equal(formatEvent({ ts, type: "advanced", data: { id: "T-1", phase: "queued" } } as BoardEvent, { ...ctx, level: "verbose" })?.message, "T-1 · queued")
  const running = formatStatus({ running: [{ role: "builder", card: "T-1", step: "builder.build", elapsedMs: 130_000, steps: 4, lastTool: "read", lastToolMs: 12_000 }], needs: 1, queued: 2, sessions: 3 })
  assert.equal(running, "builder · T-1 · builder.build · 2m10s · 4 steps · read 12s ago")
  assert.equal(running.includes("pulse"), false)
  const idle = formatStatus({ running: [], needs: 1, queued: 2, sessions: 3, waiting: "waiting: planner suspended until 18:50 UTC" })
  assert.match(idle, /0 running · 1 need you · 2 queued · 3 sessions today · waiting: planner suspended/)
  assert.equal(idle.includes("pulse"), false)
})

test("up prints activity and journal lines at normal and stays quiet", async (t) => {
  const root = tmp()
  const logPath = join(root, "events.ndjson")
  writeFileSync(logPath, "")
  const day = join(root, ".board", "state", "activity")
  mkdirSync(day, { recursive: true })
  const activity = join(day, "2026-12-12.ndjson")
  writeFileSync(activity, "")
  const lines: string[] = []
  let clock = Date.parse(ts)
  const log = startUpLog({ root, logPath, level: "normal", pinned: true, out: (s) => lines.push(s), now: () => new Date(clock) })
  t.after(() => { log.stop(); rmSync(root, { recursive: true, force: true }) })
  const ev = (type: string, data: Record<string, unknown>, at = ts) => JSON.stringify({ ts: at, type, data }) + "\n"
  const row = (extra: Record<string, unknown>, at = ts) => JSON.stringify({ ts: at, session: "ses_1", role: "builder", ...extra }) + "\n"
  appendFileSync(logPath, ev("filed", { id: "T-1", kind: "task", title: "Retry" }))
  appendFileSync(activity, row({ type: "start", model: "openai/gpt" }))
  await waitFor(lines, "▶ started · openai/gpt")
  appendFileSync(activity, row({ type: "claim", card: "T-1", step: "builder.build" }))
  await waitFor(lines, "▶ T-1 “Retry” · builder.build · openai/gpt")
  appendFileSync(activity, row({ type: "tool", tool: "read", target: "a.ts" }, "2026-12-12T10:00:01.000Z") + row({ type: "tool", tool: "edit", target: "a.ts" }, "2026-12-12T10:00:02.000Z") + row({ type: "tool", tool: "edit", target: "a.ts" }, "2026-12-12T10:00:03.000Z"))
  clock = Date.parse("2026-12-12T10:00:09.000Z")
  appendFileSync(logPath, ev("heartbeat", {}))
  await waitFor(lines, "read a.ts · edit a.ts (2)")
  appendFileSync(activity, row({ type: "end", outcome: "advanced", steps: 2, duration_ms: 5000 }))
  await waitFor(lines, "✓ T-1 advanced in 5s · 2 steps")
  appendFileSync(logPath, ev("advanced", { id: "T-1", phase: "queued", reason: "again", loops: 1 }))
  await waitFor(lines, "↩ T-1 sent back to builder")
  appendFileSync(logPath, ev("advanced", { id: "T-2", phase: "queued" }))
  await delay(50)
  assert.equal(lines.some((s) => s.includes("T-2")), false)
  assert.equal(lines.some((s) => /\bpulse\b/.test(s)), false)
  clock += 60_000
  appendFileSync(logPath, ev("heartbeat", { n: 1 }, "2026-12-12T10:01:09.000Z"))
  await waitFor(lines, "0 running · 0 need you · 1 queued · 0 sessions today")
  assert.equal(lines.some((s) => /\bpulse\b/.test(s)), false)

  const quiet: string[] = []
  const q = startUpLog({ root, logPath, level: "quiet", pinned: true, out: (s) => quiet.push(s), now: () => new Date(clock) })
  t.after(() => q.stop())
  appendFileSync(logPath, ev("filed", { id: "T-9", kind: "task", title: "Hidden" }))
  appendFileSync(logPath, ev("runner_stopped", { role: "builder", outcome: "failed", cause: { kind: "auth", message: "nope" } }))
  await waitFor(quiet, "✗ builder failed: auth nope")
  assert.equal(quiet.some((s) => s.includes("T-9")), false)
})

test("tail filters by role, card and session and prints raw ndjson", () => {
  const journal = { ts, type: "filed", data: { id: "T-1", kind: "task", title: "Retry", role: "planner" } } as BoardEvent
  const other = { ts, type: "claimed", data: { id: "T-2", lease: { role: "builder", session: "ses_2" } } } as BoardEvent
  const tool = { ts, session: "ses_1", role: "builder", type: "tool", tool: "read", target: "a.ts", card: "T-1" }
  const items = [journal, other, tool]
  const card = renderTail(items, { level: "normal", card: "T-1" })
  assert.equal(card.length, 2)
  assert.match(card[0]!, /T-1/)
  assert.match(card[1]!, /read a.ts/)
  assert.deepEqual(renderTail(items, { level: "verbose", role: "builder" }).map((s) => s.includes("builder") || s.includes("read")), [true, true])
  const json = renderTail(items, { level: "quiet", json: true, session: "ses_1" })
  assert.equal(json.length, 1)
  assert.equal(JSON.parse(json[0]!).tool, "read")
  assert.equal(renderTail(items, { level: "normal", session: "ses_2" }).some((s) => s.includes("pulse")), false)
})

test("tail groups tool activity within 5s and keeps one stop line", () => {
  const tool = (at: string, name: string, target: string, session = "ses_1") =>
    ({ ts: at, session, role: "builder", type: "tool", tool: name, target, card: "T-1" })
  const grouped = renderTail([
    tool("2026-12-12T10:00:01.000Z", "read", "a.ts"),
    tool("2026-12-12T10:00:01.500Z", "read", "b.ts", "ses_2"),
    tool("2026-12-12T10:00:02.000Z", "edit", "a.ts"),
    tool("2026-12-12T10:00:03.000Z", "edit", "a.ts"),
    tool("2026-12-12T10:00:08.001Z", "bash", "npm test"),
  ], { level: "normal" })
  assert.deepEqual(grouped, [
    "10:00:03  builder  read a.ts · edit a.ts (2)",
    "10:00:01  builder  read b.ts",
    "10:00:08  builder  bash npm test",
  ])
  const exact = renderTail([
    tool("2026-12-12T10:00:00.000Z", "read", "a.ts"),
    tool("2026-12-12T10:00:05.000Z", "edit", "a.ts"),
  ], { level: "normal" })
  assert.deepEqual(exact, ["10:00:05  builder  read a.ts · edit a.ts"])
  const verbose = renderTail([
    tool("2026-12-12T10:00:01.000Z", "read", "a.ts"),
    tool("2026-12-12T10:00:02.000Z", "edit", "a.ts"),
  ], { level: "verbose" })
  assert.equal(verbose.length, 2)
  const stopped = {
    ts: "2026-12-12T10:00:10.000Z", type: "runner_stopped",
    data: { role: "builder", session: "ses_1", outcome: "failed", reason: "ended", cause: { kind: "auth", message: "nope" } },
  } as BoardEvent
  const end = { ts: "2026-12-12T10:00:10.000Z", session: "ses_1", role: "builder", type: "end", outcome: "failed", steps: 2, duration_ms: 5000, card: "T-1" }
  const lines = renderTail([end, stopped], { level: "normal" })
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /✗ builder failed: auth nope/)
  assert.equal(lines[0]!.includes("✓"), false)
})

test("tail follow keeps grouping and claim titles across batches", () => {
  const tool = (at: string, name: string, target: string) =>
    ({ ts: at, session: "ses_1", role: "builder", type: "tool", tool: name, target, card: "T-1" })
  const filed = { ts: "2026-12-12T10:00:00.000Z", type: "filed", data: { id: "T-1", kind: "task", title: "Retry", by: { role: "owner" } } } as BoardEvent
  const claim = { ts: "2026-12-12T10:00:04.000Z", session: "ses_1", role: "builder", type: "claim", card: "T-1", step: "builder.build" }
  const all = [
    filed,
    tool("2026-12-12T10:00:01.000Z", "read", "a.ts"),
    tool("2026-12-12T10:00:02.000Z", "edit", "a.ts"),
    tool("2026-12-12T10:00:03.000Z", "edit", "a.ts"),
    claim,
  ]
  const once = renderTail(all, { level: "normal" })
  const state = tailState()
  const split = [
    ...renderTail(all.slice(0, 2), { level: "normal", state }),
    ...renderTail(all.slice(2), { level: "normal", state }),
  ]
  assert.deepEqual(split, once)
})

test("observability config is validated and hot-reloaded", async (t) => {
  const dir = tmp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "config.yaml"), "lease_minutes: 40\n")
  assert.deepEqual(loadConfig(dir).observability, { terminal: "normal", show: ["sessions", "tools", "flow", "config"], keep_days: 14, log_file: "" })
  writeFileSync(join(dir, "config.yaml"), "observability:\n  terminal: quiet\n  show: [text]\n  keep_days: 3\n  log_file: up.ndjson\n")
  assert.deepEqual(loadConfig(dir).observability, { terminal: "quiet", show: ["text"], keep_days: 3, log_file: "up.ndjson" })
  for (const body of ["observability: []\n", "observability:\n  terminal: loud\n", "observability:\n  show: [nope]\n", "observability:\n  keep_days: -1\n", "observability:\n  extra: 1\n"]) {
    writeFileSync(join(dir, "config.yaml"), body)
    assert.throws(() => loadConfig(dir), /observability/)
  }

  const root = tmp()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const board = join(root, ".board")
  mkdirSync(board, { recursive: true })
  const cfg = join(board, "config.yaml")
  writeFileSync(cfg, "observability:\n  terminal: normal\n  show: [sessions, tools, flow, config]\n")
  const logPath = join(root, "events.ndjson")
  writeFileSync(logPath, "")
  const lines: string[] = []
  const log = startUpLog({ root, logPath, out: (s) => lines.push(s), now: () => new Date(ts) })
  t.after(() => log.stop())
  const ev = (id: string) => JSON.stringify({ ts, type: "filed", data: { id, kind: "task", title: id } }) + "\n"
  appendFileSync(logPath, ev("T-1"))
  await waitFor(lines, "T-1")
  writeFileSync(cfg, "observability:\n  terminal: quiet\n  show: [sessions]\n")
  await delay(400)
  appendFileSync(logPath, ev("T-2"))
  await delay(80)
  assert.equal(lines.some((s) => s.includes("T-2")), false)
  writeFileSync(cfg, "observability:\n  terminal: normal\n  show: [sessions]\n")
  await delay(400)
  appendFileSync(logPath, ev("T-3"))
  await delay(80)
  assert.equal(lines.some((s) => s.includes("T-3")), false)
  writeFileSync(cfg, "observability:\n  terminal: normal\n  show: [flow]\n")
  await delay(400)
  appendFileSync(logPath, ev("T-4"))
  await waitFor(lines, "T-4")
})

test("log_file appends one ndjson object per shown line", async (t) => {
  const root = tmp()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const board = join(root, ".board")
  mkdirSync(board, { recursive: true })
  writeFileSync(join(board, "config.yaml"), "observability:\n  log_file: logs/up.ndjson\n")
  const logPath = join(root, "events.ndjson")
  writeFileSync(logPath, "")
  const lines: string[] = []
  const log = startUpLog({ root, logPath, level: "normal", pinned: true, out: (s) => lines.push(s), now: () => new Date(ts) })
  t.after(() => log.stop())
  appendFileSync(logPath, JSON.stringify({ ts, type: "filed", data: { id: "T-1", kind: "task", title: "Retry" } }) + "\n")
  await waitFor(lines, "T-1")
  const raw = readFileSync(join(root, "logs", "up.ndjson"), "utf8").trim().split("\n")
  const row = JSON.parse(raw.at(-1)!)
  assert.equal(row.tag, "flow")
  assert.match(row.message, /T-1/)
})

test("tail follow prints the same idle status line as up", async () => {
  const p = tmpProject()
  const ac = new AbortController()
  const lines: string[] = []
  let clock = Date.parse("2026-12-12T10:00:00.000Z")
  try {
    assert.equal(p.cli(["init", p.dir]).code, 0)
    mkdirSync(join(p.dir, ".board", "log"), { recursive: true })
    writeFileSync(p.log, "")
    const done = run(["tail"], p.dir, (s) => lines.push(s), () => {}, () => new Date(clock), ac.signal)
    clock += 60_000
    appendFileSync(p.log, JSON.stringify({ ts: "2026-12-12T10:01:00.000Z", type: "heartbeat", data: {} }) + "\n")
    await waitFor(lines, "0 running · 0 need you · 0 queued · 0 sessions today")
    assert.equal(lines.some((s) => s.includes("pulse")), false)
    ac.abort()
    assert.equal(await done, 0)
  } finally { ac.abort(); rmSync(p.dir, { recursive: true, force: true }) }
})

test("tail follow dedups by position and still prints a later copy of the same line", async () => {
  const p = tmpProject()
  const ac = new AbortController()
  const lines: string[] = []
  const clock = Date.parse("2026-12-12T10:00:00.000Z")
  const row = JSON.stringify({ ts, type: "filed", data: { id: "T-9", kind: "task", title: "Same" } }) + "\n"
  const copies = () => lines.filter((s) => s.includes("T-9")).length
  try {
    assert.equal(p.cli(["init", p.dir]).code, 0)
    mkdirSync(join(p.dir, ".board", "log"), { recursive: true })
    writeFileSync(p.log, "")
    const done = run(["tail"], p.dir, (s) => lines.push(s), () => {}, () => new Date(clock), ac.signal)
    appendFileSync(p.log, row)
    await waitFor(lines, "T-9")
    assert.equal(copies(), 1)
    appendFileSync(p.log, row)
    for (let i = 0; i < 80 && copies() < 2; i++) await delay(25)
    assert.equal(copies(), 2)
    appendFileSync(p.log, JSON.stringify({ ts, type: "heartbeat", data: { n: 1 } }) + "\n")
    await delay(80)
    assert.equal(copies(), 2)
    ac.abort()
    assert.equal(await done, 0)
  } finally { ac.abort(); rmSync(p.dir, { recursive: true, force: true }) }
})

test("openboard tail --once --json and --card", async () => {
  const p = tmpProject()
  try {
    assert.equal(p.cli(["init", p.dir]).code, 0)
    const board = join(p.dir, ".board")
    mkdirSync(join(board, "state", "activity"), { recursive: true })
    appendFileSync(join(board, "state", "activity", "2026-12-12.ndjson"), JSON.stringify({ ts, session: "ses_9", role: "builder", type: "tool", tool: "read", target: "a.ts", card: "T-1" }) + "\n")
    const out: string[] = []
    const code = await run(["tail", "--once", "--json", "--card", "T-1"], p.dir, (s) => out.push(s))
    assert.equal(code, 0)
    const rows = out.map((s) => JSON.parse(s))
    assert.ok(rows.some((row) => row.type === "tool" && row.card === "T-1"))
    assert.equal(rows.some((row) => row.type === "filed" && row.data?.id && row.data.id !== "T-1"), false)
  } finally { rmSync(p.dir, { recursive: true, force: true }) }
})
