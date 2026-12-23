import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock, test } from "node:test"
import { build } from "esbuild"
import { decidePayload } from "../../src/web/app/model.ts"
import { approveBody, bulkLine, createActionRunner, nextFocusId, OPTIMISTIC, remainingAfter, resultLine, rowShortcut, slotWidth, undoSurface, verbLabels, type ActionResult } from "../../src/web/app/ui/action.ts"

function hang(): { promise: Promise<ActionResult>; finish: (result: ActionResult) => void } {
  let finish: (result: ActionResult) => void = () => {}
  const promise = new Promise<ActionResult>((resolve) => { finish = resolve })
  return { promise, finish }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

test("verb labels share one slot sized to the longest", () => {
  const labels = verbLabels("Approve")
  assert.deepEqual(labels, { idle: "Approve", pending: "Approving...", done: "Approved" })
  const width = slotWidth(labels)
  assert.equal(slotWidth({ idle: labels.idle, pending: labels.pending, done: labels.done }), width)
  assert.ok(width.endsWith("ch"))
  assert.equal(Number(width.replace("ch", "")), "Approving...".length)
})

test("state sequence uses 150, 400, 700 and 200 ms", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    const held = hang()
    const posts: Record<string, unknown>[] = []
    const runner = createActionRunner(async (body) => { posts.push(body); return held.promise })
    const run = runner.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 4, left: 2 })
    await flush()
    assert.equal(run.phase, "pressed")
    assert.equal(run.label, "Approve")
    mock.timers.tick(149)
    await flush()
    assert.equal(run.phase, "pressed")
    mock.timers.tick(1)
    await flush()
    assert.equal(run.phase, "pending")
    assert.equal(run.label, "Approving...")
    held.finish({ status: 202 })
    await flush()
    assert.equal(run.phase, "pending")
    mock.timers.tick(399)
    await flush()
    assert.equal(run.phase, "pending")
    mock.timers.tick(1)
    await flush()
    assert.equal(run.phase, "done")
    assert.equal(run.label, "Approved")
    assert.equal(run.live, resultLine("Approved", "T-24", 2))
    mock.timers.tick(699)
    await flush()
    assert.equal(run.phase, "done")
    mock.timers.tick(1)
    await flush()
    assert.equal(run.phase, "exit")
    mock.timers.tick(199)
    await flush()
    assert.equal(run.phase, "exit")
    mock.timers.tick(1)
    await flush()
    assert.equal(run.phase, "left")
    assert.equal(posts.length, 1)
    assert.equal(typeof posts[0]!.clickId, "string")
    assert.equal(posts[0]!.baseVersion, 4)
    assert.equal(posts[0]!.action, "approve")
    assert.equal(run.slot, slotWidth(verbLabels("Approve")))
  } finally {
    mock.timers.reset()
  }
})

test("a fast write skips the spinner", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    const runner = createActionRunner(async () => ({ status: 202 }))
    const run = runner.start({ cardId: "T-1", action: "approve", label: "Approve", baseVersion: 1, left: 0 })
    await flush()
    assert.equal(run.phase, "done")
    assert.equal(run.label, "Approved")
    mock.timers.tick(700)
    await flush()
    assert.equal(run.phase, "exit")
  } finally {
    mock.timers.reset()
  }
})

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

test("undo keeps a suggestion until the dismiss is sent", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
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
  } finally {
    mock.timers.reset()
  }
})

test("undo is only for dismiss, snooze and tag", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    assert.deepEqual([...OPTIMISTIC].sort(), ["dismiss", "snooze", "tag"])
    const posts: Record<string, unknown>[] = []
    const runner = createActionRunner(async (body) => { posts.push(body); return { status: 202 } })
    const approve = runner.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 1, left: 1 })
    await flush()
    assert.equal(approve.undo(), false)
    const save = runner.start({ cardId: "context", action: "context_edit", label: "Save", baseVersion: 1, left: 0 })
    await flush()
    assert.equal(save.undo(), false)
    const dismiss = runner.start({ cardId: "sg-0123abcd", action: "context_suggestion_dismiss", label: "Dismiss", baseVersion: 2, left: 0, optimistic: "dismiss" })
    await flush()
    assert.equal(dismiss.phase, "done")
    assert.equal(dismiss.undo(), true)
    await flush()
    assert.equal(posts.some((row) => row.action === "undone"), true)
    assert.equal(posts.filter((row) => row.action === "approve").length, 1)
    assert.equal(posts.filter((row) => row.action === "undone").length, 1)
    mock.timers.tick(6000)
    const late = runner.start({ cardId: "sg-99", action: "context_suggestion_dismiss", label: "Dismiss", baseVersion: 1, left: 0, optimistic: "snooze" })
    await flush()
    mock.timers.tick(6000)
    await flush()
    assert.equal(late.undo(), false)
  } finally {
    mock.timers.reset()
  }
})

test("focus moves to the next card, then the previous, then the heading", () => {
  assert.equal(nextFocusId(["T-24", "T-21", "T-26"], "T-24", "Needs me"), "T-21")
  assert.equal(nextFocusId(["T-24", "T-21", "T-26"], "T-26", "Needs me"), "T-21")
  assert.equal(nextFocusId(["T-24"], "T-24", "Needs me"), "Needs me")
  const needs = readFileSync(new URL("../../src/web/app/needs.tsx", import.meta.url), "utf8")
  assert.match(needs, /focusAfterLeave/)
  assert.match(needs, /onExit=/)
})

test("the live count is how many cards remain after this one", () => {
  assert.equal(remainingAfter(0, 3), 2)
  assert.equal(remainingAfter(1, 3), 1)
  assert.equal(remainingAfter(2, 3), 0)
  const needs = readFileSync(new URL("../../src/web/app/needs.tsx", import.meta.url), "utf8")
  assert.match(needs, /remainingAfter/)
  assert.doesNotMatch(needs, /visible\.length - 1/)
})

test("bulk approve sends a click id and reuses it", () => {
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
})

test("question cards expose the answer shortcut", () => {
  assert.equal(rowShortcut("approve", false, true), "approve")
  assert.equal(rowShortcut("reject", false, false), "reject")
  assert.equal(rowShortcut("opt-a", true, true), "answer")
  assert.equal(rowShortcut("opt-b", true, false), undefined)
  const actions = readFileSync(new URL("../../src/web/app/actions.tsx", import.meta.url), "utf8")
  assert.match(actions, /rowShortcut/)
})

test("an on-screen optimistic action keeps undo on the card", () => {
  assert.equal(undoSurface(true, false, false), "inline")
  assert.equal(undoSurface(true, false, true), "inline")
  assert.equal(undoSurface(true, true, false), "toast")
  assert.equal(undoSurface(false, true, true), "toast")
  assert.equal(undoSurface(false, false, true), "none")
  const button = readFileSync(new URL("../../src/web/app/ui/action-button.tsx", import.meta.url), "utf8")
  const hook = readFileSync(new URL("../../src/web/app/ui/use-action.tsx", import.meta.url), "utf8")
  assert.match(button, /data-undo/)
  assert.match(hook, /undoSurface/)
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

test("useAction is the hook action buttons call", () => {
  const hook = readFileSync(new URL("../../src/web/app/ui/use-action.tsx", import.meta.url), "utf8")
  const button = readFileSync(new URL("../../src/web/app/ui/action-button.tsx", import.meta.url), "utf8")
  assert.match(hook, /export function useAction/)
  assert.match(button, /useAction\(/)
})

test("the page runner skips the exit when matchMedia asks for reduced motion", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const previous = globalThis.matchMedia
  globalThis.matchMedia = ((query: string) => ({
    matches: query.includes("reduce"),
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false },
  })) as typeof matchMedia
  const outfile = join(mkdtempSync(join(tmpdir(), "ob-act-")), "act.mjs")
  await build({
    stdin: {
      contents: `export { runner } from "./src/web/app/ui/use-action.tsx"`,
      resolveDir: new URL("../..", import.meta.url).pathname,
      sourcefile: "act-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile,
    jsx: "automatic",
    jsxImportSource: "preact",
  })
  try {
    const ui = await import(outfile) as { runner: ReturnType<typeof createActionRunner> }
    const run = ui.runner.start({ cardId: "T-9", action: "approve", label: "Approve", left: 0, send: async () => ({ status: 202 }) })
    await flush()
    assert.equal(run.spinner, "static")
    mock.timers.tick(700)
    await flush()
    assert.equal(run.phase, "left")
  } finally {
    globalThis.matchMedia = previous
    mock.timers.reset()
  }
})

test("reduced motion skips the exit slide", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    const runner = createActionRunner(async () => ({ status: 202 }), { reduced: true })
    const run = runner.start({ cardId: "T-24", action: "approve", label: "Approve", baseVersion: 1, left: 1 })
    await flush()
    assert.equal(run.spinner, "static")
    mock.timers.tick(700)
    await flush()
    assert.equal(run.phase, "left")
  } finally {
    mock.timers.reset()
  }
})

test("bulk approve runs one at a time and keeps a failed row", async () => {
  const seen: string[] = []
  const bars: string[] = []
  const rows = [
    { id: "T-24", baseVersion: 1 },
    { id: "T-21", baseVersion: 1 },
    { id: "T-26", baseVersion: 1 },
  ]
  const result = await bulkLine(rows, async (row) => {
    seen.push(row.id)
    if (row.id === "T-26") return { ok: false, sentence: "T-26 changed and was not approved" }
    return { ok: true }
  }, { onStep: (text) => bars.push(text), stopAfter: () => false })
  assert.deepEqual(seen, ["T-24", "T-21", "T-26"])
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
