import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { createApiClient, decodeBoardEvent, type ActivityPayload, type ActivityRow, type FetchLike, type SessionLogLine, type SessionLogPage } from "../../packages/api/src/index.ts"
import {
  beginLoad,
  beginLoadMore,
  createActivityLoadState,
  finishLoadMore,
  activityHourBars,
  activityVerb,
  formatActivitySentence,
  formatCostUsd,
  formatDayHeading,
  formatDurationMs,
  groupActivityByDay,
  hourChart,
  activityRouteParams,
  LEGACY_SESSION_NOTICE,
  mergeFetchedSessionLog,
  mergeSessionLogLines,
  parseActivityQuery,
  parseSessionLogEntries,
  readActivityRoute,
  DEFAULT_ACTIVITY_ROUTE,
  nextActivitySyncAction,
  reconcileActivityRoute,
  serializeActivityParams,
  sessionGateNotice,
} from "../../apps/openboard/src/activity/model.ts"

const mockJson = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })

test("api client getActivity and getSessionLog serialize query parameters accurately", async () => {
  const urls: string[] = []
  const activityPayload: ActivityPayload = {
    range: "7d",
    filter: "problems",
    summary: { sessions: 3, cardsDone: 2, mostActiveRole: "builder", perHour: [0, 1], costUsd: 0.42 },
    problems: 1,
    days: [{ day: "2026-12-20", items: 1, costUsd: 0.42 }],
    rows: [],
  }
  const logPayload: SessionLogPage = {
    id: "sess/1",
    head: { role: "builder", model: "grok-4.7", state: "done", steps: 2, cost: 0.15 },
    gates: { text: true, reasoning: true, output: true },
    readOnly: false,
    lines: [],
    next: 10,
    legacy: false,
    capped: false,
    size: 128,
    more: false,
  }
  const fetchFn: FetchLike = async (url) => {
    urls.push(url)
    if (url.includes("/api/activity")) return mockJson(activityPayload)
    return mockJson(logPayload)
  }
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4100", token: "tok", fetch: fetchFn })

  await client.getActivity()
  await client.getActivity({ range: "7d", filter: "problems", q: "builder TASK-1", cursor: "c-2" })
  const page = await client.getSessionLog("sess/1", { after: 5, gen: "g1", fb: 2 })

  assert.equal(page.id, "sess/1")
  assert.deepEqual(urls, [
    "http://127.0.0.1:4100/api/activity?range=24h&filter=all",
    "http://127.0.0.1:4100/api/activity?range=7d&filter=problems&q=builder+TASK-1&cursor=c-2",
    "http://127.0.0.1:4100/api/session/sess%2F1/log?after=5&gen=g1&fb=2",
  ])
})

test("decodeBoardEvent decodes SSE log frames into BoardSessionLog", () => {
  const line: SessionLogLine = { ts: "2026-12-20T04:00:00Z", id: "m1", type: "text", add: "hi" }
  assert.deepEqual(decodeBoardEvent({
    event: "log",
    data: JSON.stringify({ session: "sess/1", from: 2, next: 4, lines: [line], gen: "g1" }),
  }), { type: "log", session: "sess/1", from: 2, next: 4, lines: [line], gen: "g1" })
  assert.equal(decodeBoardEvent({ event: "log", data: JSON.stringify({ session: "sess/1", from: "2", next: 4, lines: [] }) }), null)
})

test("live load supersedes an in-flight loadMore and unblocks the next page", () => {
  let state = beginLoad(createActivityLoadState())
  const paging = beginLoadMore(state)
  assert.ok(paging)
  assert.equal(paging.loadingMore, true)
  const token = paging.moreToken
  assert.equal(typeof token, "number")
  state = paging
  state = beginLoad(state)
  assert.equal(state.loadingMore, false)
  state = finishLoadMore(state, token!)
  assert.equal(state.loadingMore, false)
  const again = beginLoadMore(state)
  assert.ok(again)
  assert.equal(again.loadingMore, true)
  assert.equal(beginLoadMore(again), null)
  state = finishLoadMore(again, again.moreToken!)
  assert.equal(state.loadingMore, false)
  assert.ok(beginLoadMore(state))
})

test("activity query parsing and serialization", () => {
  assert.deepEqual(parseActivityQuery({ range: "30d", filter: "agents", q: "SPEC-2" }), {
    range: "30d",
    filter: "agents",
    q: "SPEC-2",
  })
  assert.deepEqual(parseActivityQuery({ range: "bad", filter: "unknown" }), {
    range: "24h",
    filter: "all",
    q: "",
  })
  assert.deepEqual(serializeActivityParams({ range: "24h", filter: "all", q: "" }, null, null), {})
  assert.deepEqual(serializeActivityParams({ range: "7d", filter: "you", q: "auth" }, "s-1", "TASK-4"), {
    range: "7d",
    filter: "you",
    q: "auth",
    session: "s-1",
    card: "TASK-4",
  })
  const route = readActivityRoute({ range: "7d", filter: "problems", q: "auth", session: "ses_1", card: "SPEC-1" })
  assert.deepEqual(route, { query: { range: "7d", filter: "problems", q: "auth" }, session: "ses_1", card: "SPEC-1" })
  assert.deepEqual(activityRouteParams(route.query, route.session, route.card), {
    range: "7d", filter: "problems", q: "auth", session: "ses_1", card: "SPEC-1",
  })
  assert.deepEqual(activityRouteParams({ range: "24h", filter: "all", q: "" }, null, null), {
    range: "", filter: "", q: "", session: "", card: "",
  })
})

test("groupActivityByDay filters tool-only rows and aggregates day stats", () => {
  const rows: ActivityRow[] = [
    { ts: "2026-12-20T04:00:00Z", day: "2026-12-20", clock: "04:00", kind: "card", card: "TASK-1", title: "Ship A7", actor: "builder", summary: "moved card", eventCount: 1, costUsd: 0.12 },
    { ts: "2026-12-20T03:59:00Z", day: "2026-12-20", clock: "03:59", kind: "tool", card: "TASK-1", actor: "builder", summary: "builder used a tool", eventCount: 1 },
    { ts: "2026-12-19T18:00:00Z", day: "2026-12-19", clock: "18:00", kind: "runner", card: null, actor: "runner", summary: "Runner restarted", eventCount: 3, costUsd: 0.05 },
  ]
  const groups = groupActivityByDay(rows, [{ day: "2026-12-20", items: 4, costUsd: 0.5 }])
  assert.equal(groups.length, 2)
  assert.equal(groups[0]?.day, "2026-12-20")
  assert.equal(groups[0]?.rows.length, 1)
  assert.equal(groups[0]?.items, 4)
  assert.equal(groups[0]?.costUsd, 0.5)
  assert.equal(groups[1]?.day, "2026-12-19")
  assert.equal(groups[1]?.items, 1)
  assert.equal(groups[1]?.costUsd, 0.05)
})

test("activity sentence and formatting helpers", () => {
  assert.equal(
    formatActivitySentence({ ts: "", day: "", clock: "", kind: "signal", card: "TASK-9", signal: "SIG-1", actor: "System", who: { kind: "system", name: "OpenBoard" }, summary: "", eventCount: 1 }),
    "OpenBoard created TASK-9 from signal SIG-1",
  )
  assert.equal(
    formatActivitySentence({ ts: "", day: "", clock: "", kind: "runner", card: null, actor: "runner", summary: "Runner paused", eventCount: 2 }),
    "Runner paused ×2",
  )
  assert.equal(activityVerb("worked"), "worked on")
  assert.equal(activityVerb("held"), "asked about")
  assert.equal(activityVerb("handed"), "left a handoff on")
  assert.equal(activityVerb("approved"), "approved")
  assert.equal(
    formatActivitySentence({ ts: "", day: "", clock: "", kind: "card", card: "TASK-1", verb: "worked", actor: "builder", summary: "", eventCount: 1 }),
    "builder worked on TASK-1",
  )
  assert.equal(
    formatActivitySentence({ ts: "", day: "", clock: "", kind: "card", card: "TASK-3", verb: "held", actor: "planner", summary: "", eventCount: 1 }),
    "planner asked about TASK-3",
  )
  assert.equal(
    formatActivitySentence({ ts: "", day: "", clock: "", kind: "card", card: "TASK-4", verb: "handed", actor: "builder", summary: "", eventCount: 1 }),
    "builder left a handoff on TASK-4",
  )
  assert.equal(
    formatActivitySentence({ ts: "", day: "", clock: "", kind: "card", card: "TASK-2", verb: "approved", actor: "you", who: { kind: "you", name: "You" }, summary: "", eventCount: 1 }),
    "You approved TASK-2",
  )
  assert.equal(formatCostUsd(0), "$0.00")
  assert.equal(formatCostUsd(1.234), "$1.23")
  assert.equal(formatDurationMs(450), "450 ms")
  assert.equal(formatDurationMs(2300), "2.3 s")
  assert.equal(formatDayHeading("2026-12-20", "2026-12-20"), "Today")
  assert.equal(formatDayHeading("2026-12-19", "2026-12-20"), "Yesterday")
  assert.equal(formatDayHeading("2026-12-10", "2026-12-20"), "2026-12-10")
})

test("session log merging and entry parsing handles streaming chunks, tools, steps, and cap", () => {
  const initial: SessionLogLine[] = [
    { ts: "2026-12-20T04:00:00Z", id: "r1", type: "reasoning", add: "Checking ", start: true },
    { ts: "2026-12-20T04:00:01Z", id: "r1", type: "reasoning", add: "files.", end: true, ms: 1200 },
    { ts: "2026-12-20T04:00:02Z", id: "t1", type: "tool", tool: "shell", status: "running", target: "npm test" },
  ]
  const incoming: SessionLogLine[] = [
    { ts: "2026-12-20T04:00:03Z", id: "t1", type: "tool", tool: "shell", status: "completed", target: "npm test", ms: 900, exit: 0, output: "ok" },
    { ts: "2026-12-20T04:00:04Z", id: "m1", type: "text", add: "All green.", end: true },
    { ts: "2026-12-20T04:00:05Z", id: "s1", type: "step", n: 1, tokens: { input: 1000, output: 200 }, cost: 0.04 },
    { ts: "2026-12-20T04:00:06Z", id: "c1", type: "cap" },
  ]
  const merged = mergeSessionLogLines(initial, incoming, false)
  const entries = parseSessionLogEntries(merged)

  assert.equal(entries.length, 5)
  assert.equal(entries[0]?.kind, "reasoning")
  if (entries[0]?.kind === "reasoning") {
    assert.equal(entries[0].text, "Checking files.")
    assert.equal(entries[0].ms, 1200)
  }
  assert.equal(entries[1]?.kind, "tool")
  if (entries[1]?.kind === "tool") {
    assert.equal(entries[1].status, "completed")
    assert.equal(entries[1].exit, 0)
    assert.equal(entries[1].output, "ok")
  }
  assert.equal(entries[2]?.kind, "text")
  if (entries[2]?.kind === "text") assert.equal(entries[2].text, "All green.")
  assert.equal(entries[3]?.kind, "step")
  assert.equal(entries[4]?.kind, "cap")

  const reset = mergeSessionLogLines(merged, [{ ts: "2026-12-20T04:01:00Z", id: "m2", type: "text", add: "Fresh" }], true)
  assert.equal(reset.length, 1)
  assert.equal(reset[0]?.id, "m2")
})

test("overlapping HTTP more keeps SSE text and reasoning and still updates running tools", () => {
  const ts = "2026-12-20T04:00:00Z"
  const prior: SessionLogLine[] = [
    { ts, id: "m1", type: "text", add: "Hello" },
    { ts, id: "r1", type: "reasoning", add: "Think" },
    { ts, id: "t1", type: "tool", tool: "shell", status: "running", target: "npm test" },
  ]
  const sse = mergeSessionLogLines(prior, [{ ts, id: "m1", type: "text", add: " world" }], false)
  const raced = mergeFetchedSessionLog(30, sse, 10, {
    next: 40,
    gen: "g1",
    lines: [
      { ts, id: "m1", type: "text", add: "Hello world" },
      { ts, id: "r1", type: "reasoning", add: "Think" },
      { ts, id: "t1", type: "tool", tool: "shell", status: "completed", target: "npm test", exit: 0 },
      { ts, id: "m2", type: "text", add: "tail" },
    ],
  }, false, "g1")
  assert.equal(raced.cursor, 30)
  assert.equal(raced.retryMore, true)
  assert.deepEqual(raced.lines.filter((line) => line.type === "text").map((line) => line.type === "text" ? line.add : ""), ["Hello", " world"])
  assert.deepEqual(raced.lines.filter((line) => line.type === "reasoning").map((line) => line.type === "reasoning" ? line.add : ""), ["Think"])
  const tool = raced.lines.find((line) => line.type === "tool")
  assert.equal(tool?.type === "tool" ? tool.status : "", "completed")
  assert.equal(tool?.type === "tool" ? tool.exit : -1, 0)

  const caughtUp = mergeFetchedSessionLog(30, sse, 30, {
    next: 40,
    lines: [{ ts, id: "m2", type: "text", add: "tail" }],
  }, false, "g1")
  assert.equal(caughtUp.retryMore, false)
  assert.equal(caughtUp.cursor, 40)
  assert.equal(caughtUp.lines.filter((line) => line.type === "text").length, 3)

  const stale = mergeFetchedSessionLog(30, sse, 10, { next: 30, lines: [] }, false, "g1")
  assert.equal(stale.retryMore, false)
  assert.equal(stale.cursor, 30)
  assert.equal(stale.lines, sse)
})

test("legacy session pages keep cursor at 0 and the sheet notices name the gate config", () => {
  const ts = "2026-12-20T04:00:00Z"
  const prior: SessionLogLine[] = [{ ts, id: "t1", type: "tool", tool: "read", status: "completed", target: "a.ts" }]
  const incoming: SessionLogLine[] = [{ ts, id: "t2", type: "tool", tool: "shell", status: "completed", target: "npm test" }]
  const page = { next: 40, legacy: true, lines: incoming }
  const merged = mergeFetchedSessionLog(12, prior, 0, page, false)
  assert.equal(merged.cursor, 0)
  assert.equal(merged.retryMore, false)
  assert.deepEqual(merged.lines.map((line) => line.id), ["t1", "t2"])
  const replaced = mergeFetchedSessionLog(12, prior, 0, page, true)
  assert.equal(replaced.cursor, 0)
  assert.deepEqual(replaced.lines.map((line) => line.id), ["t2"])
  assert.notEqual(replaced.lines, page.lines)
  assert.equal(LEGACY_SESSION_NOTICE, "Older session — showing recorded tool calls only.")
  assert.equal(sessionGateNotice({ text: true, reasoning: true, output: true }), "")
  assert.match(sessionGateNotice({ text: false, reasoning: true, output: false }), /agent messages, tool output/)
  assert.match(sessionGateNotice({ text: false, reasoning: true, output: false }), /observability\.show in \.board\/config\.yaml/)
})

test("activity and needs filter chips use the visible label as the accessible name", () => {
  const activity = readFileSync(new URL("../../apps/openboard/src/activity/ActivityView.tsx", import.meta.url), "utf8")
  const needs = readFileSync(new URL("../../apps/openboard/src/needs/NeedsView.tsx", import.meta.url), "utf8")
  assert.match(activity, /<SegmentedControl[\s\S]*?accessibilityLabel="Activity range"[\s\S]*?ACTIVITY_RANGES/)
  assert.match(activity, /accessibilityLabel=\{label\}/)
  assert.match(needs, /accessibilityLabel=\{`\$\{row\.label\} \$\{row\.count\}`\}/)
  assert.match(activity, /value=\{query\.range\}/)
  assert.match(needs, /accessibilityState=\{\{ selected: active === row\.id \}\}/)
})

test("reconcileActivityRoute preserves draft search when drawer, range, or filter params change", () => {
  const base = { query: { range: "24h" as const, filter: "all" as const, q: "" }, session: null, card: null }
  const withSession = { ...base, session: "s-build-1" }
  assert.deepEqual(reconcileActivityRoute(base, withSession, "retry"), { queryChanged: false, qChanged: false, text: "retry" })
  const withRange = { query: { range: "7d" as const, filter: "problems" as const, q: "" }, session: "s-build-1", card: null }
  assert.deepEqual(reconcileActivityRoute(withSession, withRange, "retry"), { queryChanged: true, qChanged: false, text: "retry" })
  const withQuery = { query: { range: "7d" as const, filter: "all" as const, q: "timeout" }, session: "s-build-1", card: null }
  assert.deepEqual(reconcileActivityRoute(withRange, withQuery, "retry"), { queryChanged: true, qChanged: true, text: "timeout" })
})

test("nextActivitySyncAction gives incoming navigation precedence over stale local state", () => {
  const prev = DEFAULT_ACTIVITY_ROUTE
  const incoming = { query: { range: "7d" as const, filter: "problems" as const, q: "builder" }, session: "s-build-2", card: null }
  const staleLocal = { query: { range: "24h" as const, filter: "all" as const, q: "" }, session: "s-build-1", card: null }
  assert.deepEqual(nextActivitySyncAction(prev, incoming, staleLocal, ""), { action: "apply-incoming", queryChanged: true, qChanged: true, text: "builder" })
  const rangeOnly = { query: { range: "7d" as const, filter: "all" as const, q: "" }, session: null, card: null }
  assert.deepEqual(nextActivitySyncAction(prev, rangeOnly, prev, "retry"), { action: "apply-incoming", queryChanged: true, qChanged: false, text: "retry" })
  const committed = { query: { range: "24h" as const, filter: "all" as const, q: "builder" }, session: null, card: null }
  assert.equal(nextActivitySyncAction(prev, prev, committed, "builder ").action, "set-params")
  assert.deepEqual(nextActivitySyncAction(prev, committed, committed, "builder ", committed), { action: "ack-local" })
  assert.deepEqual(nextActivitySyncAction(prev, committed, committed, "builder "), { action: "apply-incoming", queryChanged: true, qChanged: true, text: "builder" })
  assert.deepEqual(nextActivitySyncAction(incoming, incoming, incoming, "builder"), { action: "noop" })
  const localEdit = { ...incoming, session: null }
  assert.equal(nextActivitySyncAction(incoming, incoming, localEdit).action, "set-params")
  const openCard = { ...DEFAULT_ACTIVITY_ROUTE, card: "T-2" }
  assert.equal(nextActivitySyncAction(prev, prev, openCard).action, "push-params")
  const switchCard = { ...openCard, card: "T-3" }
  assert.equal(nextActivitySyncAction(openCard, openCard, switchCard).action, "push-params")
  assert.equal(nextActivitySyncAction(openCard, openCard, { ...openCard, card: null }).action, "set-params")
  const activity = readFileSync(new URL("../../apps/openboard/src/activity/ActivityView.tsx", import.meta.url), "utf8")
  assert.match(activity, /push-params/)
  assert.match(activity, /router\.push\(\{ pathname: "\/activity"/)
})

test("activity search draft round-trip keeps trailing space across local URL ack", () => {
  const prev = DEFAULT_ACTIVITY_ROUTE
  const typed = "builder "
  const committed = { query: { range: "24h" as const, filter: "all" as const, q: "builder" }, session: null, card: null }
  const write = nextActivitySyncAction(prev, prev, committed, typed)
  assert.equal(write.action, "set-params")
  const pending = committed
  const echo = nextActivitySyncAction(prev, committed, committed, typed, pending)
  assert.deepEqual(echo, { action: "ack-local" })
  const afterAck = nextActivitySyncAction(committed, committed, committed, typed, null)
  assert.deepEqual(afterAck, { action: "noop" })
  assert.equal(typed, "builder ")
})

test("drawer ack still writes a search that committed in the same turn", () => {
  const prev = DEFAULT_ACTIVITY_ROUTE
  const drawerWrite = { ...DEFAULT_ACTIVITY_ROUTE, session: "s-build-1" }
  const withSearch = { query: { range: "24h" as const, filter: "all" as const, q: "builder" }, session: "s-build-1", card: null }
  const echo = nextActivitySyncAction(prev, drawerWrite, withSearch, "builder ", drawerWrite)
  assert.deepEqual(echo, { action: "ack-local" })
  const follow = nextActivitySyncAction(drawerWrite, drawerWrite, withSearch, "builder ", null)
  assert.equal(follow.action, "set-params")
  if (follow.action === "set-params") {
    assert.equal(follow.params.q, "builder")
    assert.equal(follow.params.session, "s-build-1")
  }
  const activity = readFileSync(new URL("../../apps/openboard/src/activity/ActivityView.tsx", import.meta.url), "utf8")
  assert.match(activity, /ack-local[\s\S]*nextActivitySyncAction\(incomingRoute, incomingRoute, local/)
})

test("activityHourBars scales 24 hourly buckets from summary data", () => {
  const bars = activityHourBars({ perHour: [0, 0, 4, 0, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] })
  assert.equal(bars.length, 24)
  assert.equal(bars[2]?.minutes, 4)
  assert.equal(bars[4]?.minutes, 12)
  assert.equal(bars[4]?.height, 100)
  assert.equal(bars[2]?.height, 33)
  assert.equal(bars[0]?.stub, true)
  assert.equal(bars[4]?.stub, false)
  const empty = hourChart([{ minutes: 0 }, { minutes: 0 }])
  assert.equal(empty.empty, true)
  assert.equal(empty.bars.every((bar) => bar.stub), true)
  const activity = readFileSync(new URL("../../apps/openboard/src/activity/ActivityView.tsx", import.meta.url), "utf8")
  assert.match(activity, /activityHourBars\(summary\)/)
  assert.doesNotMatch(activity, /Array\.from\(\{ length: 24 \}/)
  assert.doesNotMatch(activity, /<div className="feed-row" \/>/)
})

test("filtered navigation applies incoming drawer close over unacked local open", () => {
  const prev = DEFAULT_ACTIVITY_ROUTE
  const localOpen = { ...DEFAULT_ACTIVITY_ROUTE, session: "s-build-1" }
  const write = nextActivitySyncAction(prev, prev, localOpen, "retry ")
  assert.equal(write.action, "set-params")
  if (write.action === "set-params") assert.equal(write.params.session, "s-build-1")
  const filtered = { query: { range: "24h" as const, filter: "all" as const, q: "builder" }, session: null, card: null }
  const step = nextActivitySyncAction(prev, filtered, localOpen, "retry ", localOpen)
  assert.deepEqual(step, { action: "apply-incoming", queryChanged: true, qChanged: true, text: "builder" })
  const applied = { query: filtered.query, session: filtered.session, card: filtered.card }
  assert.deepEqual(activityRouteParams(applied.query, applied.session, applied.card), {
    range: "", filter: "", q: "builder", session: "", card: "",
  })
  assert.equal(nextActivitySyncAction(filtered, filtered, applied, "builder").action, "noop")
  const rangeOnly = { query: { range: "7d" as const, filter: "all" as const, q: "" }, session: null, card: null }
  assert.deepEqual(nextActivitySyncAction(prev, rangeOnly, localOpen, "retry ", localOpen), {
    action: "apply-incoming", queryChanged: true, qChanged: false, text: "retry ",
  })
  const activity = readFileSync(new URL("../../apps/openboard/src/activity/ActivityView.tsx", import.meta.url), "utf8")
  assert.match(activity, /setSessionId\(incomingRoute\.session\)/)
  assert.match(activity, /setCardId\(incomingRoute\.card\)/)
})
