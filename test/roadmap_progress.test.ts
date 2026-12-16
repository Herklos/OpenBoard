import assert from "node:assert/strict"
import { test } from "node:test"
import { viewsFromBoard } from "../src/views.ts"
import { A, B, PASS, approveAll, doneTask, readyTask, tmpBoard } from "./helpers.ts"

test("roadmap releases count card stages from part_of and targets", () => {
  const t = tmpBoard()
  const now = new Date()
  const current = t.board.file({ kind: "release", title: "Now", fields: { date: "2026-12-20" } }, "releaser")
  const later = t.board.file({ kind: "release", title: "Later", fields: { date: "2027-02-01" } }, "releaser")
  const shipped = t.board.file({ kind: "release", title: "Shipped", fields: { date: "2026-06-01" } }, "releaser")
  const milestone = t.board.file({ kind: "milestone", title: "M1", fields: { date: "2026-12-28" } }, "roadmapper")

  const done = doneTask(t, "Done card")
  const ready = readyTask(t, "Ready card")
  const running = readyTask(t, "Running card")
  t.board.claim("builder", { session: "s-run", model: A.model, agent: "builder" }, running)
  const review = readyTask(t, "Review card")
  t.board.claim("builder", { session: "s-build-review", model: A.model, agent: "builder" }, review)
  t.board.submit("s-build-review", review, { evidence: PASS, summary: "ready for review" })
  const needs = readyTask(t, "Needs card")
  t.board.claim("builder", { session: "s-build-needs", model: A.model, agent: "builder" }, needs)
  t.board.submit("s-build-needs", needs, { evidence: PASS, summary: "hold" })
  t.board.claim("reviewer", B, needs)
  t.board.verify(B.session, needs, { verdict: "blocked", reason: "needs a product decision" })
  const draft = t.board.file({ kind: "epic", title: "Draft epic", fields: { acceptance: "listed" } }, "roadmapper")
  const elsewhere = readyTask(t, "Later card")
  const shippedTask = doneTask(t, "Shipped card")
  const milestoneTask = readyTask(t, "Milestone card")
  const shipsOnly = readyTask(t, "Ships only")

  for (const id of [done, ready, running, review, needs]) t.board.link(id, { type: "part_of", target: current.id }, "owner")
  t.board.link(draft.id, { type: "targets", target: current.id }, "owner")
  t.board.link(elsewhere, { type: "part_of", target: later.id }, "owner")
  t.board.link(shippedTask, { type: "ships_in", target: shipped.id }, "owner")
  t.board.link(milestoneTask, { type: "part_of", target: milestone.id }, "owner")
  t.board.link(shipsOnly, { type: "ships_in", target: current.id }, "owner")
  approveAll(t, shipped.id, { session: "s-rel", model: "openai/gpt-6.2-sol", agent: "releaser" })

  const road = viewsFromBoard(t.board, { now, view: "roadmap" }) as { roadmap: { releases: { id: string; title: string; released: boolean; toGo: number; stages: Record<string, number> }[] } }
  const byTitle = new Map(road.roadmap.releases.map((row) => [row.title, row]))
  assert.deepEqual(byTitle.get("Now")?.stages, { done: 1, review: 1, running: 1, ready: 1, needs_you: 1, draft: 1 })
  assert.equal(byTitle.get("Now")?.toGo, 5)
  assert.equal(byTitle.get("Now")?.released, false)
  assert.equal(byTitle.get("Later")?.toGo, 1)
  assert.equal(byTitle.get("Later")?.stages.ready, 1)
  assert.equal(byTitle.get("M1")?.toGo, 1)
  assert.equal(byTitle.get("M1")?.stages.ready, 1)
  assert.equal(byTitle.get("Shipped")?.released, true)
  assert.equal(byTitle.get("Shipped")?.stages.done, 0)
  assert.equal(byTitle.get("Shipped")?.toGo, 0)
})
