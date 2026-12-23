import assert from "node:assert/strict"
import { test } from "node:test"
import { createApiClient, type FetchLike, type LiveAgent } from "../../packages/api/src/index.ts"
import { activityLines } from "../../src/web/event-label.ts"
import { journalSentence } from "../../src/web/feed.ts"
import {
  computeFallbackCounts,
  extractAgentsSummary,
  formatAgentElapsed,
  formatEventOffset,
  formatFallbackLink,
  formatLeaseView,
  formatRunnerEvents,
  partitionAgents,
  resolveOverrideUntil,
} from "../../apps/openboard/src/agents/model.ts"

const mockJson = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })

test("agents model partitions active vs idle agents and summarizes runner metrics", () => {
  const rows: LiveAgent[] = [
    { role: "builder", state: "running", why: "Implementing A8", model: "grok-4.7", provider: "xai", startedAt: "2026-12-20T06:00:00Z", card: { id: "TASK-1", title: "A8" } },
    { role: "reviewer", state: "idle", why: "Waiting for you on SPEC-2" },
    { role: "planner", state: "idle", why: "No work ready" },
  ]
  const { active, idle } = partitionAgents(rows)
  assert.deepEqual(active.map((a) => a.role), ["builder", "reviewer"])
  assert.deepEqual(idle.map((a) => a.role), ["planner"])
  assert.ok(active.some((agent) => (agent.why ?? "").startsWith("Waiting for you")))
  assert.ok(!idle.some((agent) => (agent.why ?? "").startsWith("Waiting for you")))

  const summary = extractAgentsSummary({
    live: rows,
    runner: { state: "on", why: "ok" },
    roles: [{ name: "builder", dailyLimit: 50, startsToday: 12 }],
    failuresToday: 2,
    failureNote: "1 timeout",
  })
  assert.equal(summary.runningCount, 1)
  assert.equal(summary.waitingCount, 1)
  assert.equal(summary.failedToday, 2)
  assert.equal(extractAgentsSummary({ live: rows }).failedToday, null)
  assert.equal(summary.runnerOn, true)
  assert.equal(summary.capText, "50-session cap · 12 used")
})

test("agents model computes lease meter, elapsed time, fallback counts, and overrides", () => {
  const now = Date.parse("2026-12-20T06:10:00Z")
  assert.equal(formatAgentElapsed(65_000), "1m 5s")
  assert.equal(formatEventOffset("2026-12-20T06:01:30Z", "2026-12-20T06:00:00Z"), "+1m 30s")

  const lease = formatLeaseView("2026-12-20T06:00:00Z", "2026-12-20T06:12:00Z", now)
  assert.equal(lease.warn, true)
  assert.ok(lease.ratio > 0 && lease.ratio < 0.3)

  const noLease = formatLeaseView(undefined, undefined, now)
  assert.equal(noLease.left, "no lease")

  const counts = computeFallbackCounts(
    { values: { providers: ["xai", "openai"], "roles.builder.providers": ["xai"] }, models: { builder: "xai/grok-4.7" } },
    { roles: { builder: { providers: ["xai"] }, reviewer: { providers: ["xai", "openai"] } } },
  )
  assert.deepEqual(counts, { builder: 1, reviewer: 2 })
  assert.equal(formatFallbackLink(0), "No fallbacks ›")
  assert.equal(formatFallbackLink(1), "+1 fallback ›")
  assert.equal(formatFallbackLink(3), "+3 fallbacks ›")

  assert.equal(resolveOverrideUntil([{ role: "builder", until: "2026-12-20T08:00:00Z" }], "builder"), "2026-12-20T08:00:00Z")
  assert.equal(resolveOverrideUntil([], "builder"), null)
  const runnerLines = formatRunnerEvents([
    { verb: "runner_start", t: "2026-12-20T06:00:00Z" },
    { verb: "card_moved" },
    { verb: "runner_stopped" },
    { verb: "runner_paused", sentence: "Paused for quota" },
    { verb: "runner_resumed" },
    { verb: "runner_started" },
  ])
  assert.equal(runnerLines.length, 5)
  assert.equal(runnerLines[0]?.text, "Runner started")
  assert.equal(runnerLines[1]?.text, "Runner resumed")
  assert.equal(runnerLines[2]?.text, "Paused for quota")
  assert.equal(runnerLines[3]?.text, "Runner stopped")
  assert.equal(runnerLines[4]?.text, "Runner start")
  assert.equal(runnerLines[4]?.t, "2026-12-20T06:00:00Z")
  assert.equal(runnerLines.some((line) => line.text.includes("runner_")), false)
  const spoken = ["runner_tool", "runner_start", "runner_paused"].map((verb) => formatRunnerEvents([{ verb, sentence: verb }])[0]?.text)
  assert.deepEqual(spoken, ["Agent used a tool", "Runner start", "Runner paused"])
})

test("formatRunnerEvents matches Preact activity lines for journal sentences", () => {
  const ts = "2026-06-02T12:00:00.000Z"
  const specs = [
    { verb: "runner_paused", detail: "quota" },
    { verb: "runner_tool", detail: "12ms" },
    { verb: "runner_tool", detail: "12ms" },
    { verb: "runner_stopped", detail: "idle" },
    { verb: "runner_stopped", detail: "claim_none" },
  ]
  const rows = specs.map((row) => ({
    verb: row.verb,
    t: ts,
    sentence: journalSentence({ ts, verb: row.verb, actor: "Runner", detail: row.detail }),
  }))
  rows.push({ verb: "runner_stopped", t: ts, sentence: "Runner done · idle" })
  assert.equal(rows[0]?.sentence, "runner_paused · quota")
  assert.equal(rows[1]?.sentence, "runner_tool · 12ms")
  assert.equal(rows[3]?.sentence, "✗ Runner timed out: no activity · idle")
  assert.equal(rows[4]?.sentence, "Runner done · claim_none")
  const texts = formatRunnerEvents(rows).map((line) => line.text)
  assert.deepEqual(texts, activityLines(rows.map((row) => ({ verb: row.verb, sentence: row.sentence }))))
  assert.deepEqual(texts, [
    "Session ended: went idle",
    "Session ended: nothing to claim",
    "Session ended: went idle",
    "Agent used a tool ×2",
    "Runner paused",
  ])
})

test("api client exposes typed getAgents, getSettings, getModels, and getAttachmentStorage", async () => {
  const seen: string[] = []
  const fetchImpl: FetchLike = async (input) => {
    const url = typeof input === "string" ? input : input.toString()
    seen.push(url)
    if (url.endsWith("/api/settings")) return mockJson({ values: {}, write: true })
    if (url.endsWith("/api/models")) return mockJson({ roles: {} })
    if (url.endsWith("/api/attachments/storage")) return mockJson({ mode: "local", bytes: 0 })
    return mockJson({ agents: [] })
  }
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4311", fetch: fetchImpl })
  await client.getAgents()
  await client.getSettings()
  await client.getModels()
  await client.getAttachmentStorage()
  assert.deepEqual(seen, [
    "http://127.0.0.1:4311/api/agents",
    "http://127.0.0.1:4311/api/settings",
    "http://127.0.0.1:4311/api/models",
    "http://127.0.0.1:4311/api/attachments/storage",
  ])
})

test("agents view model builds clean titles, rows, and view state", async () => {
  const vm = await import("../../apps/openboard/src/agents/view-model.ts")
  assert.equal(vm.agentTitle({ role: "roadmapper" }), "roadmapper")
  assert.equal(vm.agentTitle({ role: "builder", card: { id: "TASK-1", title: "A8" } }), "builder · TASK-1 A8")
  assert.deepEqual(vm.agentMetaParts({ model: "grok-4.7" }, "", "1m"), ["grok-4.7", "1m"])
  assert.equal(vm.showLease(formatLeaseView(undefined, undefined, Date.now())), false)
  const rows = vm.agentEventRows({ startedAt: "2026-12-20T06:00:00Z", recentEvents: [{ t: "2026-12-20T06:01:30Z", verb: "Ran", target: "npm test" }, { verb: "Stopped" }] })
  assert.deepEqual(rows.map((r) => [r.time, r.verb, r.target]), [["+1m 30s", "Ran", "npm test"], ["", "Stopped", ""]])
  assert.equal(vm.runnerEventRows([{ verb: "runner_stopped", text: "Session ended" }])[0]?.target, "Session ended")
  assert.equal(vm.showIdleCard(true, 1), false)
  assert.equal(vm.showIdleCard(false, 0), false)
  assert.equal(vm.showIdleCard(false, 3), true)
  assert.equal(vm.agentsViewState({ loading: true, error: null, agents: [] }), "loading")
  assert.equal(vm.agentsViewState({ loading: false, error: "Failed to fetch", agents: [] }), "error")
  assert.equal(vm.agentsViewState({ loading: false, error: "x", agents: [{}] }), "ready")
})

