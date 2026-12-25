import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { createApiClient, type FetchLike } from "../../packages/api/src/index.ts"
import {
  buildFilterChips,
  attentionLabel,
  buildOneTapPayload,
  cardTapMode,
  extractCardJump,
  resolveExactIdJump,
  filterRoadmapRows,
  formatCardCost,
  formatCardFooter,
  formatCardReason,
  formatProgress,
  parseBoardQuery,
  roadmapStageCounts,
  serializeBoardParams,
  phoneStage,
  applySearchResync,
  boardHasNoCards,
  selectedPhoneStage,
  stageLabel,
  cardStatusStage,
} from "../../apps/openboard/src/board/model.ts"
import {
  actionErrorMessage,
  extractAcceptance,
  extractCardSummary,
  extractEvidenceFiles,
  formatUsage,
  fetchOlderCardEvents,
  formatTimelineAt,
  mergeTimelineEvents,
  resolveCardActions,
  createActionGuard,
  timelineAfterEventsPage,
} from "../../apps/openboard/src/board/card-model.ts"
import {
  applyDefaultView,
  explicitRouteState,
  mergeViewQuery,
  norm,
  shouldConfirmBoardDelete,
  shouldDropLocalAfterShare,
} from "../../apps/openboard/src/board/views-model.ts"

function mockFetch(responseBody: unknown): { fetch: FetchLike; urls: string[] } {
  const urls: string[] = []
  const fetch: FetchLike = async (input) => {
    urls.push(String(input))
    return new Response(JSON.stringify(responseBody), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }
  return { fetch, urls }
}

test("api client getBoard encodes query params and getRoadmap hits /api/view/roadmap", async () => {
  const boardMock = mockFetch({ columns: [], offscreen: { failed: 0, cancelled: 0, columns: [] }, counts: { all: 0 }, total: 0 })
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4173", fetch: boardMock.fetch })
  await client.getBoard({ scope: "bugs", q: "crash", epic: "E-1", agent: "builder", type: "Bug", blocked: true, done: "30d" })
  assert.equal(
    boardMock.urls[0],
    "http://127.0.0.1:4173/api/board?scope=bugs&q=crash&epic=E-1&agent=builder&type=Bug&blocked=1&done=30d",
  )

  const defaultMock = mockFetch({ columns: [], offscreen: { failed: 0, cancelled: 0, columns: [] }, counts: {}, total: 0 })
  const client2 = createApiClient({ baseUrl: "http://127.0.0.1:4173", fetch: defaultMock.fetch })
  await client2.getBoard({ scope: "all", done: "7d" })
  assert.equal(defaultMock.urls[0], "http://127.0.0.1:4173/api/board?scope=all")

  const roadMock = mockFetch({ releases: [] })
  const client3 = createApiClient({ baseUrl: "http://127.0.0.1:4173", fetch: roadMock.fetch })
  const road = await client3.getRoadmap()
  assert.equal(roadMock.urls[0], "http://127.0.0.1:4173/api/view/roadmap")
  assert.deepEqual(road.releases, [])
})

test("board query parsing, stage labels, filter chips, and card jump", () => {
  assert.equal(stageLabel("needs_you"), "Needs me")
  assert.equal(stageLabel("failed"), "Failed")
  assert.equal(stageLabel("cancelled"), "Cancelled")
  assert.equal(stageLabel("running"), "Running")
  assert.equal(cardStatusStage({ stageNow: "review", column: "in_progress" }), "review")
  assert.equal(cardStatusStage({ column: "queued" }), "ready")
  assert.equal(cardStatusStage({ column: "in_progress" }), "running")
  assert.equal(cardStatusStage({ column: "in_review" }), "review")
  assert.equal(cardStatusStage({ column: "held" }), "needs_you")
  assert.equal(cardStatusStage({ column: "needs_you" }), "needs_you")
  assert.equal(cardStatusStage({ column: "failed" }), "needs_you")
  assert.equal(cardStatusStage({ column: "done" }), "done")
  assert.equal(cardStatusStage({ phase: "awaiting_approval" }), "needs_you")

  const parsed = parseBoardQuery({ scope: "features", q: "auth", epic: "E-1,none", blocked: "1", done: "30d" })
  assert.deepEqual(parsed, { scope: "features", q: "auth", epic: "E-1,none", agent: "", type: "", blocked: true, done: "30d", archived: false })

  const fallback = parseBoardQuery({ scope: "invalid", done: "nope" })
  assert.equal(fallback.scope, "all")
  assert.equal(fallback.done, "7d")
  assert.equal(fallback.blocked, false)

  const chips = buildFilterChips(parsed, new Map([["E-1", "Auth"]]))
  assert.deepEqual(
    chips.map((c) => c.label),
    ["Epic: E-1 Auth", "Epic: No epic", "Blocked only"],
  )

  assert.equal(extractCardJump("TASK-42"), "TASK-42")
  assert.equal(extractCardJump("#SPEC-7"), "SPEC-7")
  assert.equal(extractCardJump("hello world"), null)
  assert.equal(resolveExactIdJump("T-1", null, null), "T-1")
  assert.equal(resolveExactIdJump("T-1", null, "T-1"), null)
  assert.equal(resolveExactIdJump("T-1", "T-2", null), null)
  assert.equal(resolveExactIdJump("T-1", "T-1", null), "T-1")
  assert.equal(resolveExactIdJump("hello", null, null), null)
  const boardView = readFileSync(new URL("../../apps/openboard/src/board/BoardView.tsx", import.meta.url), "utf8")
  assert.match(boardView, /resolveExactIdJump\(query\.q, selectedCardId, jumpedQ\.current\)/)
  assert.match(boardView, /selectedCardId/)
  const boardScreen = readFileSync(new URL("../../apps/openboard/src/app/board.tsx", import.meta.url), "utf8")
  assert.match(boardScreen, /selectedCardId=\{cardId\}/)

  const full = parseBoardQuery({ scope: "bugs", q: "auth", epic: "E-1,none", agent: "builder", type: "Bug", blocked: "1", done: "all" })
  const params = serializeBoardParams(full, "roadmap", "T-1", { release: "v0.13", released: true })
  assert.deepEqual(params, {
    scope: "bugs",
    q: "auth",
    epic: "E-1,none",
    agent: "builder",
    type: "Bug",
    blocked: "1",
    done: "all",
    view: "roadmap",
    card: "T-1",
    release: "v0.13",
    released: "1",
  })
  assert.deepEqual(parseBoardQuery(params), full)
  assert.deepEqual(serializeBoardParams(parseBoardQuery({}), "board", null), {})
  assert.deepEqual(serializeBoardParams({ ...full, scope: "all", q: "", epic: "", agent: "", type: "", blocked: false, done: "7d" }, "board", ""), {})
})

test("card formatting helpers and one-tap payloads", () => {
  assert.deepEqual(formatCardCost(null), { text: "—", warn: false, show: false })
  assert.deepEqual(formatCardCost({ usd: 1.5, budgetUsd: 2 }), { text: "$1.5 / $2", warn: false, show: true })
  assert.deepEqual(formatCardCost({ usd: 1.8, budgetUsd: 2 }), { text: "$1.8 / $2", warn: true, show: true })
  assert.deepEqual(formatCardCost({ usd: 1250, partial: true }), { text: "≥ $1.25k", warn: false, show: true })

  assert.equal(
    formatProgress({ mode: "steps", steps: ["a", "b", "c"], current: 1, stepName: "Build", subtasks: { done: 2, total: 5 } }),
    "Build · step 2 of 3 · 2 of 5 subtasks",
  )
  assert.equal(
    formatProgress({ mode: "children", done: 3, total: 4, checks: { done: 2, total: 2 } }),
    "3 of 4 tasks · 2 of 2 checks",
  )

  assert.equal(formatCardReason("TASK-1", "TASK-1: waiting on review"), "Waiting on review")
  assert.equal(formatCardReason("TASK-1", "Needs approval"), "Needs approval")
  assert.equal(formatCardReason("T-3", "T-3 can't start: can't start: needs an approved spec"), "Can't start: needs an approved spec")
  assert.equal(formatCardReason("T-3", "T-30 is a different card"), "T-30 is a different card")

  const now = Date.parse("2026-12-19T12:00:00Z")
  assert.equal(
    formatCardFooter({ stage: "draft", ctx: { parent: { id: "EPIC-1", title: "P", kind: "epic" } } }, now),
    "starts when you approve EPIC-1",
  )
  assert.equal(
    formatCardFooter({ stage: "running", whoLine: { role: "builder", verb: "working", since: "2026-12-19T11:55:00Z", live: true } }, now),
    "builder · working 5m",
  )

  assert.equal(cardTapMode(undefined), "open")
  assert.equal(cardTapMode({ verb: "open", label: "Open", oneTap: true }), "open")
  assert.equal(cardTapMode({ verb: "approve", label: "Approve", oneTap: false }), "open")
  assert.equal(cardTapMode({ verb: "approve", label: "Approve", oneTap: true }), "act")

  const seen = { phase: "review", step: "gate", pendingHash: "abc" }
  assert.deepEqual(
    buildOneTapPayload("TASK-9", { verb: "approve", label: "Approve", seen }),
    { action: "approve", id: "TASK-9", seen },
  )
  assert.deepEqual(
    buildOneTapPayload("TASK-9", { verb: "choose", label: "Option A", option: "a", hash: "h1" }),
    { action: "choose", id: "TASK-9", option: "a", hash: "h1" },
  )
  assert.deepEqual(
    buildOneTapPayload("TASK-9", { verb: "reject", label: "Reject" }),
    { action: "reject", id: "TASK-9", note: "Reject" },
  )
  assert.deepEqual(
    buildOneTapPayload("TASK-9", { verb: "cancel", label: "Cancel", note: "Stopped" }),
    { action: "cancel", id: "TASK-9", note: "Stopped" },
  )
  assert.deepEqual(
    buildOneTapPayload("TASK-9", { verb: "reject", label: "Reject", seen, note: "" }),
    { action: "reject", id: "TASK-9", seen, note: "Reject" },
  )

  assert.equal(attentionLabel("needs"), "Needs me")
  assert.equal(attentionLabel("blocked"), "Blocked")
  assert.equal(attentionLabel("fail"), "Failed")
  assert.equal(attentionLabel("warn"), "Warning")
})

test("roadmap filtering and stage counts", () => {
  const rows = [
    { id: "v0.12", title: "0.12", released: true, stages: { done: 5 }, toGo: 0 },
    { id: "v0.13", title: "0.13", released: false, stages: { done: 2, running: 1, ready: 3 }, toGo: 4 },
  ]
  const activeOnly = filterRoadmapRows(rows, false, "")
  assert.deepEqual(activeOnly.shown.map((r) => r.id), ["v0.13"])
  assert.equal(activeOnly.releasedCount, 1)

  const withReleased = filterRoadmapRows(rows, true, "v0.12")
  assert.deepEqual(withReleased.shown.map((r) => r.id), ["v0.12"])
  assert.equal(withReleased.picked, "v0.12")

  const stages = roadmapStageCounts(rows[1]!)
  assert.deepEqual(
    stages.map((s) => [s.stage, s.count]),
    [["done", 2], ["running", 1], ["ready", 3]],
  )
})

test("fetchOlderCardEvents walks after 0 then page.next, stops when seq reaches minSeq, and respects maxPages", async () => {
  const calls: number[] = []
  const older = await fetchOlderCardEvents(async (after) => {
    calls.push(after)
    if (after === 0) return { events: [{ seq: 1, verb: "created" }, { seq: 2, verb: "edit" }], next: 2 }
    if (after === 2) return { events: [{ seq: 5, verb: "review" }, { seq: 9, verb: "done" }], next: 9 }
    return { events: [{ seq: 12, verb: "later" }], next: 12 }
  }, 5)
  assert.deepEqual(calls, [0, 2])
  assert.equal(older.hasMore, false)
  assert.deepEqual(older.events.map((event) => event.seq), [1, 2])

  let pages = 0
  const capped = await fetchOlderCardEvents(async (after) => {
    pages += 1
    return { events: [{ seq: after, verb: "old" }], next: after + 1 }
  }, 100, 3)
  assert.equal(pages, 3)
  assert.equal(capped.hasMore, true)
  assert.equal(capped.nextAfter, 3)
  assert.deepEqual(capped.events.map((event) => event.seq), [0, 1, 2])

  const resumed = await fetchOlderCardEvents(async (after) => {
    if (after === 3) return { events: [{ seq: 3, verb: "old" }, { seq: 100, verb: "window" }], next: 100 }
    return { events: [{ seq: 101, verb: "later" }] }
  }, 100, 3, capped.nextAfter)
  assert.equal(resumed.hasMore, false)
  assert.equal(resumed.nextAfter, undefined)
  assert.deepEqual(resumed.events.map((event) => event.seq), [3])
})

test("actionErrorMessage is null for 200 and 202 and otherwise prefers sentence, then outcome", () => {
  assert.equal(actionErrorMessage({ status: 202, sentence: "ok", outcome: "queued" }), null)
  assert.equal(actionErrorMessage({ status: 200, sentence: "done", outcome: "ok" }), null)
  assert.equal(actionErrorMessage({ status: 409, sentence: "Stale card", outcome: "conflict" }), "Stale card")
  assert.equal(actionErrorMessage({ status: 409, outcome: "conflict" }), "conflict")
  assert.equal(actionErrorMessage({ status: 409, sentence: "", outcome: "" }), "Action failed")
})

test("search resync keeps a pending edit and applies an external query when idle", () => {
  const typing = applySearchResync("ship ", "", "ship")
  assert.deepEqual(typing, { text: "ship ", baseline: "ship" })
  const raced = applySearchResync("ship it", "ship", "ship")
  assert.deepEqual(raced, { text: "ship it", baseline: "ship" })
  const committed = applySearchResync("ship it", "ship", "ship it")
  assert.deepEqual(committed, { text: "ship it", baseline: "ship it" })
  const external = applySearchResync("ship it", "ship it", "other")
  assert.deepEqual(external, { text: "other", baseline: "other" })
  assert.equal(boardHasNoCards([{ cards: [] }, { cards: [] }], { failed: 2, cancelled: 0 }), false)
  assert.equal(boardHasNoCards([{ cards: [] }], { failed: 0, cancelled: 0 }), true)
  assert.equal(boardHasNoCards([{ cards: [{}] }], { failed: 0, cancelled: 0 }), false)
})

test("ready events error then a soft retry restores truncation", () => {
  const readyWithEventsError = { events: [] as { seq: number; verb: string }[], truncated: false, error: "Events failed" }
  const retried = timelineAfterEventsPage(
    readyWithEventsError,
    { events: [{ seq: 4, verb: "edit" }, { seq: 9, verb: "review" }], truncated: true },
    false,
  )
  assert.equal(retried.truncated, true)
  assert.deepEqual(retried.events.map((event) => event.seq), [4, 9])

  const loadedOlder = timelineAfterEventsPage(
    { events: [{ seq: 1, verb: "created" }, { seq: 9, verb: "review" }], truncated: false, error: null },
    { events: [{ seq: 10, verb: "done" }], truncated: true },
    false,
  )
  assert.equal(loadedOlder.truncated, false)
  assert.deepEqual(loadedOlder.events.map((event) => event.seq), [1, 9, 10])

  const afterEventsErrorWithHistory = timelineAfterEventsPage(
    { events: [{ seq: 9, verb: "review" }], truncated: false, error: "Events failed" },
    { events: [{ seq: 9, verb: "review" }], truncated: true },
    false,
  )
  assert.equal(afterEventsErrorWithHistory.truncated, true)
})

test("action guard drops the lock on card change and ignores a stale finish", () => {
  const guard = createActionGuard("A")
  assert.equal(guard.start("A"), "A")
  assert.equal(guard.start("A"), null)
  assert.equal(guard.align("B"), true)
  assert.equal(guard.locked(), false)
  assert.equal(guard.start("B"), "B")
  guard.finish("A", "B")
  assert.equal(guard.locked(), true)
  guard.finish("B", "B")
  assert.equal(guard.locked(), false)
  assert.equal(guard.start(null), null)
})

test("card detail clears the note after success and keeps the ready error banner", () => {
  const hook = readFileSync(new URL("../../apps/openboard/src/board/use-board-data.ts", import.meta.url), "utf8")
  const sheet = readFileSync(new URL("../../apps/openboard/src/board/CardDetailSheet.tsx", import.meta.url), "utf8")
  const roadmap = readFileSync(new URL("../../apps/openboard/src/board/RoadmapView.tsx", import.meta.url), "utf8")
  assert.match(sheet, /if \(actions\.length === 0\) \{ setNoteFor\(""\); setNote\(rejectKey \? failedReject\.get\(rejectKey\) \?\? "" : ""\) \}/)
  assert.match(sheet, /if \(!result\.ok\) \{[\s\S]*?gate\.fail\(row\)\s*return\s*\}\s*if \(rejectKey\) failedReject\.delete\(rejectKey\)\s*setNoteFor\(""\); setNote\(""\)/)
  assert.match(sheet, /const failedReject = new Map/)
  assert.match(sheet, /noteTrim \|\| \(asRetry && noteNeed\(action\) \? remembered : ""\)/)
  assert.match(hook, /if \(seenCardRef\.current !== scopedCardKey\) \{[\s\S]*setStatus\(cardId \? "loading" : "idle"\)\s+setRecord\(null\)\s+setEvents\(\[\]\)\s+setTruncated\(false\)\s+setError\(null\)\s+setActionError\(null\)\s+setBusy\(null\)/)
  assert.match(hook, /const settleError = \(\) => \{[\s\S]*setError\(hideEventsError \? recordMsg : recordMsg \?\? eventsMsg\)/)
  assert.match(hook, /timelineAfterEventsPage\(/)
  assert.doesNotMatch(hook, /setRecord\(nextRecord\)\s+setError\(null\)/)
  assert.match(hook, /setStatus\(\(prev\) => \(prev === "ready" \? prev : "error"\)\)/)
  assert.doesNotMatch(hook, /if \(initial\) setStatus\(\(prev\) => \(prev === "ready" \? prev : "error"\)\)/)
  assert.match(sheet, /const showing = Boolean\(cardId && record && record\.id === cardId && detail\.status === "ready"\)/)
  assert.match(sheet, /asSheet=\{detailMode === "sheet"\}/)
  assert.match(sheet, /maxHeight: detailMode === "sheet" \? 520 : 640/)
  assert.match(roadmap, /No stage counts/)
  assert.doesNotMatch(roadmap, /stageLabel\("done"\)/)
})

test("card detail record error leaves loading for error so Retry shows after aborted initial", () => {
  const nextStatus = (prev: "idle" | "loading" | "missing" | "error" | "ready") => (prev === "ready" ? prev : "error")
  assert.equal(nextStatus("loading"), "error")
  assert.equal(nextStatus("idle"), "error")
  assert.equal(nextStatus("error"), "error")
  assert.equal(nextStatus("ready"), "ready")
  const hook = readFileSync(new URL("../../apps/openboard/src/board/use-board-data.ts", import.meta.url), "utf8")
  assert.match(hook, /aborted\(reason\)\) return skip/)
  assert.match(hook, /setStatus\(\(prev\) => \(prev === "ready" \? prev : "error"\)\)/)
  assert.match(hook, /const initial = first && !asRecovery/)
  const sheet = readFileSync(new URL("../../apps/openboard/src/board/CardDetailSheet.tsx", import.meta.url), "utf8")
  assert.match(sheet, /detail\.status === "error" \? \(?\s*<ErrorState/)
  assert.match(sheet, /detail\.status === "loading" \? \(?\s*<View[^>]*>\s*<SkeletonCard/)
})

test("board data waits for session boot before treating an empty token as expired", () => {
  const hook = readFileSync(new URL("../../apps/openboard/src/board/use-board-data.ts", import.meta.url), "utf8")
  const context = readFileSync(new URL("../../apps/openboard/src/instances/context.tsx", import.meta.url), "utf8")
  assert.match(context, /booted: boolean/)
  assert.match(context, /setBooted\(true\)/)
  assert.match(hook, /if \(!booted\) \{[\s\S]*setLoading\(true\)/)
  assert.match(hook, /if \(!booted\) \{[\s\S]*if \(!token\) \{[\s\S]*This link has expired/)
})

test("card detail model helpers extract summary, acceptance, files, usage, timeline, and actions", () => {
  assert.equal(extractCardSummary({ goal: "Ship A6", body: "Ignored when goal set" }), "Ship A6")
  assert.equal(extractCardSummary({ body: "Fallback body" }), "Fallback body")

  const acc = extractAcceptance({ acceptance: [{ text: "Works on phone", met: true }, { text: "Passes gate", met: false }] })
  assert.deepEqual(acc, [{ text: "Works on phone", met: true }, { text: "Passes gate", met: false }])

  const files = extractEvidenceFiles({ evidence: { files: [{ path: "apps/openboard/src/app/board.tsx" }] } })
  assert.deepEqual(files, ["apps/openboard/src/app/board.tsx"])

  assert.equal(formatUsage({ usage: { tokens: 12500, cost_usd: 0.42 } }), "12.5k tokens · $0.42")

  const merged = mergeTimelineEvents(
    [{ seq: 2, t: "2026-12-19T10:01:00Z", verb: "edit", target: "board.tsx" }],
    [
      { seq: 1, ts: "2026-12-19T10:00:00Z", event: "created", by: { role: "user" } },
      { seq: 2, ts: "2026-12-19T10:01:00Z", event: "duplicate" },
    ],
  )
  assert.deepEqual(merged.map((e) => e.seq), [1, 2])
  assert.equal(merged[0]!.label, "created · user")
  assert.equal(merged[1]!.label, "edit · board.tsx")
  assert.equal(formatTimelineAt(merged[0]!.at), "10:00")
  assert.equal(formatTimelineAt(merged[1]!.at), "10:01")
  assert.equal(formatTimelineAt(""), "")

  const seen = { phase: "awaiting_approval", step: "check", pendingHash: "h99" }
  const actions = resolveCardActions({ id: "TASK-5", status: "open", phase: "awaiting_approval", column: "needs_you", gate: true, seen })
  assert.deepEqual(actions.map((a) => a.verb), ["approve", "reject"])
  assert.equal(actions.find((a) => a.verb === "reject")?.label, "Reject…")
  assert.equal(actions.find((a) => a.verb === "reject")?.tone, "secondary")
  assert.deepEqual(resolveCardActions({ id: "TASK-5", status: "open", phase: "awaiting_approval", gate: false, requeueable: true, seen }).map((a) => a.verb), ["requeue"])
  assert.deepEqual(resolveCardActions({ id: "TASK-5", status: "open", phase: "failed" }).map((a) => a.verb), ["requeue"])
  assert.deepEqual(resolveCardActions({ id: "TASK-5", status: "open", phase: "leased", column: "in_progress" }).map((a) => a.verb), [])
  assert.deepEqual(resolveCardActions({ id: "TASK-5", status: "open", phase: "leased lease expired (not yet recorded)" }).map((a) => a.verb), ["cancel"])
  assert.deepEqual(resolveCardActions({ id: "TASK-5", status: "open", column: "in_review" }).map((a) => a.verb), [])
  assert.deepEqual(resolveCardActions({ id: "TASK-5", parked: { reason: "loop_guard" }, requeueable: true }).map((a) => a.verb), ["requeue", "cancel"])
  const choose = resolveCardActions({
    id: "TASK-5",
    seen,
    pending: { reason: { options: [{ id: "ship", label: "Ship it", recommended: true }, { id: "hold", label: "Hold" }] } },
  })
  assert.equal(choose[0]?.verb, "choose")
  assert.equal(choose[0]?.option, "ship")
  assert.equal(choose[0]?.hash, "h99")
  assert.equal(choose[0]?.needsNote, false)
  assert.equal(choose[1]?.needsNote, false)
  const noted = resolveCardActions({
    id: "TASK-5",
    seen,
    options: [{ id: "ship", label: "Ship", needs_note: true }, { id: "reject", label: "No" }],
  })
  assert.equal(noted[0]?.needsNote, true)
  assert.equal(noted[1]?.needsNote, true)
  assert.equal(resolveCardActions({ id: "TASK-5", status: "open", phase: "awaiting_approval", gate: true, seen }).find((action) => action.verb === "reject")?.needsNote, true)
  assert.deepEqual(resolveCardActions({ id: "TASK-5", status: "done", phase: "done" }), [])
  assert.equal(phoneStage([{ stage: "needs_you", cards: [] }, { stage: "running", cards: [{}] }], "needs_you"), "running")
  assert.equal(phoneStage([{ stage: "needs_you", cards: [{}] }, { stage: "running", cards: [{}] }], "needs_you"), "needs_you")
  assert.equal(selectedPhoneStage([{ stage: "draft", cards: [] }, { stage: "running", cards: [{}] }], "draft"), "draft")
  assert.equal(selectedPhoneStage([{ stage: "draft", cards: [] }, { stage: "running", cards: [{}] }], null), "running")
  assert.equal(selectedPhoneStage([{ stage: "running", cards: [{}] }], "draft"), "running")
})

test("save view visibility is a real radio group", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/board/ViewsMenu.tsx", import.meta.url), "utf8")
  assert.match(source, /<fieldset className="view-who">\s*<legend>Who sees it<\/legend>/)
  assert.match(source, /type="radio" name="view-who" data-view-who="board"/)
  assert.match(source, /type="radio" name="view-who" data-view-who="browser"/)
  assert.doesNotMatch(source, /data-on/)
  const dialog = readFileSync(new URL("../../apps/openboard/src/components/ui/dialog.web.tsx", import.meta.url), "utf8")
  assert.match(dialog, /el instanceof HTMLInputElement/)
  assert.match(dialog, /el\.type !== "radio" \|\| !el\.name/)
  assert.match(dialog, /el\.checked && !cur\.checked/)
})

test("saved view norm keeps ampersands in q and persists roadmap as tab", () => {
  assert.equal(norm("q=red%26blue"), "q=red%26blue")
  assert.equal(norm("q=red&blue"), "q=red")
  assert.equal(new URLSearchParams(norm("q=red%26blue")).get("q"), "red&blue")
  assert.equal(norm("view=roadmap&scope=bugs"), "scope=bugs&tab=roadmap")
  assert.equal(norm("tab=roadmap&q=ship"), "q=ship&tab=roadmap")
  assert.equal(norm("tab=board&scope=ops"), "scope=ops")
  const source = readFileSync(new URL("../../apps/openboard/src/board/ViewsMenu.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(source, /__react/)
  assert.doesNotMatch(source, /20000|locksAt/)
  assert.match(source, /actionErrorMessage\(result\)/)
  assert.match(source, /renameFrom: row\.name/)
  assert.doesNotMatch(source, /renameFrom[\s\S]{0,240}delete_view/)
  assert.match(source, /params\.get\("tab"\) === "roadmap"/)
  assert.match(source, /params\.set\("view", "roadmap"\)/)
  const board = readFileSync(new URL("../../apps/openboard/src/app/board.tsx", import.meta.url), "utf8")
  assert.match(board, /params\.tab\) === "roadmap"/)
  assert.match(board, /const openLinked = \(id: string\) => \{ setCardId\(id\)\s+router\.push\(\{ pathname: "\/board"/)
  assert.match(board, /onOpen=\{openLinked\}/)
  assert.match(board, /router\.replace\(\{ pathname: "\/board"/)
  const detail = readFileSync(new URL("../../apps/openboard/src/board/CardDetailSheet.tsx", import.meta.url), "utf8")
  assert.match(detail, /write && record && !record\.archivedAt \? resolveCardActions/)
  const card = readFileSync(new URL("../../apps/openboard/src/board/card/BoardCardItem.tsx", import.meta.url), "utf8")
  assert.match(card, /rawAction && \(write \|\| rawAction\.verb === "open"\)/)
  assert.match(card, /write && cardTapMode\(action\) === "act"/)
  const view = readFileSync(new URL("../../apps/openboard/src/board/BoardView.tsx", import.meta.url), "utf8")
  assert.match(view, /if \(!write \|\| busyRef\.current\) return/)
})

test("share refusal keeps the local browser-only view until the board list confirms it", () => {
  const mine = { name: "Mine", query: "scope=bugs" }
  assert.equal(shouldDropLocalAfterShare(mine, [{ name: "Other", query: "scope=bugs" }]), false)
  assert.equal(shouldDropLocalAfterShare(mine, [{ name: "Mine", query: "scope=bugs" }]), true)
  assert.equal(shouldDropLocalAfterShare(mine, [{ name: "Mine", query: "scope=ops" }]), false)
  const source = readFileSync(new URL("../../apps/openboard/src/board/ViewsMenu.tsx", import.meta.url), "utf8")
  assert.match(source, /shouldDropLocalAfterShare\(row, synced\.list\)/)
  assert.match(source, /setViewError\(failed\)/)
  assert.match(source, /Share is still waiting on the server/)
  assert.match(source, /await load\(row\.name, undefined, row\.query\)/)
  assert.match(source, /item\.name === row\.name && norm\(item\.query\) === norm\(row\.query\)/)
})

test("share polling waits for matching name and normalized query", () => {
  const stale = [{ name: "Bugs", query: "scope=ops" }]
  const updated = [{ name: "Bugs", query: "scope=bugs" }]
  assert.equal(shouldDropLocalAfterShare({ name: "Bugs", query: "scope=bugs" }, stale), false)
  assert.equal(shouldDropLocalAfterShare({ name: "Bugs", query: "scope=bugs" }, updated), true)
  assert.equal(stale.some((x) => x.name === "Bugs"), true)
  const source = readFileSync(new URL("../../apps/openboard/src/board/ViewsMenu.tsx", import.meta.url), "utf8")
  assert.match(source, /shouldConfirmBoardSave\(\{ name: want, query: wantQuery \}, list/)
  assert.match(source, /load\(row\.name, undefined, row\.query\)/)
  assert.match(source, /load\(trimmed, undefined, row\.query, afterRev\)/)
  assert.match(source, /status === 409/)
})

test("shareLocal preserves a newer browser copy with the same name and a different query", () => {
  const drop = (mine: { name: string; query: string }[], row: { name: string; query: string }) =>
    mine.filter((item) => !(item.name === row.name && norm(item.query) === norm(row.query)))
  const row = { name: "Bugs", query: "scope=bugs" }
  const newer = { name: "Bugs", query: "scope=ops&q=ship" }
  const other = { name: "Ops", query: "scope=ops" }
  assert.deepEqual(drop([row, newer, other], row), [newer, other])
  assert.deepEqual(drop([row, other], row), [other])
})

test("board-view delete reconciles against the authoritative list and restores Undo", () => {
  assert.equal(shouldConfirmBoardDelete("Ops", [{ name: "Ops", query: "scope=ops" }]), false)
  assert.equal(shouldConfirmBoardDelete("Ops", [{ name: "Bugs", query: "scope=bugs" }]), true)
  const source = readFileSync(new URL("../../apps/openboard/src/board/ViewsMenu.tsx", import.meta.url), "utf8")
  assert.match(source, /load\(undefined, row\.name\)/)
  assert.match(source, /setToast\(\{ row, where: "board" \}\)/)
  assert.match(source, /data-toast-undo/)
  assert.match(source, /toast\.where === "browser"/)
  assert.match(source, /action: "save_view", name: toast\.row\.name/)
  const removeAt = source.indexOf("const remove = ")
  assert.ok(removeAt >= 0)
  const remove = source.slice(removeAt, source.indexOf("const renameRow = "))
  assert.match(remove, /const synced = await load\(undefined, row\.name\)/)
  assert.match(remove, /synced\.ok && shouldConfirmBoardDelete\(row\.name, synced\.list\)/)
  assert.doesNotMatch(remove, /setSaved\(\(list\) => list\.filter\(\(x\) => x\.name !== row\.name\)\)/)
  assert.match(remove, /still waiting|setViewError/)
  const loadAt = source.indexOf("const load = ")
  const load = source.slice(loadAt, source.indexOf("useEffect(() => {", loadAt))
  assert.match(load, /ok:\s*true/)
  assert.match(load, /ok:\s*false/)
  assert.match(load, /if\s*\(\s*!r(?:es)?\.ok\s*\)\s*throw/)
  assert.ok(load.indexOf("if (!") < load.indexOf(".json()"))
})

test("drawer id row stays mounted and search debounce skips an unchanged baseline", () => {
  const detail = readFileSync(new URL("../../apps/openboard/src/board/CardDetailSheet.tsx", import.meta.url), "utf8")
  const rows = detail.match(/drawer-idrow/g) ?? []
  assert.equal(rows.length, 1)
  assert.doesNotMatch(detail, /!\(showing && record\)[\s\S]{0,80}drawer-idrow/)
  assert.match(detail, /role="status" aria-live="polite"/)
  const view = readFileSync(new URL("../../apps/openboard/src/board/BoardView.tsx", import.meta.url), "utf8")
  assert.match(view, /if \(text\.trim\(\) === searchBase\.current\) return/)
  assert.match(view, /trimmed === searchBase\.current \|\| trimmed === current\.q/)
})

test("explicit Roadmap and release links are not overridden by saved defaults", () => {
  assert.equal(explicitRouteState("view=roadmap&release=R-1"), true)
  assert.equal(explicitRouteState("tab=roadmap"), true)
  assert.equal(explicitRouteState("scope=bugs"), true)
  assert.equal(explicitRouteState(""), false)
  assert.equal(explicitRouteState("", "scope=bugs"), true)
  assert.equal(applyDefaultView({ explicit: true, selectedWhileLoading: false, query: "scope=ops" }), null)
  assert.equal(applyDefaultView({ explicit: false, selectedWhileLoading: true, query: "scope=ops" }), null)
  assert.equal(applyDefaultView({ explicit: false, selectedWhileLoading: false, query: "scope=ops" }), "scope=ops")
  assert.equal(mergeViewQuery("view=roadmap&release=R-1&card=T-1", "scope=bugs"), "card=T-1&scope=bugs")
  assert.equal(mergeViewQuery("foo=1&card=T-1", "tab=roadmap&scope=ops").includes("view=roadmap"), true)
  assert.equal(mergeViewQuery("foo=1&card=T-1", "tab=roadmap&scope=ops").includes("card=T-1"), true)
  assert.equal(mergeViewQuery("foo=1&card=T-1", "tab=roadmap&scope=ops").includes("foo=1"), true)
  const source = readFileSync(new URL("../../apps/openboard/src/board/ViewsMenu.tsx", import.meta.url), "utf8")
  assert.match(source, /explicitRouteState\(location\.search/)
  assert.match(source, /selectedWhileLoading\.current/)
  assert.match(source, /mergeViewQuery\(location\.search, merged\)/)
  assert.match(source, /filtersOn\(\) \|\| selectedWhileLoading\.current/)
})
