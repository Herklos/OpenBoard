import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { ApiError, createApiClient, type FetchLike, type Inbox, type NeedItem, type SettledRow, type Snapshot } from "../../packages/api/src/index.ts"
import { createActionGuard } from "../../apps/openboard/src/board/card-model.ts"
import {
  activeNeedsCount,
  buildAnswerPayload,
  buildApprovePayload,
  buildCancelPayload,
  buildChoosePayload,
  buildNeedFilters,
  buildOverrulePayload,
  buildRejectPayload,
  buildRequeuePayload,
  buildRunnerResumePayload,
  buildSettledAckPayload,
  classifyNeedSection,
  needActionKey,
  shouldKeepClickId,
  extractNeedsView,
  extractQueuedItems,
  extractRefusedItems,
  formatAge,
  isBulkApprovable,
  needMeta,
  needTitle,
  resolveNeedActions,
  runBulkApprove,
} from "../../apps/openboard/src/needs/model.ts"

const mockJson = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })

test("needs model classifies sections accurately across real server item shapes", () => {
  assert.equal(classifyNeedSection({ id: "runner:paused" }), "stuck")
  assert.equal(classifyNeedSection({ id: "TASK-1", parked: { reason: "loop_guard" } }), "stuck")
  assert.equal(classifyNeedSection({ id: "SPEC-1", gate: true, seen: { phase: "held", step: "review", pendingHash: "h1" } }), "approval")
  assert.equal(classifyNeedSection({ id: "TASK-2", requeueable: true, seen: { phase: "blocked", step: "build", pendingHash: "h2" } }), "question")
  assert.equal(classifyNeedSection({ id: "TASK-3", requeueable: true }), "blocked")
  assert.equal(classifyNeedSection({ id: "TASK-4", blocked: "waiting on API key" }), "blocked")
  assert.equal(classifyNeedSection({ id: "DEC-1", seen: { phase: "held", step: "decide", pendingHash: "h3" } }), "approval")
  assert.equal(classifyNeedSection({ id: "TASK-5", question: { ref: 1, text: "Which region?" } }), "question")
  assert.equal(classifyNeedSection({ id: "provider:openai" }), "stuck")
  assert.equal(classifyNeedSection({ id: "login:xai" }), "stuck")
  assert.equal(classifyNeedSection({ id: "breaker:builder" }), "stuck")
})

test("needs model extracts NeedsView, refused files, and queued inbox items", () => {
  const snapshot: Snapshot = {
    version: 1,
    write: true,
    views: {
      needs: {
        items: [{ id: "SPEC-1", title: "Auth spec", gate: true }],
        suggestions: { count: 2, refs: ["R-1", "R-2"], oldest: "2026-12-20T01:00:00Z" },
        settled: {
          mode: "planner_first",
          unacked: 1,
          rows: [
            { seq: 42, id: "TASK-9", question: "Use SQLite?", answer: "Yes, keep local.", askedBy: "builder", state: "open", canSendBack: true },
          ],
          week: { settled: 5, overruled: 1, overruleRate: 0.2 },
        },
      },
    },
  }
  const view = extractNeedsView(snapshot)
  assert.equal(view.items?.length, 1)
  assert.equal(view.suggestions?.count, 2)
  assert.equal(view.settled?.mode, "planner_first")
  assert.equal(view.settled?.rows?.[0]?.seq, 42)
  assert.equal(activeNeedsCount(view), 1)

  const inbox: Inbox = {
    items: [
      { requestId: "req-1", action: "approve", targetId: "SPEC-1", state: "queued", ageMs: 1200 },
      { requestId: "req-2", action: "reject", targetId: "TASK-3", state: "refused", ageMs: 5000, error: { code: "stale", message: "Card changed", next: "Reload" }, file: "bad.json" },
      { requestId: "req-3", action: "approve", targetId: "SPEC-2", state: "done" },
    ],
  }
  const queued = extractQueuedItems(inbox)
  assert.equal(queued.length, 1)
  assert.equal(queued[0]?.requestId, "req-1")

  const refused = extractRefusedItems(inbox)
  assert.equal(refused.length, 1)
  assert.equal(refused[0]?.id, "req-2")
  assert.equal(refused[0]?.message, "Card changed")
  assert.equal(refused[0]?.path, ".board/inbox/rejected/bad.json")
})

test("buildNeedFilters includes Handled without you when settled rows exist", () => {
  const items: NeedItem[] = [
    { id: "SPEC-1", gate: true, seen: { phase: "held", step: "plan", pendingHash: "h1" } },
    { id: "TASK-2", requeueable: true },
  ]
  const filters = buildNeedFilters(items, 3)
  assert.deepEqual(
    filters.map((f) => [f.id, f.label, f.count]),
    [
      ["all", "All", 5],
      ["approval", "Approvals", 1],
      ["blocked", "Blocked", 1],
      ["settled", "Handled without you", 3],
    ],
  )
  const single = buildNeedFilters([items[0]!], 0)
  assert.deepEqual(single.map((f) => f.id), ["approval"])
})

test("resolveNeedActions gates approve/reject on gate===true and supports choose needs_note and requeue", () => {
  const gated: NeedItem = {
    id: "SPEC-1",
    gate: true,
    version: 3,
    seen: { phase: "held", step: "spec", pendingHash: "h1" },
  }
  const gatedActions = resolveNeedActions(gated)
  assert.deepEqual(gatedActions.map((a) => a.verb), ["approve", "reject"])
  assert.equal(gatedActions[1]?.needsNote, true)
  assert.equal(isBulkApprovable(gated), true)
  assert.equal(isBulkApprovable({ id: "SPEC-9", gate: true, seen: { phase: "held", step: "review", pendingHash: "" } }), false)
  assert.equal(isBulkApprovable({ id: "SPEC-8", gate: true, seen: { phase: "held" } as NeedItem["seen"] }), false)

  const nonGatedWithSeen: NeedItem = {
    id: "TASK-7",
    gate: false,
    requeueable: true,
    seen: { phase: "blocked", step: "build", pendingHash: "h2" },
  }
  assert.deepEqual(resolveNeedActions(nonGatedWithSeen).map((a) => a.verb), ["requeue"])
  assert.equal(isBulkApprovable(nonGatedWithSeen), false)

  const decision: NeedItem = {
    id: "DEC-4",
    kind: "decision",
    seen: { phase: "held", step: "decide", pendingHash: "h4" },
    options: [
      { id: "opt-a", label: "Ship now", recommended: true },
      { id: "opt-b", label: "Defer", needs_note: true },
    ],
  }
  const decActions = resolveNeedActions(decision)
  assert.deepEqual(
    decActions.map((a) => [a.verb, a.option, a.needsNote]),
    [
      ["choose", "opt-a", false],
      ["choose", "opt-b", true],
    ],
  )
  assert.equal(isBulkApprovable(decision), false)

  const gatedWithoutSeen = resolveNeedActions({ id: "SPEC-9", gate: true, requeueable: true })
  assert.equal(gatedWithoutSeen.some((action) => action.verb === "approve" || action.verb === "reject"), false)
  assert.deepEqual(gatedWithoutSeen.map((action) => action.verb), ["requeue"])

  const rejectOption = resolveNeedActions({
    id: "DEC-5",
    seen: { phase: "held", step: "decide", pendingHash: "h5" },
    options: [{ id: "reject", label: "Reject" }],
  })
  assert.equal(rejectOption[0]?.needsNote, true)
  assert.deepEqual(resolveNeedActions({ id: "DEC-6", options: [{ id: "keep", label: "Keep" }] }), [])
})

test("stuck runner actions match pause, runner_resume, and loop requeue", () => {
  const paused = resolveNeedActions({ id: "runner:paused" })
  assert.deepEqual(paused, [{ verb: "resume", label: "Resume runner", needsNote: false, channel: "pause" }])
  assert.deepEqual(buildRunnerResumePayload({ id: "runner:paused" }), { paused: false })

  const usage = resolveNeedActions({ id: "runner:usage" })
  assert.equal(usage[0]?.label, "Resume until reset")
  assert.deepEqual(buildRunnerResumePayload({ id: "runner:usage" }), { action: "runner_resume", role: "usage" })

  const role = resolveNeedActions({ id: "runner:builder" })
  assert.equal(role[0]?.label, "Resume builder")
  assert.deepEqual(buildRunnerResumePayload({ id: "runner:builder" }), { action: "runner_resume", role: "builder" })

  assert.deepEqual(resolveNeedActions({ id: "runner:daily_limit" }), [{ verb: "navigate", label: "Raise limit", route: "/settings?focus=daily-limit", needsNote: false }])
  assert.equal(buildRunnerResumePayload({ id: "runner:daily_limit" }), null)
  assert.deepEqual(resolveNeedActions({ id: "provider:openai" }), [])

  const loop = resolveNeedActions({ id: "TASK-1", parked: { reason: "loop_guard" } })
  assert.deepEqual(loop, [
    { verb: "requeue", label: "Re-queue", needsNote: false, optionalNote: true },
    { verb: "cancel", label: "Archive", needsNote: true },
  ])
  assert.deepEqual(buildRequeuePayload({ id: "TASK-1", parked: { reason: "loop_guard" } }), { action: "requeue", id: "TASK-1" })
})

test("breaker roles resume like runners and loop-parked cards can be archived", () => {
  const breaker = resolveNeedActions({ id: "breaker:builder" })
  assert.equal(breaker[0]?.label, "Resume builder")
  assert.deepEqual(buildRunnerResumePayload({ id: "breaker:builder" }), { action: "runner_resume", role: "builder" })
  assert.equal(buildRunnerResumePayload({ id: "breaker:" }), null)

  const parked = { id: "TASK-1", parked: { reason: "loop_guard" as const } }
  assert.equal(resolveNeedActions(parked).some((action) => action.verb === "cancel" && action.label === "Archive" && action.needsNote === true && action.optionalNote === undefined), true)
  assert.equal(buildCancelPayload(parked), null)
  assert.equal(buildCancelPayload(parked, "   "), null)
  assert.deepEqual(buildCancelPayload(parked, "  stuck  "), { action: "cancel", id: "TASK-1", note: "stuck" })
})

test("card and bulk approve share one clickId key", () => {
  const card = needActionKey("approve", "SPEC-1")
  const bulk = needActionKey("approve", "SPEC-1", undefined)
  const empty = needActionKey("approve", "SPEC-1", "")
  assert.equal(card, "approve:SPEC-1")
  assert.equal(bulk, card)
  assert.equal(empty, card)
  assert.equal(needActionKey("choose", "SPEC-1", "keep"), "choose:SPEC-1:keep")
  const clickIds = new Map<string, string>()
  clickIds.set(card, "cid-1")
  assert.equal(clickIds.get(bulk), "cid-1")
  assert.equal(clickIds.get(needActionKey("approve", "SPEC-1")), "cid-1")
})

test("clickId is kept only when the server may not have answered", () => {
  assert.equal(shouldKeepClickId(200), false)
  assert.equal(shouldKeepClickId(400), false)
  assert.equal(shouldKeepClickId(409), false)
  assert.equal(shouldKeepClickId(new ApiError("conflict", false, "stale", 409)), false)
  assert.equal(shouldKeepClickId(new ApiError("http", false, "bad", 400)), false)
  assert.equal(shouldKeepClickId(new ApiError("network", true, "offline")), true)
  assert.equal(shouldKeepClickId(new ApiError("timeout", true, "timed out")), true)
  assert.equal(shouldKeepClickId(new Error("socket hang up")), true)
})

test("needs action payload builders enforce required fields and match server contract", () => {
  const gated: NeedItem = {
    id: "SPEC-1",
    gate: true,
    version: 4,
    seen: { phase: "held", step: "spec", pendingHash: "h1" },
  }
  assert.deepEqual(buildApprovePayload(gated), {
    action: "approve",
    id: "SPEC-1",
    seen: { phase: "held", step: "spec", pendingHash: "h1" },
    baseVersion: 4,
  })
  assert.equal(buildRejectPayload(gated, "   "), null)
  assert.deepEqual(buildRejectPayload(gated, "Missing tests"), {
    action: "reject",
    id: "SPEC-1",
    note: "Missing tests",
    seen: { phase: "held", step: "spec", pendingHash: "h1" },
    baseVersion: 4,
  })
  assert.equal(buildChoosePayload(gated, { id: "opt-b", label: "Defer", needs_note: true }, ""), null)
  assert.deepEqual(buildChoosePayload(gated, { id: "opt-b", label: "Defer", needs_note: true }, "Wait for Q2"), {
    action: "choose",
    id: "SPEC-1",
    option: "opt-b",
    hash: "h1",
    note: "Wait for Q2",
  })
  assert.deepEqual(buildChoosePayload({ ...gated, sameAsHash: "group-hash" }, { id: "keep", label: "Keep" }, ""), {
    action: "choose",
    id: "SPEC-1",
    option: "keep",
    hash: "group-hash",
  })
  assert.equal(buildChoosePayload({ id: "DEC-1", options: [{ id: "keep", label: "Keep" }] }, { id: "keep", label: "Keep" }, "ok"), null)
  assert.equal(buildChoosePayload(gated, { id: "reject", label: "Reject" }, "  "), null)
  assert.deepEqual(buildChoosePayload(gated, { id: "reject", label: "Reject" }, "Not now"), {
    action: "choose",
    id: "SPEC-1",
    option: "reject",
    hash: "h1",
    note: "Not now",
  })
  assert.deepEqual(buildRequeuePayload({ id: "TASK-3", requeueable: true }), { action: "requeue", id: "TASK-3" })
  assert.deepEqual(buildRequeuePayload({ id: "TASK-3", requeueable: true }, "  "), { action: "requeue", id: "TASK-3" })
  assert.deepEqual(buildRequeuePayload({ id: "TASK-3", requeueable: true }, " Try the other runner "), { action: "requeue", id: "TASK-3", note: "Try the other runner" })

  const qItem: NeedItem = { id: "TASK-5", question: { ref: 2, text: "Which region?" } }
  assert.equal(buildAnswerPayload(qItem, " "), null)
  assert.deepEqual(buildAnswerPayload(qItem, "eu-west-1"), {
    action: "answer",
    id: "TASK-5",
    ref: 2,
    text: "eu-west-1",
  })

  assert.deepEqual(buildSettledAckPayload(42), { action: "settled_ack", seq: 42 })

  const settled: SettledRow = { seq: 42, id: "TASK-9", ref: 3, question: "Use SQLite?", answer: "Yes", state: "open", canSendBack: true }
  assert.equal(buildOverrulePayload(settled, "", true), null)
  assert.deepEqual(buildOverrulePayload(settled, "Use Postgres", true), {
    action: "overrule",
    seq: 42,
    id: "TASK-9",
    ref: 3,
    text: "Use Postgres",
    sendBack: true,
  })
  assert.deepEqual(buildOverrulePayload({ seq: 43, id: "TASK-10" }, "Keep current", false), {
    action: "overrule",
    seq: 43,
    id: "TASK-10",
    text: "Keep current",
  })
})

test("runBulkApprove keeps failed ids and runs one at a time", async () => {
  const items: NeedItem[] = [
    { id: "A", gate: true, seen: { phase: "held", step: "s", pendingHash: "ha" } },
    { id: "B", gate: true, seen: { phase: "held", step: "s", pendingHash: "hb" } },
    { id: "C", gate: true, seen: { phase: "held", step: "s", pendingHash: "hc" } },
  ]
  const order: string[] = []
  let open = 0
  let maxOpen = 0
  const result = await runBulkApprove(["A", "B", "C"], items, async (item) => {
    open += 1
    maxOpen = Math.max(maxOpen, open)
    order.push(item.id)
    await Promise.resolve()
    open -= 1
    return item.id !== "B"
  })
  assert.deepEqual(order, ["A", "B", "C"])
  assert.equal(maxOpen, 1)
  assert.deepEqual(result.failed, ["B"])
})

test("needs formatting helpers and API write endpoints", async () => {
  assert.equal(formatAge(45), "<1m")
  assert.equal(formatAge(300), "5m")
  assert.equal(formatAge(7200), "2h")
  assert.equal(formatAge(172800), "2d")
  assert.equal(needTitle({ id: "provider:openai" }), "OpenAI requests are failing")
  assert.equal(needTitle({ id: "TASK-1", title: "Ship A7" }), "Ship A7")
  assert.equal(needMeta({ domain: "app", owner_role: "builder", acceptance: [{ text: "a" }, { text: "b" }] }), "app · builder · 2 criteria")

  const calls: { url: string; method: string; body: string | null }[] = []
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null })
    return mockJson({ outcome: "queued", requestId: "r-1" }, 202)
  }
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4100", token: "tok", fetch: fetchFn })
  await client.postAction({ action: "settled_ack", seq: 9 })
  await client.retryRejected("req-2")
  await client.dismissRejected("req-2")
  await client.cancelQueued("req-1")

  assert.deepEqual(calls.map((c) => c.method + " " + c.url), [
    "POST http://127.0.0.1:4100/api/action",
    "POST http://127.0.0.1:4100/api/inbox/rejected/req-2/retry",
    "DELETE http://127.0.0.1:4100/api/inbox/rejected/req-2",
    "DELETE http://127.0.0.1:4100/api/inbox/req-1",
  ])
})

test("needs action guard ignores a second call while the first is in flight", async () => {
  const guard = createActionGuard()
  let release: () => void = () => {}
  const hold = new Promise<void>((resolve) => { release = resolve })
  const run = async (key: string) => {
    const started = guard.start(key)
    if (!started) return false
    try {
      await hold
      return true
    } finally {
      guard.finish(started, key)
    }
  }
  const first = run("approve:SPEC-1")
  assert.equal(guard.locked(), true)
  assert.equal(await run("approve:SPEC-2"), false)
  assert.equal(guard.start("bulk"), null)
  release()
  assert.equal(await first, true)
  assert.equal(guard.locked(), false)
  assert.equal(await run("approve:SPEC-2"), true)
})

test("needs data stale-gates on generation until loaded and blocks runAction while stale", () => {
  const hook = readFileSync(new URL("../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  assert.match(hook, /const \[dataGen, setDataGen\] = useState\(-1\)/)
  assert.match(hook, /setDataGen\(generation\)/)
  assert.match(hook, /const stale = dataGen !== generation \|\| !booted/)
  assert.match(hook, /stale\s*\?\s*\{[\s\S]*items: \[\]/)
  assert.match(hook, /if \(dataGenRef\.current !== genRef\.current\) return Promise\.resolve\(false\)/)
})
