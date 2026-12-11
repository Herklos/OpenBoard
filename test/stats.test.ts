import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { EventLog, type BoardEvent } from "../src/events.ts"
import { PARALLEL_KEYS, ROLE_KEYS, STATS_KEYS, TASK_KEYS, boardStats, formatStats } from "../src/stats.ts"
import { tmpProject } from "./helpers.ts"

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
  const roles = stats.roles as Record<string, { sessions: number; occupied: number; idle: number; limit: number; failures: Record<string, number> }>
  assert.deepEqual(Object.keys(roles.builder!), [...ROLE_KEYS])
  assert.deepEqual(roles.builder, { sessions: 2, occupied: 1, idle: 0, limit: 0, failures: {} })
  assert.deepEqual(roles.reviewer, { sessions: 1, occupied: 0.3, idle: 0, limit: 0, failures: {} })
  assert.deepEqual(roles.planner, { sessions: 1, occupied: 0.025, idle: 0, limit: 0, failures: { quota: 1 } })
  const again = JSON.parse(JSON.stringify(stats))
  assert.deepEqual(again, stats)
  assert.match(formatStats(stats), /n\/a \(no claim\)/)
  const doc = readFileSync(new URL("../docs/STATS.md", import.meta.url), "utf8")
  for (const key of [...STATS_KEYS, ...TASK_KEYS, ...ROLE_KEYS, ...PARALLEL_KEYS]) assert.ok(doc.includes(key), key)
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
