import { test } from "node:test"
import assert from "node:assert/strict"
import { PASS, tmpBoard } from "./helpers.ts"

test("README first board: owner files, planner drafts, reviewer accepts, owner approves, builder and reviewer finish the task", () => {
  let clock = Date.parse("2026-01-01T00:00:00Z")
  const t = tmpBoard(() => new Date(clock))
  const advance = (m: number) => { clock += m * 60_000 }
  const needs = () => t.board.list({ needsYou: true }).map((r) => r.id)

  const s = t.board.file({ kind: "spec_row", title: "Retry bound" }, "owner")
  assert.equal(s.id, "S-1")
  assert.equal(s.run.phase, "queued")
  assert.deepEqual(needs(), [])

  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("s-plan", s.id, { summary: "draft" })
  assert.equal(t.board.get(s.id).run.phase, "queued")
  assert.deepEqual(needs(), [])

  t.board.claim("reviewer", { session: "s-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-rev", s.id, { verdict: "accept" })
  assert.equal(t.board.get(s.id).run.phase, "awaiting_approval")
  assert.deepEqual(needs(), ["S-1"])

  t.board.decide(s.id, "approve")
  assert.equal(t.board.get(s.id).status, "approved")
  assert.deepEqual(needs(), [])

  const task = t.board.file({ kind: "task", title: "Honor the bound", cites: [s.id] }, "owner")
  assert.equal(task.id, "T-1")
  t.board.claim("builder", { session: "s-b", model: "openai/gpt-6.2-sol", agent: "builder" })
  t.board.submit("s-b", task.id, { evidence: PASS })
  assert.equal(t.board.get(task.id).run.phase, "queued")
  t.board.claim("reviewer", { session: "s-rev2", model: "anthropic/claude-opus-5-5", agent: "reviewer" })
  t.board.verify("s-rev2", task.id, { verdict: "accept" })
  assert.equal(t.board.get(task.id).status, "done")
  assert.deepEqual(needs(), [])
  advance(0)
})
