import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mock, test } from "node:test"
import { decidePayload } from "../../src/web/app/model.ts"
import { approveBody, bulkLine, createActionRunner, OPTIMISTIC, type ActionResult } from "../../src/web/app/ui/action.ts"

function hang(): { promise: Promise<ActionResult>; finish: (result: ActionResult) => void } {
  let finish: (result: ActionResult) => void = () => {}
  const promise = new Promise<ActionResult>((resolve) => { finish = resolve })
  return { promise, finish }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

test("a second click while one request is in flight is ignored and keeps the click id", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    const held = hang()
    const ids: string[] = []
    const runner = createActionRunner(async (body) => { ids.push(String(body.clickId)); return held.promise }, { uuid: () => "click-fixed-01" })
    const first = runner.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 1, left: 1 })
    const second = runner.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 1, left: 1 })
    await flush()
    assert.equal(second.ignored, true)
    assert.equal(ids.length, 1)
    assert.equal(ids[0], "click-fixed-01")
    assert.equal(first.clickId, "click-fixed-01")
    held.finish({ status: 500, outcome: "no" })
    await flush()
    const retry = runner.retry(first)
    await flush()
    assert.equal(ids.length, 2)
    assert.equal(ids[1], "click-fixed-01")
    assert.equal(retry.clickId, first.clickId)
  } finally {
    mock.timers.reset()
  }
})

test("an error returns the button to idle and a conflict locks it", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    const errors = createActionRunner(async () => ({ status: 500, outcome: "OpenBoard isn't answering." }))
    const failed = errors.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 1, left: 2 })
    await flush()
    assert.equal(failed.phase, "error")
    assert.equal(failed.label, "Approve")
    assert.match(failed.error, /Couldn't approve T-24/)
    assert.equal(failed.liveTone, "assertive")
    const conflicts = createActionRunner(async () => ({ status: 409, code: "card_changed", sentence: "Nothing was approved. T-24 changed 20 s ago: reviewer sent it back to Doing" }))
    const stale = conflicts.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 1, left: 2 })
    await flush()
    assert.equal(stale.phase, "conflict")
    assert.equal(stale.locked, true)
    assert.match(stale.error, /Nothing was approved/)
    assert.equal(stale.liveTone, "assertive")
    const again = conflicts.start({ cardId: "T-24", action: "reject", label: "Send back", baseVersion: 1, left: 2 })
    await flush()
    assert.equal(again.ignored, true)
  } finally {
    mock.timers.reset()
  }
})

test("undo keeps a suggestion until dismiss and is only for dismiss, snooze and tag", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    assert.deepEqual([...OPTIMISTIC].sort(), ["dismiss", "snooze", "tag"])
    const posts: Record<string, unknown>[] = []
    const runner = createActionRunner(async (body) => { posts.push(body); return { status: 202 } })
    const dismiss = runner.start({ cardId: "sg-0123abcd", action: "context_suggestion_dismiss", label: "Dismiss", baseVersion: 2, left: 0, optimistic: "dismiss" })
    await flush()
    assert.equal(posts.some((row) => row.action === "context_suggestion_dismiss"), false)
    assert.equal(dismiss.undo(), true)
    mock.timers.tick(6000)
    await flush()
    assert.equal(posts.filter((row) => row.action === "context_suggestion_dismiss").length, 0)
    assert.equal(posts.some((row) => row.action === "undone"), true)
    runner.start({ cardId: "sg-aaaabbbb", action: "context_suggestion_dismiss", label: "Dismiss", baseVersion: 1, left: 0, optimistic: "dismiss" })
    await flush()
    mock.timers.tick(5999)
    await flush()
    assert.equal(posts.filter((row) => row.action === "context_suggestion_dismiss").length, 0)
    mock.timers.tick(1)
    await flush()
    assert.equal(posts.filter((row) => row.action === "context_suggestion_dismiss").length, 1)
    const approve = runner.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 1, left: 1 })
    await flush()
    assert.equal(approve.undo(), false)
    const save = runner.start({ cardId: "context", action: "context_edit", label: "Save", baseVersion: 1, left: 0 })
    await flush()
    assert.equal(save.undo(), false)
    const late = runner.start({ cardId: "sg-99", action: "context_suggestion_dismiss", label: "Dismiss", baseVersion: 1, left: 0, optimistic: "snooze" })
    await flush()
    mock.timers.tick(6000)
    await flush()
    assert.equal(late.undo(), false)
  } finally {
    mock.timers.reset()
  }
})

test("the snapshot refresh waits until the card has left", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    let refreshes = 0
    const runner = createActionRunner(async () => ({ status: 202 }), { onRefresh: () => { refreshes++ } })
    const run = runner.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 1, left: 2 })
    await flush()
    assert.equal(run.phase, "done")
    assert.equal(refreshes, 0)
    mock.timers.tick(700)
    await flush()
    assert.equal(run.phase, "exit")
    assert.equal(refreshes, 0)
    mock.timers.tick(200)
    await flush()
    assert.equal(run.phase, "left")
    assert.equal(refreshes, 1)
    const hook = readFileSync(new URL("../../src/web/app/ui/use-action.tsx", import.meta.url), "utf8")
    const data = readFileSync(new URL("../../src/web/app/data.ts", import.meta.url), "utf8")
    assert.match(hook, /refresh:\s*false/)
    assert.match(hook, /onRefresh/)
    assert.match(data, /refresh\?:/)
  } finally {
    mock.timers.reset()
  }
})

test("bulk approve sends a click id and runs one at a time keeping failures", async () => {
  const seen = { phase: "review", step: "approve", pendingHash: "abc" }
  const payload = decidePayload("approve", "T-24", seen)
  const first = approveBody(payload, 4, "click-bulk-1")
  const retry = approveBody(payload, 4, "click-bulk-1")
  assert.equal(first.clickId, "click-bulk-1")
  assert.equal(retry.clickId, first.clickId)
  assert.equal(first.baseVersion, 4)
  assert.equal(first.action, "approve")
  assert.equal(first.id, "T-24")
  const needs = readFileSync(new URL("../../src/web/app/needs.tsx", import.meta.url), "utf8")
  assert.match(needs, /approveBody/)
  assert.match(needs, /action="bulk_approve"/)
  assert.match(needs, /data-bulk-progress[\s\S]*value=/)
  assert.doesNotMatch(needs, /data-bulk-state/)
  assert.doesNotMatch(needs, /data-bulk-go/)

  const ids: string[] = []
  const bars: string[] = []
  const rows = [
    { id: "T-24", baseVersion: 1 },
    { id: "T-21", baseVersion: 1 },
    { id: "T-26", baseVersion: 1 },
  ]
  const result = await bulkLine(rows, async (row) => {
    ids.push(row.id)
    if (row.id === "T-26") return { ok: false, sentence: "T-26 changed and was not approved" }
    return { ok: true }
  }, { onStep: (text) => bars.push(text), stopAfter: () => false })
  assert.deepEqual(ids, ["T-24", "T-21", "T-26"])
  assert.ok(bars.includes("Approving 2 of 3..."))
  assert.equal(result.bar, "Approving 2 of 3...")
  assert.deepEqual(result.failed, ["T-26"])
  assert.equal(result.toast, "2 approved · T-26 changed and was not approved")
  assert.equal(result.live, "2 approved. 1 not approved: T-26 changed.")
  let started = 0
  const stopped = await bulkLine(rows, async () => { started++; return { ok: true } }, { onStep: () => {}, stopAfter: () => started >= 1 })
  assert.equal(started, 1)
  assert.deepEqual(stopped.failed, [])
  assert.equal(stopped.toast, "1 approved")
})
