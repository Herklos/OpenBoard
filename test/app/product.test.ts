import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { createApiClient, type FetchLike } from "../../packages/api/src/index.ts"
import {
  buildStatsSummary,
  normalizeProductScreen,
  normalizeStatsSince,
  productTabLabel,
  signalStatusLabel,
  decisionStatusLabel,
  ruleStatusMark,
  summarizeContextRules,
  actionResultError,
  createSpecPayload,
  declineSignalPayload,
} from "../../apps/openboard/src/product/model.ts"

const mockJson = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })

test("product model normalizes tabs, status labels, and context/rules summaries", () => {
  assert.equal(normalizeProductScreen("signals"), "signals")
  assert.equal(normalizeProductScreen("decisions"), "decisions")
  assert.equal(normalizeProductScreen("context"), "context")
  assert.equal(normalizeProductScreen("other"), "signals")
  assert.equal(productTabLabel("context", 3), "Context 3")
  assert.equal(productTabLabel("context", 0), "Context")
  assert.equal(signalStatusLabel("progress"), "In progress")
  assert.equal(decisionStatusLabel("needs"), "Needs you")

  const summary = summarizeContextRules(
    { pitch: "Fast board", stage: "beta", focus: "Expo parity", guidance: "Keep files small", notes: [{ id: "N-1", title: "Note", author: "you", date: "2026-12-20", text: "Hello" }], suggestions: [{ id: "S-1", target: "pitch", status: "pending" }], refused: [] },
    { rules: [{ id: "R-1", text: "Never force-push", scope: "repo" }] },
  )
  assert.equal(summary.noteCount, 1)
  assert.equal(summary.pendingSuggestionCount, 1)
  assert.equal(summary.ruleCount, 1)
  assert.equal(summary.hasContext, true)
  assert.deepEqual(summary.ruleSuggestions, [])
  assert.deepEqual(summary.ruleRefused, [])

  const withRules = summarizeContextRules(
    { suggestions: [{ id: "S-2", status: "pending", summary: "Pitch" }] },
    {
      rules: [{ id: "R-2", text: "Cite the rule", status: "changed", note: "wording" }],
      suggestions: [{ id: "RS-1", status: "pending", summary: "Add a rule" }],
      refused: [{ id: "RR-1", status: "refused", summary: "Skip" }],
    },
  )
  assert.equal(withRules.pendingSuggestionCount, 2)
  assert.equal(withRules.ruleSuggestions[0]?.id, "RS-1")
  assert.equal(withRules.ruleRefused[0]?.summary, "Skip")
  assert.equal(ruleStatusMark("standard"), "Standard")
  assert.equal(ruleStatusMark("changed"), "Changed")
  assert.equal(ruleStatusMark("declined"), "Declined")
  assert.equal(ruleStatusMark("added"), "This repo")
  assert.equal(ruleStatusMark(undefined), "Standard")
})

test("PitchEditor keeps the edit base when a live refresh arrives while dirty", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(source, /dirty\.current && next > version\.current/)
  assert.match(source, /Context changed since you loaded it\./)
  assert.match(source, /dirty\.current = value !== savedPitch\.current/)
  assert.doesNotMatch(source, /version\.current = next\n\s+setPitch\(context/)
})

test("actionResultError accepts 200 and 202 and otherwise prefers sentence, then outcome, then code", () => {
  assert.equal(actionResultError({ status: 200, sentence: "done" }), null)
  assert.equal(actionResultError({ status: 202, sentence: "queued" }), null)
  assert.equal(actionResultError({ status: 409, sentence: "Stale card", code: "conflict" }), "Stale card")
  assert.equal(actionResultError({ status: 409, code: "context_stale", outcome: "Context changed since you loaded it." }), "Context changed since you loaded it.")
  assert.equal(actionResultError({ status: 409, code: "context_stale", outcome: "context_stale" }), "context_stale")
  assert.equal(actionResultError({ status: 403, sentence: "", code: "forbidden" }), "forbidden")
  assert.equal(actionResultError({ status: 500, outcome: "500" }), "Request failed (500)")
  assert.equal(actionResultError({ status: 500 }), "Request failed (500)")
})

test("signal triage payloads match create-spec file and decline cancel", () => {
  assert.deepEqual(createSpecPayload({ id: "SIG-1", title: "Faster board" }), {
    action: "file", kind: "spec_row", title: "Faster board", body: "", refs: ["SIG-1"],
  })
  assert.deepEqual(declineSignalPayload("SIG-1", "Out of scope"), { action: "cancel", id: "SIG-1", note: "Out of scope" })
  assert.deepEqual(declineSignalPayload("SIG-1", "Won't fix", " later "), { action: "cancel", id: "SIG-1", note: "Won't fix: later" })
})

test("product model computes stats KPIs, throughput peak, time breakdown, and model shares", () => {
  assert.equal(normalizeStatsSince("30d"), "30d")
  assert.equal(normalizeStatsSince("anything"), "7d")

  const stats = buildStatsSummary({
    finished: { count: 14, medianMs: 3_600_000, byKind: { task: 10, spec_row: 4 } },
    chart: { days: [1, 4, 2, 0, 5, 2, 0], timeMs: { working: 600_000, you: 300_000, merge: 100_000, held: 0 }, occupancy: [0, 1, 2, 1], maxParallel: 2 },
    requeued: 2,
    held: 1,
    usage: {
      total: { total: 125_000, cost: 1.42 },
      byModel: {
        "xai/grok-4.7": { total: 100_000, cost: 1.0 },
        "openai/gpt-6.2-sol": { total: 25_000, cost: 0.42 },
      },
    },
  })
  assert.equal(stats.cardsFinished, 14)
  assert.equal(stats.dayPeak, 5)
  assert.equal(stats.noTime, false)
  assert.equal(stats.maxParallel, 2)
  assert.equal(stats.models.length, 2)
  assert.equal(stats.models[0]!.sharePct, 100)
  assert.equal(stats.models[1]!.sharePct, 42)
  assert.equal(stats.requeuedText, "2")
  assert.equal(stats.heldText, "1")
  assert.equal(stats.maxParallelText, "2")

  const loggedOut = buildStatsSummary({ usage: "n/a (not logged)", requeued: "n/a (no data)", held: "n/a (no data)" })
  assert.equal(loggedOut.tokensText, "n/a")
  assert.notEqual(loggedOut.tokensText, "0")
  assert.equal(loggedOut.requeuedText, "n/a")
  assert.equal(loggedOut.heldText, "n/a")

  const missing = buildStatsSummary({ usage: undefined, chart: { timeMs: { working: 400, you: 200, merge: 100, held: 50 } } })
  assert.equal(missing.tokensText, "n/a")
  assert.notEqual(missing.tokensText, "0")
  assert.equal(missing.noTime, true)
  assert.deepEqual(missing.days, [])
  assert.deepEqual(missing.occupancy, [])
  assert.equal(missing.maxParallel, null)
  assert.equal(missing.maxParallelText, "n/a")

  const unreported = buildStatsSummary({
    usage: {
      total: { total: "n/a (not reported)", cost: "n/a (not reported)" },
      byModel: { "xai/grok": { total: "n/a (not reported)", cost: "n/a (not reported)" } },
    },
  })
  assert.equal(unreported.tokensText, "n/a")
  assert.equal(unreported.spendText, "n/a")
  assert.equal(unreported.models[0]!.tokensText, "n/a")
  assert.equal(unreported.models[0]!.costText, "n/a")
})

test("stats range buttons keep web aria-pressed and native selected semantics", () => {
  const src = readFileSync(new URL("../../apps/openboard/src/product/StatsView.tsx", import.meta.url), "utf8")
  assert.match(src, /accessibilityState=\{\{ selected: since === row\.id \}\}/)
  assert.match(src, /aria-pressed=\{since === row\.id\}/)
})

test("api client exposes typed getSignals, getDecisions, getContext, getRules, and getStats", async () => {
  const seen: string[] = []
  const fetchImpl: FetchLike = async (input) => {
    const url = typeof input === "string" ? input : input.toString()
    seen.push(url)
    return mockJson({})
  }
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4311", fetch: fetchImpl })
  await client.getSignals({ status: "new" })
  await client.getDecisions({ status: "needs" })
  await client.getContext()
  await client.getRules()
  await client.getStats({ since: "30d" })
  assert.deepEqual(seen, [
    "http://127.0.0.1:4311/api/signals?status=new",
    "http://127.0.0.1:4311/api/product/decisions?status=needs",
    "http://127.0.0.1:4311/api/context",
    "http://127.0.0.1:4311/api/rules",
    "http://127.0.0.1:4311/api/view/stats?since=30d",
  ])
})
