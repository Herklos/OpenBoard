import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { A, B, PASS, codeOf, tmpBoard } from "./helpers.ts"
import { TOOLS } from "../src/tools.ts"
import { acceptanceLine } from "../src/web/app/model.ts"

const acceptance = [
  { id: "a", text: "Ships" },
  { id: "b", text: "Stays", state: "todo" as const },
  { id: "c", text: "Noted" },
]

function atReview() {
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: `spec` }, "planner")
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  t.board.submit("s-plan", spec.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  t.board.verify("s-crit", spec.id, { verdict: "accept" })
  t.board.decide(spec.id, "approve")
  t.board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  const task = t.board.file({ kind: "task", title: "task", cites: [spec.id], fields: { acceptance } }, "planner")
  t.board.submit("s-split", spec.id, { summary: "tasks" })
  t.board.claim("builder", A, task.id)
  t.board.submit(A.session, task.id, { evidence: PASS })
  t.board.claim("reviewer", B, task.id)
  return { t, id: task.id }
}

test("board_verify schema accepts an optional criteria list", () => {
  const input = TOOLS.find((tool) => tool.name === "board_verify")!.input as {
    required: string[]
    properties: { criteria: { type: string; items: { required: string[]; properties: { state: { enum: string[] } } } } }
  }
  assert.equal(input.properties.criteria.type, "array")
  assert.equal(input.required.includes("criteria"), false)
  assert.deepEqual(input.properties.criteria.items.required, ["id", "state"])
  assert.deepEqual(input.properties.criteria.items.properties.state.enum, ["pass", "fail", "na"])
})

test("verify writes the listed acceptance states and leaves the rest", () => {
  const accepted = atReview()
  accepted.t.board.verify(B.session, accepted.id, {
    verdict: "accept",
    criteria: [{ id: "a", state: "pass" }, { id: "c", state: "na" }],
  })
  assert.deepEqual(accepted.t.board.get(accepted.id).fields.acceptance, [
    { id: "a", text: "Ships", state: "pass" },
    { id: "b", text: "Stays", state: "todo" },
    { id: "c", text: "Noted", state: "na" },
  ])
  assert.equal(acceptanceLine(accepted.t.board.get(accepted.id).fields.acceptance as { state?: string }[]), "1 of 3 met")

  const rejected = atReview()
  rejected.t.board.verify(B.session, rejected.id, {
    verdict: "reject",
    reason: "b stays open",
    criteria: [{ id: "a", state: "pass" }, { id: "b", state: "fail" }],
  })
  assert.deepEqual(rejected.t.board.get(rejected.id).fields.acceptance, [
    { id: "a", text: "Ships", state: "pass" },
    { id: "b", text: "Stays", state: "fail" },
    { id: "c", text: "Noted" },
  ])
  assert.equal(acceptanceLine(rejected.t.board.get(rejected.id).fields.acceptance as { state?: string }[]), "1 of 3 met")
  accepted.t.board.close()
  rejected.t.board.close()
})

test("accept with a failed criterion is refused and writes nothing", () => {
  const { t, id } = atReview()
  const error = codeOf(() => t.board.verify(B.session, id, { verdict: "accept", criteria: [{ id: "a", state: "fail" }] }))
  assert.equal(error, "criteria_failed")
  assert.deepEqual(t.board.get(id).fields.acceptance, acceptance)
  assert.equal(t.board.get(id).run.phase, "leased")
  t.board.close()
})

test("an unknown id, a duplicate or a bad state is refused", () => {
  const { t, id } = atReview()
  const nextOf = (criteria: unknown) => {
    try { t.board.verify(B.session, id, { verdict: "reject", reason: "no", criteria }) }
    catch (error) { return (error as { code?: string; next?: string }) }
    return { code: "no_error", next: "" }
  }
  for (const criteria of [[{ id: "missing", state: "pass" }], [{ id: "a", state: "pass" }, { id: "a", state: "fail" }], [{ id: "a", state: "todo" }]]) {
    const error = nextOf(criteria)
    assert.equal(error.code, "schema_invalid")
    assert.match(error.next ?? "", /acceptance|pass|once/)
  }
  assert.deepEqual(t.board.get(id).fields.acceptance, acceptance)
  t.board.close()
})

test("replay applies acceptance states once, and a verdict without criteria leaves states unset", () => {
  const { t, id } = atReview()
  t.board.verify(B.session, id, { verdict: "accept", criteria: [{ id: "a", state: "pass" }] })
  const log = readFileSync(t.logPath, "utf8")
  assert.equal(log.split('"state":"pass"').length - 1, 1)
  t.board.close()
  const replay = t.reopen()
  try {
    const items = replay.get(id).fields.acceptance as { id: string; state?: string }[]
    assert.equal(items.find((item) => item.id === "a")?.state, "pass")
    assert.equal(items.find((item) => item.id === "b")?.state, "todo")
    assert.equal(items.find((item) => item.id === "c")?.state, undefined)
    assert.equal(acceptanceLine(items), "1 of 3 met")
  } finally { replay.close() }

  const plain = atReview()
  plain.t.board.verify(B.session, plain.id, { verdict: "accept" })
  plain.t.board.close()
  const again = plain.t.reopen()
  try {
    assert.deepEqual(again.get(plain.id).fields.acceptance, acceptance)
  } finally { again.close() }
})
