import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { localTime } from "../src/clock.ts"
import { boardStats } from "../src/stats.ts"
import { renderStats } from "../src/web/stats-html.ts"
import type { BoardEvent } from "../src/events.ts"

const T0 = Date.parse("2026-06-01T00:00:00.000Z")
const MIN = 60_000
const at = (min: number) => new Date(T0 + min * MIN).toISOString()
const verifiers = new Set(["reviewer"])
const screensCss = readFileSync(new URL("../src/web/css/screens.css", import.meta.url), "utf8")

function ev(seq: number, min: number, type: string, data: Record<string, unknown>): BoardEvent {
  return { seq, ts: at(min), type, data, prev: "", hash: "" }
}

function journal(): BoardEvent[] {
  return [
    ev(1, 0, "runner_started", { role: "builder", session: "s1" }),
    ev(2, 0, "filed", { id: "T-1", kind: "task" }),
    ev(3, 0, "filed", { id: "T-3", kind: "task" }),
    ev(4, 2, "held", { id: "D-1", phase: "held" }),
    ev(5, 5, "claimed", { id: "T-1", lease: { role: "builder", session: "s1" } }),
    ev(6, 10, "filed", { id: "T-2", kind: "task" }),
    ev(7, 10, "runner_started", { role: "builder", session: "s2" }),
    ev(8, 12, "claimed", { id: "T-2", lease: { role: "builder", session: "s2" } }),
    ev(9, 20, "advanced", { id: "T-1", phase: "queued", last: { role: "builder" } }),
    ev(10, 20, "advanced", { id: "T-1", phase: "awaiting_approval" }),
    ev(11, 22, "advanced", { id: "T-2", phase: "queued", last: { role: "builder" } }),
    ev(12, 28, "runner_started", { role: "reviewer", session: "sr" }),
    ev(13, 28, "claimed", { id: "T-2", lease: { role: "reviewer", session: "sr" } }),
    ev(14, 30, "advanced", { id: "T-1", phase: "queued" }),
    ev(15, 30, "requeued", { id: "T-9" }),
    ev(16, 32, "advanced", { id: "T-2", phase: "done", status: "done" }),
    ev(17, 35, "claimed", { id: "T-1", lease: { role: "reviewer", session: "sr" } }),
    ev(18, 40, "advanced", { id: "T-1", phase: "done", status: "done" }),
    ev(19, 40, "advanced", { id: "T-3", phase: "done", status: "done" }),
    ev(20, 40, "runner_stopped", { role: "builder", session: "s1", outcome: "advanced", model: "anthropic/claude", diag: { tokens: { input: 10 }, cost: 1.5 } }),
    ev(21, 40, "runner_stopped", { role: "builder", session: "s2", outcome: "advanced", model: "openai/gpt", diag: { tokens: { input: 4 }, cost: 0.25 } }),
    ev(22, 40, "runner_stopped", { role: "reviewer", session: "sr", outcome: "advanced", model: "anthropic/claude", diag: { tokens: { input: 1 }, cost: 0.25 } }),
  ]
}

test("stats layout shows the range, four headlines, and the three chart rows", () => {
  const stats = boardStats(journal(), { verifiers })
  const html = renderStats(stats)
  const since = localTime(at(0), true)
  const until = localTime(at(40), true)
  assert.match(html, /data-since="7d"[^>]*aria-pressed="true"/)
  assert.match(html, /data-since="30d"/)
  assert.match(html, /Dec \d+ to Dec \d+|Jun \d+ to Jun \d+/)
  assert.match(html, new RegExp(`title="[^"]*since ${since.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  assert.match(html, /<summary>Details<\/summary>/)
  assert.match(html, new RegExp(until.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(html, /Cards done/)
  assert.match(html, /Median cycle/)
  assert.match(html, />Tokens</)
  assert.match(html, /Spend/)
  assert.match(html, /class="kpi-value"/)
  assert.match(html, /Throughput/)
  assert.match(html, /<table class="ledger sr">/)
  assert.match(html, /1 requeued, 1 held/)
  assert.match(html, /Where the time goes/)
  assert.match(html, /Working/)
  assert.match(html, /Waiting on you/)
  assert.match(html, /Waiting on a merge/)
  assert.match(html, />Held</)
  assert.match(html, /Usage by model/)
  assert.match(html, /class="chip"/)
  assert.match(html, /\$1\.75/)
  assert.match(html, /Occupancy/)
  assert.match(html, /Max parallelism: /)
  assert.match(html, /class="stats-row"/)
  assert.doesNotMatch(html, /Tasks \/ hour/)
  assert.doesNotMatch(html, /kpi-window|Tasks\/hour/)
  assert.equal(stats.chart.days.reduce((n, v) => n + v, 0), 3)
  assert.equal(stats.chart.timeMs.you, 10 * MIN)
  assert.ok(stats.chart.timeMs.held > 0)
  assert.equal(stats.chart.occupancy.length, 24)
  assert.ok(stats.chart.maxParallel >= 2)
  const model = html.indexOf("anthropic/claude")
  const cheaper = html.indexOf("openai/gpt")
  assert.ok(model > 0 && model < cheaper)
})

test("cards done counts every finished card in the window, not the last 50 tasks", () => {
  const tasks = Array.from({ length: 50 }, () => ({ totalMs: 1000 }))
  const html = renderStats({
    window: { since: at(0), until: at(10) },
    tasks,
    chart: { days: [40, 11], timeMs: { working: 1, you: 0, merge: 0, held: 0 }, occupancy: [1], maxParallel: 1 },
    held: 0,
    requeued: 0,
    usage: "n/a (no runner_stopped)",
  })
  assert.match(html, /Cards done<\/span><span class="kpi-value">51<\/span>/)
})

test("fewer than 3 finished cards skips the charts", () => {
  const html = renderStats({
    window: { since: at(0), until: at(10) },
    tasks: [{ id: "T-1", totalMs: 60_000, humanMs: 0, buildMs: 0, reviewMs: 0, reviewWaitMs: 0 }],
    held: 0,
    requeued: 2,
    usage: "n/a (no runner_stopped)",
  })
  assert.match(html, /Cards done/)
  assert.match(html, /Not enough data for charts yet\./)
  assert.doesNotMatch(html, /Throughput|Where the time goes|Usage by model|Occupancy/)
})

test("stats rows are 7/12 and 5/12, and one column on a phone", () => {
  assert.match(screensCss, /\.stats-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*7fr\)\s*minmax\(0,\s*5fr\)/)
  assert.match(screensCss, /\.kpi-value\s*\{[^}]*white-space:\s*nowrap/)
  assert.match(screensCss, /@media\s*\(max-width:\s*720px\)\s*\{[^}]*\.stats-row\s*\{[^}]*grid-template-columns:\s*1fr/)
})
