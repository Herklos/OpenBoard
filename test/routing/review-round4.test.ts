process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, PASS, approvedSpecAndTask, codeOf, readyTask, tmpBoard } from "../helpers.ts"
import { cardVersion } from "../../src/card-version.ts"
import { applyItem, deposit } from "../../src/inbox.ts"
import { autoEscalateRule } from "../../src/routing/rules.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import { settledView } from "../../src/routing/settled.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"

const PLANNER = { session: "s-plan", model: "anthropic/claude", agent: "planner" }

function plannerFirst(dir: string) {
  writeFileSync(join(dir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n")
}

test("send-back requeues the note and does not record an approval", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  plannerFirst(boardDir)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)
  t.board.block(A.session, task.id, "question", "Which parser?", "technical")
  const ref = foldQuestions(t.board.events, task.id)[0]!.ref
  t.board.release(A.session, task.id)
  plannerAnswerQuestion(t.board, boardDir, task.id, ref, "stdlib", PLANNER)
  t.board.claim("builder", A, task.id)
  t.board.submit(A.session, task.id, { summary: "done", evidence: PASS, files_changed: ["src/a.ts"] })
  t.board.claim("reviewer", A, task.id)
  const sent = t.board.overrule({ id: task.id, ref, text: "Use the other parser.\u001b[31m", sendBack: true })
  assert.equal(sent.sentBack, true)
  assert.equal(t.board.get(task.id).run.phase, "queued")
  assert.equal(t.board.get(task.id).run.pos, 0)
  const advanced = t.board.events.find((event) => event.type === "advanced" && event.data.rewind === true)
  assert.equal(advanced?.data.note, undefined)
  assert.equal(advanced?.data.pos, 0)
  const requeued = t.board.events.find((event) => event.type === "requeued" && event.data.id === task.id)
  assert.equal(requeued?.data.note, "Use the other parser.")
  const decisions = t.board.ownerNotes(task.id).map((item) => item.decision)
  assert.equal(decisions.includes("approve"), false)
  assert.equal(decisions.includes("requeue"), true)
  const events = t.board.history(task.id).entries.map((entry) => entry.event)
  assert.equal(events.includes("approved"), false)
  assert.equal(events.includes("accepted"), false)
  assert.equal(events.includes("requeued"), true)
  t.board.close()
})

test("seq-only overrule stores the card and rejects a stale baseVersion", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  plannerFirst(boardDir)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)
  t.board.block(A.session, task.id, "question", "Which parser?", "technical")
  const ref = foldQuestions(t.board.events, task.id)[0]!.ref
  t.board.release(A.session, task.id)
  plannerAnswerQuestion(t.board, boardDir, task.id, ref, "stdlib", PLANNER)
  const seq = foldQuestions(t.board.events, task.id)[0]!.answerSeq!
  const version = cardVersion(t.board.events, task.id)
  const { item } = deposit(boardDir, "overrule", { seq, text: "No." }, undefined, new Date(), "web", undefined, { baseVersion: version })
  assert.equal(item.args.id, undefined)
  t.board.claim("builder", A, task.id)
  assert.equal(codeOf(() => applyItem(t.board, item)), "card_changed")
  assert.equal(foldQuestions(t.board.events, task.id)[0]?.supersededBy, undefined)
  t.board.close()
})

test("an owner answer without a ref targets the owner-visible question", () => {
  const t = tmpBoard()
  plannerFirst(t.dir)
  const id = readyTask(t, "Visible")
  t.board.claim("builder", A, id)
  t.board.block(A.session, id, "question", "Which parser?", "technical")
  t.board.block(A.session, id, "question", "Ship it?", "product")
  t.board.release(A.session, id)
  t.board.answer(id, "No.")
  const threads = foldQuestions(t.board.events, id)
  assert.equal(threads.find((item) => item.topic === "technical")?.state, "open")
  assert.equal(threads.find((item) => item.topic === "product")?.state, "answered")
  const other = readyTask(t, "Two")
  t.board.claim("builder", A, other)
  t.board.block(A.session, other, "question", "Name?", "product")
  t.board.block(A.session, other, "question", "When?", "product")
  t.board.release(A.session, other)
  assert.equal(codeOf(() => t.board.answer(other, "Later.")), "question_ambiguous")
  t.board.close()
})

test("one legacy planner unblock is one settled answer and one loop-guard count", () => {
  const t = tmpBoard()
  plannerFirst(t.dir)
  const id = readyTask(t, "Legacy")
  t.board.claim("builder", A, id)
  t.board.block(A.session, id, "question", "First?", "technical")
  t.board.block(A.session, id, "question", "Second?", "technical")
  t.board.release(A.session, id)
  t.board.note("unblock", { id, note: "both", role: "planner" })
  const threads = foldQuestions(t.board.events, id)
  assert.equal(threads.every((item) => item.state === "answered" && item.answerSeq === threads[0]?.answerSeq), true)
  const record = t.board.get(id)
  const rule = autoEscalateRule(t.board, t.dir, record, { topic: "technical", question: "Third?" })
  assert.equal(rule, undefined)
  const view = settledView(t.board, t.dir)
  assert.equal(view.rows.length, 2)
  assert.deepEqual(view.rows.map((row) => row.ref).sort(), threads.map((item) => item.ref).sort())
  const second = threads[1]!
  t.board.overrule({ seq: second.answerSeq, ref: second.ref, text: "Not the second." })
  const after = foldQuestions(t.board.events, id)
  assert.equal(after[0]?.supersededBy, undefined)
  assert.equal(after[1]?.supersededBy !== undefined, true)
  t.board.close()
})
