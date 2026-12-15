import assert from "node:assert/strict"
import { test } from "node:test"
import { todayFacts } from "../src/web/live.ts"
import { homePill } from "../src/web/app/model.ts"
import { needPillKind } from "../src/web/app/needs.ts"
import { formatElapsed, isActive, leaseView, metricText, pageDate, pushLiveEvent, spendText, timelineLine } from "../src/web/app/present.ts"
import { journalSentence } from "../src/web/feed.ts"

const now = new Date("2026-12-15T15:00:00.000Z")

test("a system activity row keeps its verb and target, and a blank row stays blank", () => {
  assert.equal(timelineLine({ sentence: "System", actor: "System", verb: "config_saved", record: "board" }), "Config saved")
  assert.equal(timelineLine({ sentence: "System", actor: "System" }), "")
  assert.equal(timelineLine({ sentence: "filed T-1", verb: "filed", record: "T-1" }), "filed T-1")
  const bare = journalSentence({ ts: "2026-01-01T00:00:00.000Z", verb: "config_saved", actor: "System", record: "board" })
  assert.match(bare, /config_saved/)
  assert.match(bare, /board/)
  assert.notEqual(bare, "System")
  assert.equal(journalSentence({ ts: "2026-01-01T00:00:00.000Z", verb: "ping", actor: "System" }), "ping")
})

test("today facts keep n/a and partial off zero", () => {
  const empty = todayFacts({ now, sessions: 0, limit: 20, events: [], activity: [] })
  assert.equal(empty.tokens, "n/a")
  assert.equal(empty.spend, "n/a")
  assert.equal(empty.failures, 0)
  assert.equal(metricText(empty.tokens), "n/a")
  assert.notEqual(metricText(empty.tokens), "0")

  const partial = todayFacts({
    now, sessions: 2, limit: 20, events: [],
    activity: [
      { ts: now.toISOString(), type: "end", tokens: { input: 10 }, cost: 1 },
      { ts: now.toISOString(), type: "end" },
    ],
  })
  assert.equal(partial.tokens, "partial")
  assert.equal(partial.spend, "partial")
  assert.match(partial.tokensReason, /every session/)

  const known = todayFacts({
    now, sessions: 1, limit: 20,
    events: [{ ts: now.toISOString(), type: "runner_stopped", outcome: "failed", cause: "step limit" }],
    activity: [{ ts: now.toISOString(), type: "end", tokens: { input: 10, output: 2 }, cost: 0.2 }],
  })
  assert.equal(known.tokens, 12)
  assert.equal(known.spend, 0.2)
  assert.equal(known.failures, 1)
  assert.equal(known.failureNote, "step limit")

  const quota = todayFacts({
    now, sessions: 1, limit: 20,
    events: [{ ts: now.toISOString(), type: "runner_stopped", outcome: "failed", cause: "You exceeded your current quota", causeKind: "quota" }],
    activity: [],
  })
  assert.equal(quota.failures, 0)
  assert.equal(quota.failureNote, "")
  const mixed = todayFacts({
    now, sessions: 2, limit: 20,
    events: [
      { ts: now.toISOString(), type: "runner_stopped", outcome: "failed", cause: "You exceeded your current quota", causeKind: "quota" },
      { ts: now.toISOString(), type: "runner_stopped", outcome: "failed", cause: "step limit" },
    ],
    activity: [],
  })
  assert.equal(mixed.failures, 1)
  assert.equal(mixed.failureNote, "step limit")
  assert.equal(spendText(known).value, "$0.20")
  assert.match(spendText(known).sub, /12/)
  assert.equal(spendText(partial).value, "partial")
})

test("lease bar warns under a quarter left and elapsed stays clock text", () => {
  const start = now.getTime() - 80_000
  const end = now.getTime() + 20_000
  const low = leaseView(new Date(start).toISOString(), new Date(end).toISOString(), now.getTime())
  assert.equal(low.warn, true)
  assert.match(low.left, /left/)
  const high = leaseView(new Date(now.getTime() - 10_000).toISOString(), new Date(now.getTime() + 90_000).toISOString(), now.getTime())
  assert.equal(high.warn, false)
  assert.equal(leaseView(undefined, undefined, now.getTime()).left, "no lease")
  assert.equal(formatElapsed(64_000), "1m 04s")
  assert.match(pageDate(now), /15 December/)
})

test("live events append without polling and idle roles stay separate", () => {
  const agents = [{ role: "builder", state: "running", session: "s", why: "Working: step 1 of at most 30.", recentEvents: [] as { seq: number; t: string; verb: string; session?: string }[] }]
  const once = pushLiveEvent(agents, { seq: 4, t: now.toISOString(), verb: "Ran", target: "npm test", session: "s" })
  const twice = pushLiveEvent(once, { seq: 4, t: now.toISOString(), verb: "Ran", session: "s" })
  assert.equal(twice[0]!.recentEvents.length, 1)
  assert.equal(twice[0]!.recentEvents[0]!.target, "npm test")
  const full = [1, 2, 3, 4, 5].reduce((rows, seq) => pushLiveEvent(rows, { seq, t: now.toISOString(), verb: "Read", session: "s" }), agents)
  assert.deepEqual(full[0]!.recentEvents.map((row) => row.seq), [2, 3, 4, 5])
  assert.equal(isActive({ state: "running", why: "Working: step 1 of at most 30." }), true)
  assert.equal(isActive({ state: "idle", why: "Waiting for you: T-1 needs a decision." }), true)
  assert.equal(isActive({ state: "idle", why: "Idle: no claimable work." }), false)
})

test("home need pills follow the item, including a blocked item and a question", () => {
  const blocked = { id: "T-5", decision: "blocked: no remote font", requeueable: true, seen: { phase: "held" }, gate: false }
  const question = { id: "T-4", kind: "task", decision: "which weight?", requeueable: true, seen: { phase: "awaiting_approval" }, gate: false }
  const decision = { id: "D-1", kind: "decision", gate: true, seen: { phase: "awaiting_approval" } }
  const approval = { id: "S-1", kind: "spec_row", gate: true, seen: { phase: "awaiting_approval" } }
  assert.equal(homePill(blocked), "blocked")
  assert.equal(needPillKind(blocked), "blocked")
  assert.equal(homePill(question), "waiting")
  assert.equal(needPillKind(question), "question")
  assert.equal(homePill(decision), "decision")
  assert.equal(needPillKind(decision), "decision")
  assert.equal(homePill(approval), "approval")
  assert.equal(needPillKind(approval), "approval")
  assert.notEqual(homePill({ id: "X" }), "approval")
  assert.notEqual(needPillKind({ id: "X" }), "approval")
})

test("home keeps health, next up and the latest handoff from the snapshot", async () => {
  const storage = new Map<string, string>()
  Object.assign(globalThis, {
    location: { hash: "#t=token", pathname: "/next", search: "" },
    history: { replaceState() {} },
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } },
    window: { addEventListener() {}, clearTimeout() {}, setTimeout() { return 0 } },
  })
  const health = { tag: "At risk", checks: [{ id: "blocked", label: "Blocked", state: "warn", sentence: "Blocked or held: T-1." }] }
  const nextUp = { items: [{ id: "T-2", title: "Next", role: "builder", reason: "next in claim order" }] }
  const handoff = { id: "T-1", title: "Parse", role: "builder", at: now.toISOString(), text: "left a note" }
  globalThis.fetch = (async (input: string | URL) => {
    const path = String(input)
    const body = path.startsWith("/api/snapshot") ? {
      seq: 1, journal: "live", runner: { state: "on", why: "on" },
      views: { domains: { items: [] }, home: {}, needs: { items: [], latestHandoff: handoff }, agents: { roles: [] }, health, nextUp, todayFacts: { sessions: 1, limit: 20, done: 0, failures: 0, failureNote: "", spend: "n/a", spendReason: "not reported", tokens: "n/a", tokensReason: "not reported" } },
    } : path.startsWith("/api/agents") ? { agents: [] } : path.startsWith("/api/inbox") ? { items: [] } : { domains: [] }
    return new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch
  const data = await import("../src/web/app/data.ts")
  data.boot()
  await data.refresh()
  assert.equal(data.home.value.health?.tag, "At risk")
  assert.equal(data.home.value.nextUp?.items?.[0]?.reason, "next in claim order")
  assert.equal(data.home.value.latestHandoff?.text, "left a note")
  assert.equal(data.home.value.todayFacts?.tokens, "n/a")
})
