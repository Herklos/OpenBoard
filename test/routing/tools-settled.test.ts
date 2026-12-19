process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, approvedSpecAndTask, codeOf, readyTask, tmpBoard } from "../helpers.ts"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { actionFrom } from "../../src/actions.ts"
import { applyItem, parseItem } from "../../src/inbox.ts"
import { TOOLS, runTool } from "../../src/tools.ts"
import { applyRoutingAction } from "../../src/routing/inbox.ts"
import { escalatedQuestions, foldQuestions, openQuestions, plannerOpenQuestions } from "../../src/routing/questions.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { ackSettled, readSettledAcks, settledView } from "../../src/routing/settled.ts"
import { boardLayout } from "../../src/setup.ts"

const PLANNER = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }

function callTool(board: Board, name: string, who: typeof PLANNER, input: Record<string, unknown>) {
  const def = TOOLS.find((item) => item.name === name)
  assert.ok(def, name)
  const res = runTool(def, board, who, input)
  return { ok: res.ok, body: JSON.parse(res.text) as Record<string, unknown> }
}

function ask(board: Board, id: string, causes: { cause: string; topic?: string }[]): number[] {
  board.claim("builder", A, id)
  for (const item of causes) board.block(A.session, id, "question", item.cause, item.topic)
  const threads = foldQuestions(board.events, id)
  board.release(A.session, id)
  return causes.map((item) => threads.find((thread) => thread.question === item.cause)!.ref)
}

test("fold marks escalated questions and supersedes a planner answer", () => {
  const id = "T-1"
  const events = [
    { seq: 1, ts: "2026-01-01T00:00:00.000Z", type: "block", data: { id, kind: "question", cause: "Retries?", role: "builder", topic: "technical" } },
    { seq: 2, ts: "2026-01-01T00:01:00.000Z", type: "escalated", data: { id, ref: 1, why: "product call", rule: "planner", role: "planner", session: "s-plan" } },
    { seq: 3, ts: "2026-01-01T00:02:00.000Z", type: "unblock", data: { id, ref: 1, note: "Three.", answeredBy: "owner" } },
    { seq: 4, ts: "2026-01-01T00:03:00.000Z", type: "block", data: { id, kind: "question", cause: "Library?", role: "builder" } },
    { seq: 5, ts: "2026-01-01T00:04:00.000Z", type: "unblock", data: { id, ref: 4, note: "none", answeredBy: "planner", routed: "planner", model: "anthropic/claude" } },
    { seq: 6, ts: "2026-01-01T00:05:00.000Z", type: "unblock", data: { id, ref: 4, note: "Use the stdlib.", answeredBy: "owner", supersedes: 5 } },
    { seq: 7, ts: "2026-01-01T00:06:00.000Z", type: "block", data: { id, kind: "question", cause: "Still open?", role: "builder" } },
    { seq: 8, ts: "2026-01-01T00:07:00.000Z", type: "escalated", data: { id, ref: 7, why: "timeout", rule: "timeout" } },
  ]
  const threads = foldQuestions(events, id)
  const first = threads.find((item) => item.ref === 1)!
  assert.equal(first.state, "answered")
  assert.equal(first.answer, "Three.")
  assert.equal(first.escalated?.why, "product call")
  assert.equal(first.escalated?.rule, "planner")
  assert.equal(first.escalated?.role, "planner")
  const settled = threads.find((item) => item.ref === 4)!
  assert.equal(settled.state, "answered")
  assert.equal(settled.answer, "Use the stdlib.")
  assert.equal(settled.answeredBy, "owner")
  assert.equal(settled.model, "anthropic/claude")
  assert.equal(settled.supersededBy, 6)
  assert.equal(settled.overruledAnswer, "Use the stdlib.")
  assert.equal(settled.answerSeq, 5)
  const waiting = threads.find((item) => item.ref === 7)!
  assert.equal(waiting.state, "escalated")
  assert.equal(openQuestions(events, id).map((item) => item.ref).join(), "7")
  assert.deepEqual(plannerOpenQuestions(events, id), [])
  assert.equal(escalatedQuestions(events, id)[0]?.ref, 7)
  const legacy = foldQuestions([...events, { seq: 9, type: "unblock", data: { id, note: "all" } }], id)
  assert.equal(legacy.every((item) => item.state === "answered"), true)
})

test("board_answer and board_escalate are refused while routing.questions is owner", () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  const { task } = approvedSpecAndTask(t)
  const [ref] = ask(t.board, task.id, [{ cause: "Which parser?", topic: "technical" }])
  const answer = callTool(t.board, "board_answer", PLANNER, { id: task.id, ref, answer: "The stdlib." })
  const escalate = callTool(t.board, "board_escalate", PLANNER, { id: task.id, ref, why: "Need the owner." })
  assert.equal(answer.ok, false)
  assert.equal(answer.body.error, "routing_disabled")
  assert.match(String(answer.body.message), /disabled when routing\.questions is owner/)
  assert.equal(escalate.ok, false)
  assert.equal(escalate.body.error, "routing_disabled")
  assert.match(String(escalate.body.message), /disabled when routing\.questions is owner/)
  t.board.close()
})

test("board_answer refuses an owner-audience question after switching to planner_first", () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  const { task } = approvedSpecAndTask(t)
  const [ref] = ask(t.board, task.id, [{ cause: "Which parser?", topic: "technical" }])
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n")
  const answer = callTool(t.board, "board_answer", PLANNER, { id: task.id, ref, answer: "The stdlib." })
  assert.equal(answer.ok, false)
  assert.equal(answer.body.error, "routing_disabled")
  assert.equal(answer.body.message, "Question is routed to the owner, not the planner.")
  t.board.close()
})

test("a question_open session may read, answer, and escalate, and cannot link or claim", () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n")
  const id = readyTask(t, "Guarded")
  const other = t.board.file({ kind: "spec_row", title: "Elsewhere" }, "owner")
  const [technical, product] = ask(t.board, id, [
    { cause: "Which parser?", topic: "technical" },
    { cause: "Ship it?", topic: "product" },
  ])
  t.board.note("runner_started", { role: "planner", session: PLANNER.session, agent: "planner", cause: "question_open" })
  const link = callTool(t.board, "board_link", PLANNER, { id, relation: "depends_on", target: other.id })
  const claim = callTool(t.board, "board_claim", PLANNER, { role: "planner", prefer: id })
  assert.equal(link.ok, false)
  assert.equal(link.body.error, "question_session")
  assert.equal(claim.ok, false)
  assert.equal(claim.body.error, "question_session")
  assert.equal(t.board.linksOf(id).some((item) => item.target === other.id), false)
  const got = callTool(t.board, "board_get", PLANNER, { id })
  assert.equal(got.ok, true)
  const answered = callTool(t.board, "board_answer", PLANNER, { id, ref: technical, answer: "The stdlib." })
  assert.equal(answered.ok, true)
  const escalated = callTool(t.board, "board_escalate", PLANNER, { id, ref: product, why: "Product call." })
  assert.equal(escalated.ok, true)
  t.board.close()
})

test("board_unblock is refused while a product question is open", () => {
  const t = tmpBoard()
  const id = readyTask(t, "Product")
  t.board.claim("builder", A, id)
  t.board.block(A.session, id, "question", "Ship it?", "product")
  assert.equal(codeOf(() => t.board.unblock(A.session, id)), "owner_answer_required")
  assert.equal(foldQuestions(t.board.events, id)[0]?.state, "open")
  t.board.close()
})

test("board_claim is refused for a question_open session", () => {
  const t = tmpBoard()
  const id = readyTask(t, "Claim")
  t.board.note("runner_started", { role: "planner", session: "ses-q", agent: "planner", cause: "question_open" })
  assert.equal(codeOf(() => t.board.claim("planner", { session: "ses-q", model: "anthropic/claude", agent: "planner" }, id)), "question_session")
  const other = t.board.claim("builder", { session: "ses-other", model: "openai/gpt", agent: "builder" }, id)
  assert.equal("record" in other, true)
  t.board.close()
})

test("board_answer and board_escalate enforce planner role and escalation rules", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const dir = join(t.dir, "b")
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n")
  const [technical, product] = ask(t.board, task.id, [
    { cause: "Fixed or exponential?", topic: "technical" },
    { cause: "Ship the free tier?", topic: "product" },
  ])
  assert.equal(codeOf(() => plannerAnswerQuestion(t.board, dir, task.id, technical, "Exponential.", { agent: "builder" })), "planner_only")
  assert.equal(codeOf(() => plannerAnswerQuestion(t.board, dir, task.id, product, "No.", PLANNER)), "escalation_required")
  const refused = callTool(t.board, "board_answer", PLANNER, { id: task.id, ref: product, answer: "No." })
  assert.equal(refused.ok, false)
  assert.equal(refused.body.error, "escalation_required")
  assert.match(String(refused.body.message), /tagged_product/)
  const answered = callTool(t.board, "board_answer", { ...PLANNER, model: "anthropic/claude-opus-5-5" }, { id: task.id, ref: technical, answer: "Exponential." })
  assert.equal(answered.ok, true)
  const thread = foldQuestions(t.board.events, task.id).find((item) => item.ref === technical)!
  assert.equal(thread.state, "answered")
  assert.equal(thread.answeredBy, "planner")
  assert.equal(thread.routed, "planner")
  assert.equal(thread.model, "anthropic/claude-opus-5-5")
  assert.equal(codeOf(() => plannerAnswerQuestion(t.board, dir, task.id, technical, "Again.", PLANNER)), "question_already_answered")
  const other = callTool(t.board, "board_answer", { ...PLANNER, agent: "builder" }, { id: task.id, ref: product, answer: "No." })
  assert.equal(other.ok, false)
  assert.equal(other.body.error, "planner_only")
  const escalated = callTool(t.board, "board_escalate", PLANNER, { id: task.id, ref: product, why: "This changes who the product is for." })
  assert.equal(escalated.ok, true)
  assert.equal(escalatedQuestions(t.board.events, task.id)[0]?.ref, product)
  assert.equal(openQuestions(t.board.events, task.id).some((item) => item.ref === product), true)
  assert.equal(plannerOpenQuestions(t.board.events, task.id).some((item) => item.ref === product), false)
  assert.equal(t.board.eligible("builder").some((item) => item.id === task.id), false)
  assert.equal(codeOf(() => plannerAnswerQuestion(t.board, dir, task.id, product, "No.", PLANNER)), "question_escalated")
  assert.equal(callTool(t.board, "board_escalate", { ...PLANNER, agent: "builder" }, { id: task.id, ref: product, why: "no" }).body.error, "planner_only")
  assert.equal(codeOf(() => t.board.escalate(task.id, product, "again", "planner")), "question_escalated")
  t.board.answer(task.id, "Not in this release.", { ref: product, answeredBy: "owner" })
  assert.equal(foldQuestions(t.board.events, task.id).find((item) => item.ref === product)?.state, "answered")
  t.board.close()
})

test("settled rows, acks, overrule rate, and owner overrule", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const dir = join(t.dir, "b")
  const [ref] = ask(t.board, task.id, [{ cause: "Which library?", topic: "technical" }])
  plannerAnswerQuestion(t.board, dir, task.id, ref, "None.", { ...PLANNER, model: "anthropic/claude" })
  const seq = foldQuestions(t.board.events, task.id).find((item) => item.ref === ref)!.answerSeq!
  let view = settledView(t.board, dir)
  assert.equal(view.rows.length, 1)
  assert.equal(view.rows[0]?.state, "open")
  assert.equal(view.rows[0]?.seq, seq)
  assert.equal(view.rows[0]?.model, "anthropic/claude")
  assert.equal(view.rows[0]?.answer, "None.")
  assert.equal(view.rows[0]?.question, "Which library?")
  assert.equal(view.unacked, 1)
  assert.equal(view.stats.asked, 1)
  assert.equal(view.stats.settled, 1)
  assert.equal(view.stats.overruled, 0)
  assert.equal(view.stats.overruleRate, 0)
  const acked = ackSettled(dir, seq)
  assert.deepEqual(acked.acked, [seq])
  assert.equal(readSettledAcks(dir).has(seq), true)
  assert.equal(settledView(t.board, dir).rows[0]?.state, "fine")
  assert.equal(settledView(t.board, dir).unacked, 0)
  assert.equal(JSON.parse(readFileSync(join(dir, "state", "settled.json"), "utf8")).acked[0], seq)

  const [second] = ask(t.board, task.id, [{ cause: "Retry count?", topic: "technical" }])
  plannerAnswerQuestion(t.board, dir, task.id, second, "3.", PLANNER)
  const plannerSeq = foldQuestions(t.board.events, task.id).find((item) => item.ref === second)!.answerSeq!
  const overruled = t.board.overrule({ seq: plannerSeq, text: "Use 5.", sendBack: false })
  assert.equal(overruled.sentBack, false)
  const row = settledView(t.board, dir).rows.find((item) => item.seq === plannerSeq)!
  assert.equal(row.state, "overruled")
  assert.equal(row.overruledText, "Use 5.")
  assert.equal(row.answer, "3.")
  const thread = foldQuestions(t.board.events, task.id).find((item) => item.ref === second)!
  assert.equal(thread.answer, "Use 5.")
  assert.equal(thread.supersededBy !== undefined, true)
  assert.equal(codeOf(() => t.board.overrule({ id: task.id, ref: second, text: "Again." })), "already_overruled")
  const stats = settledView(t.board, dir).stats
  assert.equal(stats.asked, 2)
  assert.equal(stats.settled, 2)
  assert.equal(stats.overruled, 1)
  assert.equal(stats.overruleRate, 0.5)
  t.board.close()
})

test("overrule can send a held card back and inbox actions apply", async () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const dir = join(t.dir, "b")
  t.board.claim("builder", A, task.id)
  t.board.block(A.session, task.id, "question", "Hold this?", "technical")
  const ref = foldQuestions(t.board.events, task.id)[0]!.ref
  t.board.requestApproval(A.session, task.id, "the check is not green")
  t.board.decide(task.id, "reject", "not yet")
  plannerAnswerQuestion(t.board, dir, task.id, ref, "Yes.", PLANNER)
  const seq = foldQuestions(t.board.events, task.id)[0]!.answerSeq!
  const sent = t.board.overrule({ id: task.id, ref, text: "No, continue.", sendBack: true })
  assert.equal(sent.sentBack, true)
  assert.equal(t.board.get(task.id).run.phase, "queued")
  assert.equal(settledView(t.board, dir).rows[0]?.canSendBack, false)

  const parsed = actionFrom({ action: "overrule", seq, text: "No, continue." })
  assert.ok(!("error" in parsed))
  assert.equal(parsed.action, "overrule")
  const ack = actionFrom({ action: "settled_ack", seq })
  assert.ok(!("error" in ack))
  assert.deepEqual(ack.args, { seq })
  assert.equal(codeOf(() => applyRoutingAction(t.board, "settled_ack", { seq: 999 })), "not_planner_answer")
  applyRoutingAction(t.board, "settled_ack", { seq })
  assert.equal(readSettledAcks(dir).has(seq) || readSettledAcks(join(boardLayout(t.board.logPath).boardDir)).has(seq), true)

  const [fresh] = ask(t.board, task.id, [{ cause: "One more?", topic: "technical" }])
  plannerAnswerQuestion(t.board, dir, task.id, fresh, "Later.", PLANNER)
  const freshSeq = foldQuestions(t.board.events, task.id).find((item) => item.ref === fresh)!.answerSeq!
  const item = parseItem(JSON.stringify({
    version: 1, id: "aaaaaaaaaaaaaaaa", created_at: "2026-06-01T00:00:00.000Z", by: { user: "u" },
    action: "overrule", args: { seq: freshSeq, text: "Now.", sendBack: false },
  }), 200)
  await applyItem(t.board, item)
  assert.equal(foldQuestions(t.board.events, task.id).find((row) => row.ref === fresh)?.overruledAnswer, "Now.")

  t.board.close()
  const readonly = Board.openReadOnly(t.logPath, loadConfig(dir))
  assert.equal(codeOf(() => applyRoutingAction(readonly, "settled_ack", { seq })), "read_only")
  assert.equal(codeOf(() => applyRoutingAction(readonly, "overrule", { seq: freshSeq, text: "Nope." })), "read_only")
  readonly.close()
})
