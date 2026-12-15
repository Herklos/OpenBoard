import assert from "node:assert/strict"
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "../src/config.ts"
import test from "node:test"
import { EventLog, type BoardEvent } from "../src/events.ts"
import { localTime } from "../src/clock.ts"
import { projectionFacts, statusData, statusText } from "../src/status.ts"
import { PARALLEL_KEYS, ROLE_KEYS, STATS_KEYS, TASK_KEYS, boardStats, formatStats, partialUsageText, recordUsage, todayUsage, usageStopReport, type RoleStats } from "../src/stats.ts"
import { viewsFromBoard } from "../src/views.ts"
import { Board } from "../src/store.ts"
import { tmp, tmpProject } from "./helpers.ts"

const T0 = Date.parse("2026-06-01T00:00:00.000Z")
const MIN = 60_000
const at = (min: number) => new Date(T0 + min * MIN).toISOString()
const verifiers = new Set(["reviewer"])

function ev(seq: number, min: number, type: string, data: Record<string, unknown>): BoardEvent {
  return { seq, ts: at(min), type, data, prev: "", hash: "" }
}

/** 3 finished tasks. Two builder sessions overlap from minute 10 to 30. T-1 waits on a person for 10 minutes. T-3 is never claimed. */
function journal(): BoardEvent[] {
  return [
    ev(1, 0, "runner_started", { role: "builder", session: "s1" }),
    ev(2, 0, "runner_started", { role: "planner", session: "sp" }),
    ev(3, 0, "filed", { id: "T-1", kind: "task" }),
    ev(4, 0, "filed", { id: "T-3", kind: "task" }),
    ev(5, 1, "runner_stopped", { role: "planner", session: "sp", outcome: "failed", cause: { kind: "quota", message: "later" } }),
    ev(6, 1, "filed", { id: "D-1", kind: "decision" }),
    ev(7, 1, "filed", { id: "D-2", kind: "decision" }),
    ev(8, 2, "held", { id: "D-1", phase: "held" }),
    ev(9, 2, "held", { id: "D-2", phase: "held" }),
    ev(10, 3, "requeued", { id: "D-2" }),
    ev(11, 5, "claimed", { id: "T-1", lease: { role: "builder", session: "s1" } }),
    ev(12, 10, "filed", { id: "T-2", kind: "task" }),
    ev(13, 10, "runner_started", { role: "builder", session: "s2" }),
    ev(14, 12, "claimed", { id: "T-2", lease: { role: "builder", session: "s2" } }),
    ev(15, 20, "advanced", { id: "T-1", phase: "queued", last: { role: "builder" } }),
    ev(16, 20, "advanced", { id: "T-1", phase: "awaiting_approval", pending: { gate: true } }),
    ev(17, 22, "advanced", { id: "T-2", phase: "queued", last: { role: "builder" } }),
    ev(18, 28, "runner_started", { role: "reviewer", session: "sr" }),
    ev(19, 28, "claimed", { id: "T-2", lease: { role: "reviewer", session: "sr" } }),
    ev(20, 30, "advanced", { id: "T-1", phase: "queued" }),
    ev(21, 30, "runner_stopped", { role: "builder", session: "s1", outcome: "advanced" }),
    ev(22, 32, "advanced", { id: "T-2", phase: "done", status: "done" }),
    ev(23, 35, "claimed", { id: "T-1", lease: { role: "reviewer", session: "sr" } }),
    ev(24, 40, "advanced", { id: "T-1", phase: "done", status: "done" }),
    ev(25, 40, "advanced", { id: "T-3", phase: "done", status: "done" }),
    ev(26, 40, "runner_stopped", { role: "builder", session: "s2", outcome: "advanced" }),
    ev(27, 40, "runner_stopped", { role: "reviewer", session: "sr", outcome: "advanced" }),
  ]
}

test("two overlapping builders, exact task durations, and human wait kept out of machine time", () => {
  const stats = boardStats(journal(), { verifiers })
  assert.deepEqual(Object.keys(stats), [...STATS_KEYS])
  assert.deepEqual(stats.tasks.map((task) => task.id), ["T-2", "T-1", "T-3"])
  const t1 = stats.tasks[1]!
  const t2 = stats.tasks[0]!
  const t3 = stats.tasks[2]!
  assert.deepEqual(Object.keys(t1), [...TASK_KEYS])
  assert.equal(t1.waitMs, 5 * MIN)
  assert.equal(t1.buildMs, 15 * MIN)
  assert.equal(t1.reviewWaitMs, 5 * MIN)
  assert.equal(t1.reviewMs, 5 * MIN)
  assert.equal(t1.humanMs, 10 * MIN)
  assert.equal(t1.totalMs, 30 * MIN)
  assert.equal(t2.waitMs, 2 * MIN)
  assert.equal(t2.buildMs, 10 * MIN)
  assert.equal(t2.reviewWaitMs, 6 * MIN)
  assert.equal(t2.reviewMs, 4 * MIN)
  assert.equal(t2.humanMs, 0)
  assert.equal(t2.totalMs, 22 * MIN)
  assert.equal(t3.waitMs, "n/a (no claim)")
  assert.equal(t3.buildMs, "n/a (no claim)")
  assert.equal(t3.reviewWaitMs, "n/a (no claim)")
  assert.equal(t3.reviewMs, "n/a (no claim)")
  assert.equal(t3.totalMs, "n/a (no claim)")
  assert.equal(t3.humanMs, 0)
  assert.equal(stats.tasksPerHour, 4.5)
  assert.equal(stats.held, 1)
  assert.equal(stats.requeued, 1)
  assert.equal(typeof stats.parallelism, "object")
  const parallel = stats.parallelism as Record<string, { max: number; average: number }>
  assert.deepEqual(Object.keys(parallel.builder!), [...PARALLEL_KEYS])
  assert.deepEqual(parallel.builder, { max: 2, average: 1.5 })
  assert.deepEqual(parallel.reviewer, { max: 1, average: 0.3 })
  assert.equal(typeof stats.roles, "object")
  const roles = stats.roles as Record<string, RoleStats>
  assert.deepEqual(Object.keys(roles.builder!), [...ROLE_KEYS])
  assert.deepEqual(roles.builder, { sessions: 2, occupied: 1, idle: 0, limit: 0, failures: {}, rejections: 0, cycleMs: 12.5 * MIN })
  assert.deepEqual(roles.reviewer, { sessions: 1, occupied: 0.3, idle: 0, limit: 0, failures: {}, rejections: 0, cycleMs: 4.5 * MIN })
  assert.deepEqual(roles.planner, { sessions: 1, occupied: 0.025, idle: 0, limit: 0, failures: { quota: 1 }, rejections: 0, cycleMs: "n/a (no leases)" })
  const again = JSON.parse(JSON.stringify(stats))
  assert.deepEqual(again, stats)
  assert.match(formatStats(stats), /n\/a \(no claim\)/)
  assert.match(formatStats(stats), /reviewer: 1 session, occupied/)
  assert.match(formatStats(stats), /builder: 2 sessions, occupied/)
  assert.match(formatStats(stats), /finished: 3/)
  const doc = readFileSync(new URL("../docs/STATS.md", import.meta.url), "utf8")
  for (const key of [...STATS_KEYS, ...TASK_KEYS, ...ROLE_KEYS, ...PARALLEL_KEYS]) assert.ok(doc.includes(key), key)
})

test("owner filings and approval closures are counted by kind within inclusive bounds", () => {
  const owner = { role: "owner" }
  const events = [
    ev(1, 0, "filed", { id: "D-1", kind: "decision", by: owner }),
    ev(2, 1, "advanced", { id: "D-1", phase: "awaiting_approval", pending: { gate: true } }),
    ev(3, 2, "advanced", { id: "D-1", phase: "done" }),
    ev(4, 2, "filed", { id: "T-1", kind: "task", by: owner }),
    ev(5, 2, "filed", { id: "T-2", kind: "task", by: owner }),
    ev(6, 2, "filed", { id: "S-1", kind: "spec_row", by: owner, links: [{ type: "depends_on", target: "T-1" }, { type: "depends_on", target: "T-2" }] }),
    ev(7, 3, "filed", { id: "T-3", kind: "task", by: { role: "planner" } }),
    ev(8, 3, "filed", { id: "S-2", kind: "spec_row", handoff: { from: "D-1" } }),
    ev(9, 3, "filed", { id: "I-1", kind: "incident", signal: { source: "runner", signature: "runner/builder/quota" } }),
    ev(10, 4, "advanced", { id: "T-1", phase: "awaiting_approval", pending: { gate: true } }),
    ev(11, 4, "advanced", { id: "T-1", phase: "done", by: "policy" }),
    ev(12, 4, "held", { id: "T-2", phase: "awaiting_approval", pending: { gate: false } }),
    ev(13, 4, "advanced", { id: "T-3", phase: "awaiting_approval", pending: { gate: true } }),
    ev(14, 5, "advanced", { id: "T-2", phase: "queued" }),
    ev(15, 5, "held", { id: "T-3", phase: "held", reason: "rejected: missing evidence" }),
    ev(16, 5, "advanced", { id: "S-1", phase: "awaiting_approval", pending: { gate: true } }),
    ev(17, 6, "advanced", { id: "S-1", phase: "done", by: "policy" }),
    ev(18, 6, "filed", { id: "T-4", kind: "task", by: owner }),
  ]
  const stats = boardStats(events, { since: at(2), until: at(5), verifiers })
  assert.deepEqual(stats.ownerFiled, { spec_row: 1, task: 2 })
  assert.deepEqual(stats.gates, { decision: { owner: 1, policy: 0 }, task: { owner: 1, policy: 1 } })
  assert.deepEqual(Object.keys(stats.ownerFiled), ["spec_row", "task"])
  assert.deepEqual(Object.keys(stats.gates), ["decision", "task"])
  assert.deepEqual(Object.keys(stats).slice(-4), ["roles", "ownerFiled", "gates", "usage"])
  assert.match(formatStats(stats), /ownerFiled:\n  spec_row: 1\n  task: 2\ngates:\n  decision: owner 1, policy 0\n  task: owner 1, policy 1\nusage:\n  n\/a \(no runner_stopped\)/)
})

test("a journal with no claim reports n/a and does not invent runner parallelism", () => {
  const stats = boardStats([
    ev(1, 0, "filed", { id: "T-9", kind: "task" }),
    ev(2, 10, "advanced", { id: "T-9", phase: "done", status: "done" }),
  ], { verifiers })
  assert.equal(stats.tasks.length, 1)
  assert.equal(stats.tasks[0]!.waitMs, "n/a (no claim)")
  assert.equal(stats.tasks[0]!.totalMs, "n/a (no claim)")
  assert.equal(stats.parallelism, "n/a (no runner_started)")
  assert.equal(stats.roles, "n/a (no runner_started)")
  assert.equal(stats.tasksPerHour, 6)
  assert.equal(stats.held, 0)
  assert.equal(stats.requeued, 0)
  assert.deepEqual(stats.ownerFiled, {})
  assert.deepEqual(stats.gates, {})
  const empty = boardStats([], { verifiers })
  assert.deepEqual(empty.ownerFiled, {})
  assert.deepEqual(empty.gates, {})
  assert.match(formatStats(empty), /ownerFiled:\n  none\ngates:\n  none\nusage:\n  n\/a \(no events\)/)
})

test("a session that never stops is n/a, and idle and limit are not failures", () => {
  const stats = boardStats([
    ev(1, 0, "runner_started", { role: "builder", session: "s1" }),
    ev(2, 5, "runner_stopped", { role: "builder", session: "s1", outcome: "idle" }),
    ev(3, 6, "runner_started", { role: "builder", session: "s2" }),
    ev(4, 8, "runner_stopped", { role: "builder", session: "s2", outcome: "limit" }),
    ev(5, 9, "runner_started", { role: "reviewer", session: "open" }),
  ], { verifiers })
  const roles = stats.roles as Record<string, { idle: number; limit: number; failures: Record<string, number>; occupied: string }>
  assert.equal(roles.builder!.idle, 1)
  assert.equal(roles.builder!.limit, 1)
  assert.deepEqual(roles.builder!.failures, {})
  assert.equal(roles.reviewer!.occupied, "n/a (no runner_stopped)")
  assert.equal((stats.parallelism as Record<string, string>).reviewer, "n/a (no runner_stopped)")
})

test("a failed stop with no cause is not counted as zero", () => {
  const stats = boardStats([
    ev(1, 0, "runner_started", { role: "builder", session: "s1" }),
    ev(2, 1, "runner_stopped", { role: "builder", session: "s1", outcome: "failed" }),
  ], { verifiers })
  const roles = stats.roles as Record<string, { failures: Record<string, number> }>
  assert.deepEqual(roles.builder!.failures, { "n/a (cause absent)": 1 })
})

test("--since drops tasks finished earlier and openboard stats does not write the journal", () => {
  const early = boardStats(journal(), { since: at(33), verifiers })
  assert.deepEqual(early.tasks.map((task) => task.id), ["T-1", "T-3"])
  assert.equal(early.tasks[0]!.humanMs, 10 * MIN)
  assert.equal(early.tasks[0]!.totalMs, 30 * MIN)
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const log = EventLog.open(p.log)
  for (const event of journal()) log.append(event.type, event.data, event.ts)
  log.close()
  const before = readFileSync(p.log)
  const run = p.cli(["stats", "--json"])
  assert.equal(run.code, 0, run.out)
  assert.deepEqual(readFileSync(p.log), before)
  const parsed = JSON.parse(run.out)
  assert.equal(parsed.parallelism.builder.max, 2)
  assert.equal(parsed.parallelism.builder.average, 1.5)
  assert.equal(parsed.tasks[1].humanMs, 10 * MIN)
  assert.equal(parsed.tasks[2].waitMs, "n/a (no claim)")
  const text = p.cli(["stats"])
  assert.equal(text.code, 0, text.out)
  assert.match(text.out, /builder: max 2, average 1\.5/)
  const bad = p.cli(["stats", "--since"])
  assert.equal(bad.code, 1)
  const unknown = p.cli(["stats", "--nope"])
  assert.equal(unknown.code, 1)
})

test("verifier roles count rejects without runner sessions and report odd and even lease medians", () => {
  const events = [
    ev(1, 0, "claimed", { id: "T-1", lease: { role: "reviewer" } }),
    ev(2, 8, "advanced", { id: "T-1", phase: "queued", loops: 1, reason: "missing evidence" }),
    ev(3, 8, "claimed", { id: "T-2", lease: { role: "auditor" } }),
    ev(4, 10, "held", { id: "T-2", phase: "failed", loops: 3, reason: "loop_exhausted: missing evidence" }),
    ev(5, 10, "claimed", { id: "T-1", lease: { role: "reviewer" } }),
    ev(6, 12, "released", { id: "T-1" }),
    ev(7, 12, "claimed", { id: "T-3", lease: { role: "auditor" } }),
    ev(8, 18, "held", { id: "T-3", phase: "held", reason: "blocked: offline" }),
    ev(9, 18, "claimed", { id: "T-1", lease: { role: "reviewer" } }),
    ev(10, 22, "advanced", { id: "T-1", phase: "done" }),
    ev(11, 23, "held", { id: "T-4", phase: "held", reason: "rejected: owner decision" }),
    ev(12, 24, "claimed", { id: "T-5", lease: { role: "reviewer" } }),
    ev(13, 30, "lease_expired", { id: "T-5" }),
    ev(14, 31, "held", { id: "T-5", phase: "held" }),
    ev(15, 32, "claimed", { id: "T-6", lease: { role: "reviewer" } }),
    ev(16, 33, "advanced", { id: "T-6", phase: "queued", loops: 1, reason: "missing evidence" }),
  ]
  const stats = boardStats(events, { since: at(1), until: at(23), verifiers: new Set(["reviewer", "auditor"]) })
  assert.equal(stats.parallelism, "n/a (no runner_started)")
  assert.equal(typeof stats.roles, "object")
  assert.equal(stats.roles["reviewer"]?.sessions, 0)
  assert.equal(stats.roles["reviewer"]?.rejections, 1)
  assert.equal(stats.roles["reviewer"]?.cycleMs, 4 * MIN)
  assert.equal(stats.roles["auditor"]?.rejections, 1)
  assert.equal(stats.roles["auditor"]?.cycleMs, 4 * MIN)
  assert.match(formatStats(stats), /auditor: .*rejections 1, cycleMs 240000/)
  const all = boardStats(events, { verifiers })
  assert.equal(typeof all.roles, "object")
  assert.equal(all.roles["reviewer"]?.rejections, 2)
  assert.equal(all.roles["reviewer"]?.cycleMs, 3 * MIN)
})

test("--until includes the upper endpoint and cuts later events", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const log = EventLog.open(p.log)
  for (const event of journal()) log.append(event.type, event.data, event.ts)
  log.append("requeued", { id: "D-1" }, at(41))
  log.append("runner_stopped", { role: "reviewer", session: "late", outcome: "failed" }, at(42))
  log.append("runner_started", { role: "reviewer", session: "later" }, at(43))
  log.close()
  const run = p.cli(["stats", "--json", "--since", at(3), "--until", at(32)])
  assert.equal(run.code, 0, run.out)
  const parsed = JSON.parse(run.out)
  assert.deepEqual(parsed.window, { since: at(3), until: at(32) })
  assert.deepEqual(parsed.tasks.map((task: { id: string }) => task.id), ["T-2"])
  assert.equal(parsed.held, 1)
  assert.equal(parsed.requeued, 1)
  assert.equal(parsed.roles.builder.occupied, 1)
  assert.equal(parsed.roles.reviewer.occupied, 0.137931)
  assert.deepEqual(parsed.parallelism, {
    builder: { max: 2, average: 1.689655 },
    reviewer: { max: 1, average: 0.137931 },
  })
  assert.equal(parsed.roles.reviewer.cycleMs, 4 * MIN)
  assert.deepEqual(parsed.roles.reviewer.failures, {})
  const point = p.cli(["stats", "--json", "--since", at(32), "--until", at(32)])
  assert.equal(point.code, 0, point.out)
  assert.equal(JSON.parse(point.out).roles.reviewer.cycleMs, 4 * MIN)
})

test("usage totals by role, model and provider, and a session without usage is not zero", () => {
  const tokens = (input: number, output: number, reasoning: number, cache_read: number) => ({ input, output, reasoning, cache_read })
  const events = [
    ev(1, 1, "runner_started", { role: "builder", session: "s1" }),
    ev(2, 2, "runner_stopped", { role: "builder", session: "s1", outcome: "advanced", model: "anthropic/claude", diag: { model: "anthropic/claude", tokens: tokens(700_000, 20_000, 5_000, 0), cost: 1.25 } }),
    ev(3, 3, "runner_started", { role: "builder", session: "s2" }),
    ev(4, 4, "runner_stopped", { role: "builder", session: "s2", outcome: "advanced", model: "openai/gpt-5", diag: { model: "openai/gpt-5", tokens: tokens(25_000, 0, 0, 0), cost: 0.25 } }),
    ev(5, 5, "runner_started", { role: "reviewer", session: "s3" }),
    ev(6, 6, "runner_stopped", { role: "reviewer", session: "s3", outcome: "idle" }),
    ev(7, 7, "runner_started", { role: "builder", session: "late" }),
    ev(8, 50, "runner_stopped", { role: "builder", session: "late", outcome: "advanced", model: "anthropic/haiku", diag: { tokens: tokens(9_000_000, 0, 0, 0), cost: 9 } }),
    ev(9, 0, "runner_started", { role: "planner", session: "early" }),
    ev(10, 0, "runner_stopped", { role: "planner", session: "early", outcome: "advanced", model: "anthropic/old", diag: { tokens: tokens(9, 0, 0, 0), cost: 9 } }),
  ]
  const stats = boardStats(events, { since: at(1), until: at(10), verifiers })
  assert.equal(typeof stats.usage, "object")
  const usage = stats.usage as { byRole: Record<string, Record<string, unknown>>; byModel: Record<string, Record<string, unknown>>; byProvider: Record<string, Record<string, unknown>> }
  assert.deepEqual(Object.keys(usage).sort(), ["byModel", "byProvider", "byRole", "total"])
  assert.deepEqual(usage.byRole.builder, { sessions: 2, input: 725_000, output: 20_000, reasoning: 5_000, cacheRead: 0, total: 750_000, cost: 1.5 })
  assert.deepEqual(usage.byRole.reviewer, { sessions: 1, input: "n/a (not reported)", output: "n/a (not reported)", reasoning: "n/a (not reported)", cacheRead: "n/a (not reported)", total: "n/a (not reported)", cost: "n/a (not reported)" })
  assert.equal(usage.byRole.planner, undefined)
  assert.equal(usage.byModel["anthropic/claude"]!.input, 700_000)
  assert.equal(usage.byModel["openai/gpt-5"]!.sessions, 1)
  assert.equal(usage.byModel["n/a (not reported)"]!.input, "n/a (not reported)")
  assert.equal(usage.byProvider.anthropic!.sessions, 1)
  assert.equal(usage.byProvider.anthropic!.input, 700_000)
  assert.equal(usage.byProvider.openai!.input, 25_000)
  assert.equal(usage.byProvider["n/a (not reported)"]!.sessions, 1)
  const text = formatStats(stats)
  assert.match(text, /builder: sessions 2, input 725k, output 20k, reasoning 5k, cache read 0, total 750k, cost \$1\.50/)
  assert.match(text, /reviewer: sessions 1, input n\/a \(not reported\)/)
  assert.match(text, /anthropic\/claude: sessions 1/)
  assert.match(text, /provider:\n    anthropic: sessions 1/)
  const json = JSON.parse(JSON.stringify(stats)) as typeof usage & { usage: typeof usage }
  assert.equal(json.usage.byRole.builder!.input, 725_000)
  assert.equal(json.usage.byRole.builder!.cost, 1.5)
  assert.equal(json.usage.byRole.reviewer!.input, "n/a (not reported)")
  const none = boardStats([
    ev(1, 0, "filed", { id: "T-1", kind: "task" }),
    ev(2, 10, "advanced", { id: "T-1", phase: "done", status: "done" }),
  ], { verifiers })
  assert.equal(none.usage, "n/a (no runner_stopped)")
  assert.match(formatStats(none), /usage:\n  n\/a \(no runner_stopped\)/)
  const operating = readFileSync(new URL("../docs/OPERATING.md", import.meta.url), "utf8")
  assert.match(operating, /cache\.read/)
  assert.match(operating, /n\/a \(not reported\)/)
  const doc = readFileSync(new URL("../docs/STATS.md", import.meta.url), "utf8")
  assert.match(doc, /byRole/)
  assert.match(doc, /not reported/)
})

test("stats text and the usage table print cost as dollars and keep the raw number in json", () => {
  const events = [
    ev(1, 1, "runner_stopped", { role: "builder", session: "s1", outcome: "advanced", model: "xai/grok", diag: { cost: 0.1405216, tokens: { input: 1 } } }),
    ev(2, 2, "runner_stopped", { role: "builder", session: "s2", outcome: "advanced", model: "mistral/small", diag: { cost: 0.004, tokens: { input: 1 } } }),
  ]
  const stats = boardStats(events, { since: at(1), until: at(2), verifiers })
  const usage = stats.usage as { byModel: Record<string, { cost: number }> }
  assert.equal(usage.byModel["xai/grok"]!.cost, 0.1405216)
  assert.equal(usage.byModel["mistral/small"]!.cost, 0.004)
  const text = formatStats(stats)
  assert.match(text, /xai\/grok:.*cost \$0\.14/)
  assert.match(text, /mistral\/small:.*cost <\$0\.01/)
  assert.equal(JSON.parse(JSON.stringify(stats)).usage.byModel["xai/grok"].cost, 0.1405216)
})

test("stats text and the stats screen show the window in local time", () => {
  const stats = boardStats(journal(), { since: at(2), until: at(5), verifiers })
  const since = localTime(at(2), true)
  const until = localTime(at(5), true)
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  assert.match(formatStats(stats), new RegExp(`window: since ${escape(since)} until ${escape(until)}`))
  assert.deepEqual(JSON.parse(JSON.stringify(stats)).window, { since: at(2), until: at(5) })
})

test("fixture usage sums the sessions that reported and counts every kind that reached done", () => {
  const events = JSON.parse(readFileSync(new URL("./fixtures/stats-journal.json", import.meta.url), "utf8")) as BoardEvent[]
  const since = "2026-12-08T00:00:00.000Z"
  const until = "2026-12-15T21:30:00.000Z"
  const stats = boardStats(events, { since, until, verifiers: new Set(["reviewer"]) })
  assert.equal(events.filter((event) => event.type === "runner_stopped").length, 20)
  const usage = stats.usage as { total: { total: number; cost: number; missingTokens: number; missingCost: number }; byModel: Record<string, { total: unknown }> }
  assert.deepEqual(
    { total: usage.total.total, cost: usage.total.cost, missingTokens: usage.total.missingTokens, missingCost: usage.total.missingCost },
    { total: 3927386, cost: 2.9775672, missingTokens: 13, missingCost: 13 },
  )
  assert.equal(usage.byModel["n/a (not reported)"]!.total, "n/a (not reported)")
  assert.deepEqual(stats.finished, { count: 3, byKind: { spec_row: 3 }, medianMs: stats.finished.medianMs })
  assert.equal(stats.chart.days.reduce((sum, n) => sum + n, 0), stats.finished.count)
  assert.equal(stats.tasks.length, 0)
  assert.equal(stats.tasksPerHour, 0)
  assert.equal(typeof stats.finished.medianMs, "number")
  assert.match(formatStats(stats), /finished: 3/)
  const usageByCard = recordUsage(events)
  const near = (id: string, cost: number) => assert.ok(Math.abs((usageByCard.get(id)?.cost_usd ?? NaN) - cost) < 1e-6, id)
  near("T-1", 1.858)
  near("T-2", 0.988684)
  near("S-3", 0.1308832)
  const previousZone = process.env.TZ
  process.env.TZ = "UTC"
  try {
    const day = todayUsage([
      ev(1, 0, "runner_stopped", { role: "builder", session: "a", diag: { tokens: { input: 10 }, cost: 1 } }),
      ev(2, 60, "runner_stopped", { role: "builder", session: "b" }),
    ].map((event) => ({ ...event, ts: event.seq === 1 ? "2026-06-02T10:00:00.000Z" : "2026-06-02T11:00:00.000Z" })), new Date("2026-06-02T18:00:00.000Z"))
    assert.equal(day.sessions, 2)
    assert.equal(day.total, 10)
    assert.equal(day.cost, 1)
    assert.equal(day.missingTokens, 1)
    assert.equal(day.missingCost, 1)
    assert.equal(day.input, 10)
  } finally { process.env.TZ = previousZone }
})

test("--until rejects missing, invalid, and reversed bounds even with no events", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  for (const [args, message] of [
    [["--until"], /Usage: openboard stats/],
    [["--until", "invalid"], /stats: --until must be an ISO time/],
    [["--since", at(10), "--until", at(9)], /stats: --until must not be before --since/],
  ] as const) {
    const run = p.cli(["stats", ...args])
    assert.equal(run.code, 1, run.out)
    assert.match(run.out, message)
  }
})

test("usage config is optional and validates both warning thresholds", () => {
  const dir = tmp()
  const path = join(dir, "config.yaml")
  assert.equal(loadConfig(dir).usage, undefined)
  writeFileSync(path, "usage: { warn: { tokens: 2000000, cost: 5 } }")
  assert.deepEqual(loadConfig(dir).usage, { warn: { tokens: 2_000_000, cost: 5 } })
  writeFileSync(path, "usage: { warn: { cost: 0.5 } }")
  assert.deepEqual(loadConfig(dir).usage, { warn: { cost: 0.5 } })
  writeFileSync(path, "usage: { stop: { tokens: 1000, cost: 2 } }")
  assert.deepEqual(loadConfig(dir).usage, { warn: {}, stop: { tokens: 1000, cost: 2 } })
  writeFileSync(path, "usage: { stop: { cost: 0.25 } }")
  assert.deepEqual(loadConfig(dir).usage, { warn: {}, stop: { cost: 0.25 } })
  for (const [yaml, field] of [
    ["usage: []", "usage"],
    ["usage: { extra: 1 }", "usage.extra"],
    ["usage: { warn: null }", "usage.warn"],
    ["usage: { warn: { extra: 1 } }", "usage.warn.extra"],
    ["usage: { warn: { tokens: 0 } }", "usage.warn.tokens"],
    ["usage: { warn: { cost: -1 } }", "usage.warn.cost"],
    ["usage: { warn: { cost: '5' } }", "usage.warn.cost"],
    ["usage: { warn: { cost: .inf } }", "usage.warn.cost"],
    ["usage: { stop: null }", "usage.stop"],
    ["usage: { stop: { extra: 1 } }", "usage.stop.extra"],
    ["usage: { stop: { tokens: 0 } }", "usage.stop.tokens"],
    ["usage: { stop: { cost: -1 } }", "usage.stop.cost"],
    ["usage: { stop: { cost: '5' } }", "usage.stop.cost"],
  ]) {
    writeFileSync(path, yaml!)
    assert.throws(() => loadConfig(dir), (error: Error) => error.message.includes(field!))
  }
})

test("usage warnings compare all roles on the local day and skip unknown cost", async () => {
  const stats = await import("../src/stats.ts")
  const previousZone = process.env.TZ
  process.env.TZ = "Europe/Paris"
  try {
    const day = new Date("2026-06-02T00:30:00+02:00")
    const next = new Date("2026-06-03T00:00:00+02:00")
    const warn = { tokens: 2_000_000, cost: 5 }
    const stop = (seq: number, ts: string, role: string, input: number, cost?: number) => ({
      ...ev(seq, 0, "runner_stopped", { role, session: `s${seq}`, diag: { tokens: { input }, cost } }), ts,
    })
    const events = [
      stop(1, "2026-06-01T23:59:59+02:00", "builder", 3_000_000, 10),
      stop(2, "2026-06-02T00:00:00+02:00", "builder", 1_900_000, 4),
    ]
    assert.deepEqual(stats.usageWarnings(events, warn, day), [])
    events.push(stop(3, day.toISOString(), "reviewer", 100_000, 1))
    assert.deepEqual(stats.usageWarnings(events, warn, day), [])
    events.push(stop(4, day.toISOString(), "reviewer", 100_000, 0.2))
    const tokens = { key: "tokens", text: "Usage today: 2.1M tokens (warn at 2M)" }
    assert.deepEqual(stats.usageWarnings(events, warn, day), [
      tokens, { key: "cost", text: "Usage today: $5.20 (warn at $5)" },
    ])
    assert.deepEqual(stats.usageWarnings(events, warn, next), [])
    events.push(stop(5, day.toISOString(), "builder", 0))
    const partialDay = stats.todayUsage(events, day)
    assert.equal(partialDay.cost, 5.2)
    assert.equal(partialDay.missingCost, 1)
    assert.deepEqual(stats.usageWarnings(events, warn, day), [
      tokens, { key: "cost", text: "Usage today: $5.20 (warn at $5)" },
    ])
  } finally { process.env.TZ = previousZone }
})

test("usage stop reaches a threshold, ignores n/a, and clears on resume or a higher limit", () => {
  const previousZone = process.env.TZ
  process.env.TZ = "Europe/Paris"
  try {
    const day = new Date("2026-06-02T12:00:00+02:00")
    const next = new Date("2026-06-03T00:00:00+02:00")
    const stop = (seq: number, ts: string, data: Record<string, unknown>) => ({ ...ev(seq, 0, "runner_stopped", data), ts })
    const mark = (seq: number, ts: string, type: string, data: Record<string, unknown>) => ({ ...ev(seq, 0, type, data), ts })
    const limits = { tokens: 100, cost: 5 }
    const known = stop(1, "2026-06-02T01:00:00+02:00", { role: "builder", session: "s1", diag: { tokens: { input: 100 }, cost: 5 } })
    const reached = usageStopReport([known], limits, day)
    assert.equal(reached.stopped, true)
    assert.deepEqual(reached.journal, [{ key: "tokens", limit: 100, used: 100 }, { key: "cost", limit: 5, used: 5 }])
    const journaled = [
      known,
      mark(2, "2026-06-02T01:01:00+02:00", "runner_usage_stopped", { key: "tokens", limit: 100, used: 100 }),
      mark(3, "2026-06-02T01:01:01+02:00", "runner_usage_stopped", { key: "cost", limit: 5, used: 5 }),
    ]
    const held = usageStopReport(journaled, limits, day)
    assert.deepEqual(
      { stopped: held.stopped, key: held.key, limit: held.limit, used: held.used, since: held.since },
      { stopped: true, key: "tokens", limit: 100, used: 100, since: "2026-06-02T01:01:00+02:00" },
    )
    assert.deepEqual(held.journal, [])
    const resumed = usageStopReport([
      ...journaled,
      mark(4, "2026-06-02T02:00:00+02:00", "runner_usage_resumed", {}),
    ], limits, day)
    assert.equal(resumed.stopped, false)
    assert.deepEqual(resumed.journal, [])
    const raised = usageStopReport(journaled, { tokens: 150, cost: 9 }, day)
    assert.equal(raised.stopped, false)
    assert.deepEqual(raised.journal, [])
    const otherKey = usageStopReport(journaled, { tokens: 150, cost: 5 }, day)
    assert.equal(otherKey.stopped, true)
    assert.equal(otherKey.key, "cost")
    const crossedAgain = usageStopReport([
      ...journaled,
      mark(4, "2026-06-02T02:00:00+02:00", "runner_usage_resumed", {}),
      stop(5, "2026-06-02T03:00:00+02:00", { role: "builder", session: "s2", diag: { tokens: { input: 80 }, cost: 1 } }),
    ], { tokens: 150 }, day)
    assert.deepEqual(crossedAgain.journal, [{ key: "tokens", limit: 150, used: 180 }])
    assert.equal(usageStopReport(journaled, undefined, day).stopped, false)
    assert.equal(usageStopReport(journaled, limits, next).stopped, false)
    const missing = stop(6, "2026-06-02T04:00:00+02:00", { role: "builder", session: "s3", diag: { cost: 9 } })
    const na = usageStopReport([missing], { tokens: 1 }, day)
    assert.equal(na.stopped, false)
    assert.deepEqual(na.journal, [])
    assert.deepEqual(na.unknown, { tokens: "n/a" })
    const stay = usageStopReport([...journaled, missing], { tokens: 100 }, day)
    assert.equal(stay.stopped, true)
    assert.equal(stay.used, 100)
    assert.equal(stay.unknown, undefined)
    const partial = usageStopReport([
      stop(8, "2026-06-02T06:00:00+02:00", { role: "builder", session: "s5", diag: { tokens: { input: 40_000 } } }),
      stop(9, "2026-06-02T06:01:00+02:00", { role: "builder", session: "s6", diag: { tokens: { input: 62_436 } } }),
      stop(10, "2026-06-02T06:02:00+02:00", { role: "reviewer", session: "s7", diag: {} }),
      stop(11, "2026-06-02T06:03:00+02:00", { role: "reviewer", session: "s8" }),
      stop(12, "2026-06-02T06:04:00+02:00", { role: "planner", session: "s9", diag: { cost: 1 } }),
    ], { tokens: 100_000 }, day)
    assert.equal(partial.stopped, true)
    assert.equal(partial.journal[0]?.used, 102_436)
    const dayUsage = todayUsage([
      stop(8, "2026-06-02T06:00:00+02:00", { role: "builder", session: "s5", diag: { tokens: { input: 40_000 } } }),
      stop(9, "2026-06-02T06:01:00+02:00", { role: "builder", session: "s6", diag: { tokens: { input: 62_436 } } }),
      stop(10, "2026-06-02T06:02:00+02:00", { role: "reviewer", session: "s7", diag: {} }),
      stop(11, "2026-06-02T06:03:00+02:00", { role: "reviewer", session: "s8" }),
      stop(12, "2026-06-02T06:04:00+02:00", { role: "planner", session: "s9", diag: { cost: 1 } }),
    ], day)
    assert.equal(dayUsage.missingTokens, 3)
    assert.equal(partialUsageText(dayUsage), "102,436 tokens, partial: 3 sessions without usage")
    assert.equal(usageStopReport([
      stop(13, "2026-06-02T07:00:00+02:00", { role: "builder", session: "s10", diag: {} }),
      stop(14, "2026-06-02T07:01:00+02:00", { role: "builder", session: "s11" }),
    ], { tokens: 1 }, day).stopped, false)
    assert.equal(usageStopReport([
      stop(7, "2026-06-02T05:00:00+02:00", { role: "builder", session: "s4", diag: { tokens: { input: 10 } } }),
    ], { tokens: 100 }, day).stopped, false)
  } finally { process.env.TZ = previousZone }
})

test("status puts today's usage warning under Needs attention", () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const log = EventLog.open(project.log)
  log.append("runner_stopped", { role: "builder", session: "s", diag: { tokens: { input: 2_100_000 } } }, new Date().toISOString())
  log.close()
  assert.doesNotMatch(project.cli(["status"]).out, /Usage today/)
  appendFileSync(join(project.dir, ".board/config.yaml"), "\nusage: { warn: { tokens: 2000000 } }\n")
  assert.match(project.cli(["status"]).out, /Needs attention:\n- Usage today: 2\.1M tokens \(warn at 2M\)/)
})

test("status and the needs view expose a usage stop, including n/a", () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  appendFileSync(join(project.dir, ".board/config.yaml"), "\nusage: { stop: { tokens: 1000, cost: 2 } }\n")
  const log = EventLog.open(project.log)
  const ts = new Date().toISOString()
  log.append("runner_stopped", { role: "builder", session: "s", diag: { tokens: { input: 1000 } } }, ts)
  log.append("runner_usage_stopped", { key: "tokens", limit: 1000, used: 1000 }, ts)
  log.close()
  const text = project.cli(["status"]).out
  assert.match(text, /Usage stop: tokens reached 1000 \(used 1000\)/)
  assert.match(text, /cost n\/a/)
  const board = Board.openReadOnly(project.log, loadConfig(join(project.dir, ".board")))
  try {
    const facts = projectionFacts(board)
    facts.now = new Date()
    const data = statusData(board, facts)
    assert.equal(data.usageStop?.stopped, true)
    assert.equal(data.usageStop?.key, "tokens")
    assert.equal(data.usageStop?.limit, 1000)
    assert.equal(data.usageStop?.used, 1000)
    assert.equal(data.usageStop?.since, ts)
    assert.deepEqual(data.usageStop?.unknown, { cost: "n/a" })
    assert.match(statusText(data), /openboard runner resume usage/)
    const partialProject = tmpProject()
    assert.equal(partialProject.cli(["init"]).code, 0)
    appendFileSync(join(partialProject.dir, ".board/config.yaml"), "\nusage: { stop: { tokens: 1000 } }\n")
    const partialLog = EventLog.open(partialProject.log)
    const day = new Date().toISOString()
    partialLog.append("runner_stopped", { role: "builder", session: "s1", diag: { tokens: { input: 102_436 } } }, day)
    partialLog.append("runner_stopped", { role: "reviewer", session: "s2", diag: {} }, day)
    partialLog.append("runner_stopped", { role: "planner", session: "s3" }, day)
    partialLog.append("runner_stopped", { role: "reviewer", session: "s4", diag: { cost: 1 } }, day)
    partialLog.close()
    const partialBoard = Board.openReadOnly(partialProject.log, loadConfig(join(partialProject.dir, ".board")))
    try {
      const partialFacts = projectionFacts(partialBoard)
      partialFacts.now = new Date()
      assert.match(statusText(statusData(partialBoard, partialFacts)), /102,436 tokens, partial: 3 sessions without usage/)
      const needs = viewsFromBoard(partialBoard, { now: new Date(), view: "needs" }) as { needs: { usageToday?: string } }
      const agents = viewsFromBoard(partialBoard, { now: new Date(), view: "agents" }) as { agents: { usageToday?: string } }
      assert.equal(needs.needs.usageToday, "102,436 tokens, partial: 3 sessions without usage")
      assert.equal(agents.agents.usageToday, "102,436 tokens, partial: 3 sessions without usage")
    } finally { partialBoard.close() }
    const needs = viewsFromBoard(board, { now: new Date(), view: "needs" }) as { needs: { usageStop?: { stopped: boolean; key?: string } } }
    assert.equal(needs.needs.usageStop?.stopped, true)
    assert.equal(needs.needs.usageStop?.key, "tokens")
  } finally { board.close() }
})
