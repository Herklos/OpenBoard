import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { A, approvedSpecAndTask, readyTask, tmpBoard } from "../helpers.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import { escalateFailedQuestions, syncRoutingQuestions } from "../../src/routing/runner.ts"
import { settledView } from "../../src/routing/settled.ts"
import { needsQuestionState } from "../../src/routing/views.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { needSection } from "../../src/web/app/model.ts"
import { bulkApprovable, fineErrorFor, inboxDisposition, overruleNotice, postDisposition, questionReplacesCard, settledRowKey, stepWatches } from "../../src/web/app/settled/copy.ts"
const PLANNER = { session: "s-plan", model: "anthropic/claude", agent: "planner" }

function routing(dir: string, questions: "owner" | "planner_first") {
  writeFileSync(join(dir, "config.yaml"), `routing:\n  questions: ${questions}\n  timeout_minutes: 30\n`)
}

test("queued, failed, and refused dispositions stay distinct from applied", () => {
  assert.equal(postDisposition(202, "abc"), "queued")
  assert.equal(postDisposition(202, undefined), "failed")
  assert.equal(postDisposition(500, "abc"), "failed")
  assert.equal(postDisposition(202, "abc", true), "failed")
  assert.equal(inboxDisposition("queued", false), "pending")
  assert.equal(inboxDisposition("done", false), "applied")
  assert.equal(inboxDisposition("applied", false), "applied")
  assert.equal(inboxDisposition("queued", true), "refused")
})

function watchStep(rows: { id: string; seen: boolean; polls?: number }[], items: { requestId?: string; state?: string; sentBack?: boolean }[], refused: { id: string; message?: string }[]) {
  const events: { id: string; outcome: "applied" | "refused" | "cancelled" | "unconfirmed"; sentBack?: boolean; message?: string }[] = []
  const watches = new Map(rows.map((row) => [row.id, {
    seen: row.seen,
    polls: row.polls ?? 0,
    onApplied: (sentBack?: boolean) => events.push({ id: row.id, outcome: "applied", ...(sentBack !== undefined ? { sentBack } : {}) }),
    onRefused: (message: string) => events.push({ id: row.id, outcome: "refused", message }),
    onCancelled: () => events.push({ id: row.id, outcome: "cancelled" }),
    onUnconfirmed: () => events.push({ id: row.id, outcome: "unconfirmed" }),
  }]))
  stepWatches(watches, items, refused)
  return { events, watches: [...watches].map(([id, watch]) => ({ id, seen: watch.seen, polls: watch.polls })) }
}

test("a watch above the row reports applied after the row is gone, and a vanished request is unconfirmed", () => {
  const queued = watchStep([{ id: "a", seen: false }], [{ requestId: "a", state: "queued" }], [])
  assert.equal(queued.events.length, 0)
  assert.equal(queued.watches[0]?.seen, true)
  const applied = watchStep(queued.watches, [{ requestId: "a", state: "done", sentBack: true }], [])
  assert.deepEqual(applied.events, [{ id: "a", outcome: "applied", sentBack: true }])
  assert.equal(applied.watches.length, 0)
  const unseen = watchStep([{ id: "b", seen: false }], [], [])
  assert.equal(unseen.events.length, 0)
  assert.equal(unseen.watches[0]?.seen, false)
  const fellOut = watchStep([{ id: "b", seen: true }], [], [])
  assert.deepEqual(fellOut.events, [{ id: "b", outcome: "unconfirmed" }])
  assert.equal(fellOut.events.some((event) => event.outcome === "cancelled" || event.outcome === "applied"), false)
  const cancelled = watchStep([{ id: "c", seen: true }], [{ requestId: "c", state: "cancelled" }], [])
  assert.deepEqual(cancelled.events, [{ id: "c", outcome: "cancelled" }])
  const late = watchStep([{ id: "late", seen: false }], [], [])
  assert.deepEqual(late.events, [])
  const dropped = watchStep([{ id: "drop", seen: true }], [], [])
  assert.deepEqual(dropped.events, [{ id: "drop", outcome: "unconfirmed" }])
  const closedElsewhere = watchStep([{ id: "gone", seen: true, polls: 0 }], [], [])
  assert.deepEqual(closedElsewhere.events, [{ id: "gone", outcome: "unconfirmed" }])
  let waiting = watchStep([{ id: "miss", seen: false }], [], [])
  assert.equal(waiting.events.length, 0)
  waiting = watchStep(waiting.watches, [], [])
  assert.equal(waiting.events.length, 0)
  const gaveUp = watchStep(waiting.watches, [], [])
  assert.deepEqual(gaveUp.events, [{ id: "miss", outcome: "unconfirmed" }])
  const refused = watchStep([{ id: "no", seen: true }], [{ requestId: "no", state: "queued" }], [{ id: "no", message: "No." }])
  assert.deepEqual(refused.events, [{ id: "no", outcome: "refused", message: "No." }])
  assert.equal(inboxDisposition(undefined, false, true), "cancelled")
  assert.equal(fineErrorFor("4:2", "4:2", "Couldn't save. Try again."), "Couldn't save. Try again.")
  assert.equal(fineErrorFor("4:9", "4:2", "Couldn't save. Try again."), "")
})

test("legacy settled rows with one seq keep separate ref identities", () => {
  const t = tmpBoard()
  routing(t.dir, "planner_first")
  const id = readyTask(t, "Legacy")
  t.board.claim("builder", A, id)
  t.board.block(A.session, id, "question", "First?", "technical")
  t.board.block(A.session, id, "question", "Second?", "technical")
  t.board.release(A.session, id)
  t.board.note("unblock", { id, note: "both", role: "planner" })
  const view = settledView(t.board, t.dir)
  assert.equal(view.rows.length, 2)
  assert.equal(view.rows[0]?.seq, view.rows[1]?.seq)
  assert.notEqual(view.rows[0]?.ref, view.rows[1]?.ref)
  assert.notEqual(settledRowKey(view.rows[0]!.seq, view.rows[0]!.ref), settledRowKey(view.rows[1]!.seq, view.rows[1]!.ref))
  t.board.close()
})

test("open questions keep the route recorded when they were filed", () => {
  const t = tmpBoard()
  routing(t.dir, "planner_first")
  const plannerId = readyTask(t, "Planner route")
  t.board.claim("builder", A, plannerId)
  t.board.block(A.session, plannerId, "question", "Which cache?", "technical")
  t.board.release(A.session, plannerId)
  const failedId = readyTask(t, "Still planner")
  t.board.claim("builder", A, failedId)
  t.board.block(A.session, failedId, "question", "Which pool?", "technical")
  t.board.release(A.session, failedId)
  const plannerThread = foldQuestions(t.board.events, plannerId)[0]!
  const failedRef = foldQuestions(t.board.events, failedId)[0]!.ref
  assert.equal(plannerThread.audience, "planner")
  assert.equal(foldQuestions(t.board.events, failedId)[0]?.audience, "planner")
  routing(t.dir, "owner")
  escalateFailedQuestions(t.board, [{ id: failedId, ref: failedRef }], t.dir)
  assert.equal(foldQuestions(t.board.events, failedId)[0]?.escalated, undefined)
  const askedAt = Date.parse(plannerThread.at)
  const before = syncRoutingQuestions(t.board, t.dir, new Date(askedAt + 1000))
  assert.deepEqual(before, { enabled: false, pending: [] })
  assert.equal(needsQuestionState(t.board, t.dir, t.board.get(plannerId)).question?.text, "Which cache?")
  const timed = syncRoutingQuestions(t.board, t.dir, new Date(askedAt + 31 * 60_000))
  assert.equal(timed.enabled, false)
  assert.equal(foldQuestions(t.board.events, plannerId)[0]?.state, "open")
  assert.equal(needsQuestionState(t.board, t.dir, t.board.get(failedId)).question?.text, "Which pool?")

  routing(t.dir, "owner")
  const ownerId = readyTask(t, "Owner route")
  t.board.claim("builder", A, ownerId)
  t.board.block(A.session, ownerId, "question", "Which parser?", "technical")
  t.board.release(A.session, ownerId)
  assert.equal(foldQuestions(t.board.events, ownerId)[0]?.audience, "owner")
  routing(t.dir, "planner_first")
  assert.equal(needsQuestionState(t.board, t.dir, t.board.get(ownerId)).question?.text, "Which parser?")
  assert.equal(syncRoutingQuestions(t.board, t.dir, new Date()).pending.some((item) => item.id === ownerId), false)

  const legacy = needsQuestionState({
    events: [{ seq: 1, ts: "2026-06-01T00:00:00.000Z", type: "block", data: { id: "T-9", kind: "question", cause: "Old?", role: "builder", topic: "technical" } }],
    get: () => ({ id: "T-9", kind: "task", fields: {}, cites: [], links: [] }),
  }, t.dir, { id: "T-9", kind: "task", fields: {}, cites: [], links: [] })
  assert.equal(legacy.question, undefined)
  routing(t.dir, "owner")
  const legacyOwner = needsQuestionState({
    events: [{ seq: 1, ts: "2026-06-01T00:00:00.000Z", type: "block", data: { id: "T-9", kind: "question", cause: "Old?", role: "builder", topic: "technical" } }],
    get: () => ({ id: "T-9", kind: "task", fields: {}, cites: [], links: [] }),
  }, t.dir, { id: "T-9", kind: "task", fields: {}, cites: [], links: [] })
  assert.equal(legacyOwner.question?.text, "Old?")
  t.board.close()
})

test("a question on an approval card stays on that card", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  routing(boardDir, "owner")
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)
  t.board.block(A.session, task.id, "question", "Ship it?", "product")
  t.board.requestApproval(A.session, task.id, "the check is not green")
  const needs = viewsFromBoard(t.board, { now: new Date(), boardDir, view: "needs" }).needs as { items: Record<string, unknown>[] }
  const row = needs.items.find((item) => item.id === task.id)
  assert.ok(row)
  assert.equal((row!.question as { text?: string }).text, "Ship it?")
  assert.equal(questionReplacesCard(row!), false)
  assert.equal(questionReplacesCard({ question: { text: "Who owns this?" }, blockers: [{ kind: "dependency", cause: "T-2" }] }), false)
  assert.equal(questionReplacesCard({ question: { text: "Who owns this?" }, blockers: [{ kind: "question", cause: "Who?" }] }), true)
  assert.equal(bulkApprovable({ seen: { phase: "held" } }), false)
  assert.equal(bulkApprovable({ seen: { phase: "awaiting_approval" } }), true)
  assert.equal(row!.seen != null || row!.requeueable === true || row!.gate === true, true)
  assert.ok(needSection(row!))
  t.board.close()
})

test("checked send-back returns the card to Ready", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  routing(boardDir, "planner_first")
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)
  t.board.block(A.session, task.id, "question", "Hold this?", "technical")
  const ref = foldQuestions(t.board.events, task.id)[0]!.ref
  t.board.requestApproval(A.session, task.id, "the check is not green")
  t.board.decide(task.id, "reject", "not yet")
  plannerAnswerQuestion(t.board, boardDir, task.id, ref, "Yes.", PLANNER)
  const row = settledView(t.board, boardDir).rows[0]!
  assert.equal(row.canSendBack, true)
  t.board.overrule({ id: task.id, ref, seq: row.seq, text: "No.", sendBack: true })
  assert.equal(t.board.get(task.id).run.phase, "queued")
  assert.equal(overruleNotice(true, true, task.id, "builder"), `Overruled. ${task.id} sent back to Ready.`)
  const staleId = readyTask(t, "Finished")
  t.board.claim("builder", A, staleId)
  t.board.block(A.session, staleId, "question", "Already done?", "technical")
  const staleRef = foldQuestions(t.board.events, staleId)[0]!.ref
  t.board.release(A.session, staleId)
  plannerAnswerQuestion(t.board, boardDir, staleId, staleRef, "Yes.", PLANNER)
  t.board.cancel(staleId, "shipped")
  const staleRow = settledView(t.board, boardDir).rows.find((item) => item.id === staleId)!
  const stale = t.board.overrule({ id: staleId, ref: staleRef, seq: staleRow.seq, text: "No.", sendBack: true })
  assert.equal(stale.sentBack, false)
  assert.equal(overruleNotice(true, stale.sentBack, staleId, "builder"), `Overruled. Saved, but ${staleId} could not be sent back.`)
  assert.equal(overruleNotice(true, false, staleId, "builder"), `Overruled. Saved, but ${staleId} could not be sent back.`)
  assert.equal(overruleNotice(true, undefined, staleId, "builder"), `Overruled. Saved, but ${staleId} could not be sent back.`)
  assert.equal(overruleNotice(false, false, staleId, "builder"), "Overruled. builder notified.")
  t.board.close()
})
