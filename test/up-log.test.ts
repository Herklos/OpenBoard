import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { join } from "node:path"
import { test } from "node:test"
import { formatEvent, repeatedAgentChange } from "../src/tail.ts"
import { waitingLine } from "../src/status.ts"
import { suspensionLine } from "../src/cause.ts"
import type { BoardEvent } from "../src/events.ts"
import { startUpLog } from "../src/up-log.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { tmp, tmpProject } from "./helpers.ts"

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

test("up journal output at info level", async (t) => {
  const root = tmp()
  const logPath = join(root, "events.ndjson")
  writeFileSync(logPath, line("filed", { id: "B-3", kind: "brief", domain: "product", title: "history" }))
  const lines: string[] = []
  const log = startUpLog({
    root, logPath, level: "info", out: (s) => lines.push(s), now: () => new Date(ts),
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
    line("inbox_refused", { id: "K-3", error: { code: "duplicate_link", message: "secret" } }),
    line("chat_message", { text: "secret chat" }),
    line("filed", { id: "T-5", kind: "task", title: "long ".repeat(20) }),
    line("filed", { id: "T-6", kind: "task", title: "torn" }).trimEnd(),
  ].join(""))
  await waitForLine(lines, "T-5")
  const expected = [
    ["up", "server ready · runner on (enabled)"],
    ["handoff", "B-3 (brief, Product) → E-1 (epic, Projects)"],
    ["flow", "filed T-4 task “Add retry” by owner"],
    ["runner", "✗ builder timed out: no activity for 120s"],
    ["runner", "✗ builder hit the 30 step limit"],
    ["runner", "✗ builder failed: auth Authorization: [redacted]"],
    ["runner", `✗ ${failedLine}`],
    ["runner", "builder suspended until 10:00 UTC: quota slow down"],
    ["runner", "runner refused: auth Bearer [redacted]"],
    ["runner", "builder model mismatch: configured model differs"],
    ["flow", "E-1 · approval needed from you"],
    ["flow", "T-4 · held: needs review"],
    ["flow", "E-1 decided via form"],
    ["inbox", "approve E-1 via web"],
    ["inbox", "rejected K-3: duplicate_link"],
    ["flow", `filed T-5 task “${"long ".repeat(20)}” by owner`],
  ]
  const stamp = (iso: string) => new Date(iso).toTimeString().slice(0, 8)
  assert.deepEqual(lines.filter((s) => !/  (status|tick:)/.test(s)), expected.map(([tag, message]) =>
    `${stamp(message!.includes("3m12s") ? "2026-12-12T10:03:12.000Z" : ts)}  ${tag!.padEnd(8)}  ${message}`))
  assert.ok(lines.every((s) => s.length <= 200 && !/secret|[\x00-\x1f]/.test(s)))
  appendFileSync(logPath, "\n")
  await waitForLine(lines, "T-6")
  assert.equal(lines.filter((s) => s.includes("T-6")).length, 1)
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
  const failedReload: string[][] = []
  log.stop()
  const again = startUpLog({
    root, logPath, level: "info", out: (s) => lines.push(s), now: () => new Date("2026-12-12T10:05:00.000Z"),
    reloadModels(changed) { failedReload.push(changed); return false },
  })
  t.after(() => again.stop())
  appendFileSync(logPath, event("2026-12-12T10:05:00.000Z", { files: ["reviewer.md"], models: ["reviewer"] }))
  await waitForLine(lines, "run opencode reload or restart openboard up if a model changed")
  assert.equal(failedReload.length, 1)
  assert.equal(lines.filter((s) => s.includes("reloaded opencode")).length, 0)
  assert.equal(repeatedAgentChange(undefined, ["builder.md"], 1_000).skip, false)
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
  const loginLine = suspensionLine("planner", 0, "2026-12-12T18:50:00.000Z", cause)
  assert.doesNotMatch(loginLine, /after 0 failures/)
  assert.match(loginLine, /login expired or invalid: run `openboard login xai`/)
})

const t0 = "2026-12-12T10:00:00.000Z"
const t1 = "2026-12-12T10:00:01.000Z"
const t2 = "2026-12-12T10:00:02.000Z"
const t3 = "2026-12-12T10:00:03.000Z"
const t4 = "2026-12-12T10:00:04.000Z"

function tailHarness(t: { after(fn: () => void): void }, level: "normal" | "verbose" = "normal") {
  const root = tmp()
  const logPath = join(root, "events.ndjson")
  const activityDir = join(root, ".board", "state", "activity")
  mkdirSync(activityDir, { recursive: true })
  const activity = join(activityDir, "2026-12-12.ndjson")
  writeFileSync(logPath, "")
  writeFileSync(activity, "")
  const lines: string[] = []
  const log = startUpLog({
    root, logPath, level, pinned: true, out: (s) => lines.push(s), now: () => new Date(t0),
  })
  t.after(() => { log.stop(); rmSync(root, { recursive: true, force: true }) })
  const shown = () => lines.filter((s) => !/  (status|tick:)/.test(s))
  return { logPath, activity, lines, shown }
}

const journal = (seq: number, at: string, type: string, data: Record<string, unknown>) =>
  JSON.stringify({ seq, ts: at, type, data }) + "\n"
const activityRow = (at: string, session: string, extra: Record<string, unknown>) =>
  JSON.stringify({ ts: at, session, role: "builder", ...extra }) + "\n"

test("terminal merge prints interleaved journal and activity in timestamp order, journal first on ties", async (t) => {
  const h = tailHarness(t)
  appendFileSync(h.logPath, [
    journal(8, t4, "held", { id: "T-9", phase: "held", reason: "later" }),
    journal(4, t2, "filed", { id: "T-1", kind: "task", title: "Work" }),
    journal(1, t0, "server_started", { runner: "on" }),
    journal(3, t4, "filed", { id: "T-9", kind: "task", title: "Tie" }),
  ].join(""))
  appendFileSync(h.activity, [
    activityRow(t4, "ses_g", { type: "start", model: "gamma" }),
    activityRow(t1, "ses_a", { type: "start", model: "alpha" }),
    activityRow(t1, "ses_b", { type: "start", model: "beta" }),
  ].join(""))
  await waitForLine(h.lines, "gamma")
  const parts = [
    "server ready · runner on",
    "▶ started · alpha",
    "▶ started · beta",
    "filed T-1 task “Work” by owner",
    "filed T-9 task “Tie” by owner",
    "T-9 · held: later",
    "▶ started · gamma",
  ]
  const shown = h.shown()
  assert.equal(shown.length, parts.length, shown.join("\n"))
  for (const [i, part] of parts.entries()) assert.ok(shown[i]!.includes(part), shown.join("\n"))
})

test("a session that hits the step limit without advancing prints that outcome once", async (t) => {
  const h = tailHarness(t)
  appendFileSync(h.logPath, journal(1, t2, "runner_stopped", {
    role: "builder", session: "ses_lim", reason: "step_limit", limit: 30, outcome: "limit",
  }))
  appendFileSync(h.activity, activityRow(t1, "ses_lim", { type: "end", outcome: "limit", steps: 30, duration_ms: 1000 }))
  await waitForLine(h.lines, "step limit")
  await delay(80)
  const outcomes = h.shown().filter((s) => s.includes("ses_lim") || s.includes("step limit") || s.includes("✓") || s.includes("✗"))
  assert.equal(outcomes.length, 1, outcomes.join("\n"))
  assert.match(outcomes[0]!, /hit the 30 step limit/)
})

test("a session that advances prints no separate failure outcome", async (t) => {
  const h = tailHarness(t)
  appendFileSync(h.logPath, [
    journal(1, t1, "runner_stopped", {
      role: "builder", session: "ses_ok", outcome: "failed", reason: "ended",
      cause: { kind: "auth", message: "nope" },
    }),
    journal(2, t3, "runner_stopped", {
      role: "reviewer", session: "ses_other", outcome: "failed", reason: "ended",
      cause: { kind: "auth", message: "other" },
    }),
  ].join(""))
  appendFileSync(h.activity, activityRow(t2, "ses_ok", { type: "end", outcome: "advanced", steps: 2, duration_ms: 5000 }))
  await waitForLine(h.lines, "✓")
  await waitForLine(h.lines, "reviewer failed")
  await delay(80)
  const shown = h.shown()
  assert.equal(shown.filter((s) => s.includes("✓") && s.includes("advanced")).length, 1)
  assert.equal(shown.some((s) => s.includes("builder failed")), false)
  assert.equal(shown.filter((s) => s.includes("reviewer failed")).length, 1)
})

test("a tool line discovered after its session end was printed is suppressed", async (t) => {
  const h = tailHarness(t, "verbose")
  appendFileSync(h.activity, activityRow(t2, "ses_prior", { type: "end", outcome: "advanced", steps: 1, duration_ms: 1000 }))
  await waitForLine(h.lines, "advanced")
  appendFileSync(h.activity, activityRow(t1, "ses_prior", { type: "tool", tool: "read", target: "late.ts" }))
  appendFileSync(h.logPath, journal(1, t3, "filed", { id: "T-8", kind: "task", title: "Marker" }))
  await waitForLine(h.lines, "filed T-8")
  await delay(80)
  assert.equal(h.shown().some((s) => s.includes("late.ts")), false)
})
