import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, B, PASS, codeOf, readyTask, tmpBoard } from "./helpers.ts"
import { viewsFromBoard } from "../src/views.ts"

const acceptance = [
  { id: "a", text: "Calls over the limit get 429", gate: "test", check: "api-limit.test.ts" },
  { id: "b", text: "The limit is set in config", gate: "review" },
  { id: "c", text: "Retry-After is present" },
]

function recordOf(t: ReturnType<typeof tmpBoard>, id: string, now: Date) {
  return viewsFromBoard(t.board, { now, view: "record", id }).record as Record<string, unknown>
}

test("acceptance gate is test or review, and a test item may name its check", () => {
  const t = tmpBoard()
  const id = readyTask(t, "gates", { acceptance })
  assert.deepEqual(t.board.get(id).fields.acceptance, acceptance)
  const spec = t.board.get(id).cites[0]!
  const file = (fields: Record<string, unknown>) => codeOf(() => t.board.file({ kind: "task", title: "bad", cites: [spec], fields }, "planner"))
  assert.equal(file({ acceptance: [{ id: "a", text: "x", gate: "must" }] }), "schema_invalid")
  assert.equal(file({ acceptance: [{ id: "a", text: "x", gate: "review", check: "npm test" }] }), "schema_invalid")
  assert.equal(file({ acceptance: [{ id: "a", text: "x", check: "npm test" }] }), "schema_invalid")
  t.board.close()
})

test("a task cannot change acceptance on submit after it is claimed", () => {
  const t = tmpBoard()
  const id = readyTask(t, "frozen", { acceptance: [{ id: "a", text: "Ships" }] })
  t.board.claim("builder", A, id)
  const error = codeOf(() => t.board.submit(A.session, id, { evidence: PASS, fields: { acceptance: [{ id: "a", text: "Rewritten" }] } }))
  assert.equal(error, "acceptance_frozen")
  assert.deepEqual(t.board.get(id).fields.acceptance, [{ id: "a", text: "Ships" }])
  assert.equal(codeOf(() => t.board.submit(A.session, id, { evidence: PASS, fields: { acceptance: [{ id: "a", text: "Ships" }] } })), "acceptance_frozen")
  assert.equal(codeOf(() => t.board.submit(A.session, id, { evidence: PASS })), "no_error")
  const view = recordOf(t, id, new Date())
  assert.equal(view.acceptanceFrozen, true)
  t.board.close()
})

test("reject stores a rule id on the existing event and the record view", () => {
  const t = tmpBoard()
  const id = readyTask(t, "sent back", { acceptance: [{ id: "a", text: "The 11th call returns 429" }] })
  t.board.claim("builder", A, id)
  t.board.submit(A.session, id, { evidence: PASS })
  t.board.claim("reviewer", B, id)
  assert.equal(codeOf(() => t.board.verify(B.session, id, { verdict: "reject", reason: "no", rule: "nope" })), "schema_invalid")
  assert.equal(codeOf(() => t.board.verify(B.session, id, { verdict: "accept", rule: "OB4" })), "schema_invalid")
  t.board.verify(B.session, id, { verdict: "reject", reason: "The 11th call returns 429", rule: "OB4" })
  const line = t.board.events.find((event) => event.data.id === id && event.data.rule === "OB4")
  assert.ok(line)
  assert.equal(line.type, "advanced")
  const view = recordOf(t, id, new Date())
  assert.deepEqual(view.sentBack, { times: 1, rule: "OB4", clause: "The 11th call returns 429" })
  t.board.close()
})

test("a rule id must be one of the known ids when rules.yaml exists", () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "b", "rules.yaml"), "rules:\n  - OB4\n  - L1\n")
  t.board.close()
  const board = t.reopen()
  const id = readyTask({ ...t, board }, "known rule", { acceptance: [{ id: "a", text: "Ships" }] })
  board.claim("builder", A, id)
  board.submit(A.session, id, { evidence: PASS })
  board.claim("reviewer", B, id)
  assert.equal(codeOf(() => board.verify(B.session, id, { verdict: "reject", reason: "miss", rule: "OB9" })), "schema_invalid")
  assert.equal(codeOf(() => board.verify(B.session, id, { verdict: "reject", reason: "miss", rule: "L1" })), "no_error")
  board.close()
})

test("stage time is the journal time in each stage", () => {
  let now = Date.parse("2026-12-16T10:00:00.000Z")
  const t = tmpBoard(() => new Date(now))
  const id = readyTask(t, "times")
  now += 2 * 60 * 60 * 1000
  t.board.claim("builder", A, id)
  now += 11 * 60 * 1000
  t.board.submit(A.session, id, { evidence: PASS })
  now += 4 * 60 * 1000
  t.board.claim("reviewer", B, id)
  now += 6 * 60 * 1000
  t.board.verify(B.session, id, { verdict: "reject", reason: "again" })
  const view = recordOf(t, id, new Date(now))
  assert.deepEqual(view.stageTimes, [
    { stage: "draft", ms: 0 },
    { stage: "ready", ms: 2 * 60 * 60 * 1000 },
    { stage: "running", ms: 17 * 60 * 1000 },
    { stage: "review", ms: 4 * 60 * 1000 },
    { stage: "needs_you", ms: 0 },
  ])
  t.board.close()
})

test("question blocks already in the journal are a thread", () => {
  const t = tmpBoard()
  const id = readyTask(t, "ask")
  t.board.claim("builder", A, id)
  t.board.block(A.session, id, "question", "Should the limit count per session?")
  t.board.unblock(A.session, id, "Per session.")
  t.board.block(A.session, id, "question", "Count the retry?")
  const view = recordOf(t, id, new Date())
  const threads = view.questions as { question: string; askedBy: string; state: string; answer?: string; answeredBy?: string }[]
  assert.equal(threads.length, 2)
  assert.equal(threads[0]!.question, "Should the limit count per session?")
  assert.equal(threads[0]!.askedBy, "builder")
  assert.equal(threads[0]!.state, "answered")
  assert.equal(threads[0]!.answer, "Per session.")
  assert.equal(threads[0]!.answeredBy, "builder")
  assert.equal(threads[1]!.state, "open")
  assert.equal(threads[1]!.answer, undefined)
  t.board.close()
})
