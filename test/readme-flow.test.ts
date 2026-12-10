import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { PASS, tmpBoard, tmpProject, ROOT } from "./helpers.ts"

test("README first board: owner files, planner drafts, reviewer accepts, owner approves, builder and reviewer finish the task", () => {
  const t = tmpBoard(() => new Date("2026-01-01T00:00:00Z"))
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
  assert.equal(t.board.get(s.id).run.phase, "queued")
  assert.deepEqual(needs(), [])

  t.board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" })
  assert.throws(() => t.board.submit("s-split", s.id, { summary: "no tasks yet" }), (e: any) => e.code === "tasks_cite_spec")
  const task = t.board.file({ kind: "task", title: "Honor the bound", body: "A test fails when the retry count exceeds the bound.", cites: [s.id] }, "planner")
  assert.equal(task.id, "T-1")
  t.board.submit("s-split", s.id, { summary: "one task" })
  assert.equal(t.board.get(s.id).status, "approved")
  assert.equal(t.board.get(s.id).run.phase, "done")
  assert.deepEqual(needs(), [])
  t.board.claim("builder", { session: "s-b", model: "openai/gpt-6.2-sol", agent: "builder" })
  t.board.submit("s-b", task.id, { evidence: PASS })
  assert.equal(t.board.get(task.id).run.phase, "queued")
  t.board.claim("reviewer", { session: "s-rev2", model: "anthropic/claude-opus-5-5", agent: "reviewer" })
  t.board.verify("s-rev2", task.id, { verdict: "accept" })
  assert.equal(t.board.get(task.id).status, "done")
  assert.deepEqual(needs(), [])
})

test("README hand gestures are the CLI and queue when no server is writing", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  assert.match(readme, /openboard approve S-1 --yes/)
  assert.match(readme, /openboard file --kind spec_row/)
  assert.match(readme, /No server/)
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const filed = p.cli(["file", "--kind", "spec_row", "--title", "Retry bound", "--wait", "0"])
  assert.equal(filed.code, 2, filed.out)
  assert.match(filed.out, /no server holds the board/)
})
