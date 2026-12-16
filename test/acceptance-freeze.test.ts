import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, B, PASS, tmpBoard } from "./helpers.ts"
import { BoardError } from "../src/store.ts"

const PLAN = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }
const acceptance = [{ id: "ship", text: "Ships" }]
const rewritten = [{ id: "ship", text: "Anything goes" }]

function claimed(fields?: Record<string, unknown>) {
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "spec" }, "planner")
  t.board.claim("planner", PLAN, spec.id)
  t.board.submit(PLAN.session, spec.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  t.board.verify("s-crit", spec.id, { verdict: "accept" })
  t.board.decide(spec.id, "approve")
  t.board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  const task = t.board.file({ kind: "task", title: "Bound it", cites: [spec.id], ...(fields ? { fields } : {}) }, "planner")
  t.board.submit("s-split", spec.id, { summary: "tasks" })
  t.board.claim("builder", A, task.id)
  return { t, id: task.id }
}

function refusal(fn: () => unknown) {
  try { fn() } catch (error) {
    return error instanceof BoardError ? error : new BoardError("no_error", String(error))
  }
  return new BoardError("no_error", "")
}

test("a builder submit that includes acceptance is refused and writes nothing", () => {
  const { t, id } = claimed({ acceptance })
  const before = t.board.get(id)
  const fields = structuredClone(before.fields)
  const phase = before.run.phase
  const events = t.board.events.length
  const changed = refusal(() => t.board.submit(A.session, id, { evidence: PASS, fields: { acceptance: rewritten, goal: "nope" } }))
  assert.equal(changed.code, "acceptance_frozen")
  assert.equal(changed.message, "Acceptance criteria are frozen once a task is claimed.")
  assert.equal(changed.next, "Hold the card and note the needed change; the planner or the owner changes acceptance and the card goes back to the queue.")
  assert.equal(t.board.events.length, events)
  assert.deepEqual(t.board.get(id).fields, fields)
  assert.equal(t.board.get(id).run.phase, phase)

  const same = refusal(() => t.board.submit(A.session, id, { evidence: PASS, fields: { acceptance } }))
  assert.equal(same.code, "acceptance_frozen")
  assert.equal(t.board.events.length, events)
  assert.deepEqual(t.board.get(id).fields, fields)
  assert.equal(t.board.get(id).run.phase, phase)

  const submitted = t.board.submit(A.session, id, { evidence: PASS, fields: { goal: "Ship it" } })
  assert.equal(submitted.fields.goal, "Ship it")
  assert.deepEqual(submitted.fields.acceptance, acceptance)
  t.board.close()
})

test("a planner can still set acceptance, and a validator cannot replace it on board_verify", () => {
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "spec" }, "planner")
  t.board.claim("planner", PLAN, spec.id)
  const drafted = t.board.submit(PLAN.session, spec.id, { summary: "draft", fields: { acceptance } })
  assert.deepEqual(drafted.fields.acceptance, acceptance)
  t.board.close()

  const review = claimed({ acceptance })
  assert.equal(refusal(() => review.t.board.submit(A.session, review.id, { evidence: PASS, fields: { acceptance: rewritten } })).code, "acceptance_frozen")
  review.t.board.submit(A.session, review.id, { evidence: PASS })
  review.t.board.claim("reviewer", B, review.id)
  const current = review.t.board.get(review.id).fields.acceptance
  review.t.board.verify(B.session, review.id, { verdict: "accept", criteria: [{ id: "ship", state: "pass" }] })
  assert.deepEqual(review.t.board.get(review.id).fields.acceptance, [{ id: "ship", text: "Ships", state: "pass" }])
  assert.deepEqual((current as { text: string }[])[0]!.text, "Ships")
  review.t.board.close()
})

test("a validator submit cannot send acceptance", () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "b", "workflows", "review-first.yaml"), "name: review-first\napplies_to: task\nflow:\n  - step: reviewer.check\n")
  t.board.close()
  const board = t.reopen()
  const spec = board.file({ kind: "spec_row", title: "spec" }, "planner")
  board.claim("planner", PLAN, spec.id)
  board.submit(PLAN.session, spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  const task = board.file({ kind: "task", title: "check", cites: [spec.id], workflow: "review-first", fields: { acceptance } }, "planner")
  board.submit("s-split", spec.id, { summary: "tasks" })
  board.claim("reviewer", B, task.id)
  const events = board.events.length
  const error = refusal(() => board.submit(B.session, task.id, { fields: { acceptance: rewritten } }))
  assert.equal(error.code, "acceptance_frozen")
  assert.equal(board.events.length, events)
  assert.deepEqual(board.get(task.id).fields.acceptance, acceptance)
  board.close()
})
