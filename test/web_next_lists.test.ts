import assert from "node:assert/strict"
import { test } from "node:test"
import { viewsFromBoard } from "../src/views.ts"
import { readyTask, tmpBoard } from "./helpers.ts"
import { homePill } from "../src/web/app/model.ts"
import { epicGroups, hourBars, kindChips, metaLine, pillKind, placeColumn, reviewRows } from "../src/web/app/present.ts"

test("board columns map engine columns and hide zero kind chips", () => {
  assert.equal(placeColumn({ column: "queued", status: "open" }), "draft")
  assert.equal(placeColumn({ column: "queued", status: "open", waitingReason: { kind: "guard", text: "T-1 can't start" } }), "needs_you")
  assert.equal(placeColumn({ column: "queued", status: "approved" }), "ready")
  assert.equal(placeColumn({ column: "in_progress" }), "running")
  assert.equal(placeColumn({ column: "in_review" }), "running")
  assert.equal(placeColumn({ column: "needs_you" }), "needs_you")
  assert.equal(placeColumn({ column: "held" }), "needs_you")
  assert.equal(placeColumn({ column: "failed" }), "needs_you")
  assert.equal(placeColumn({ column: "done" }), "done")
  assert.deepEqual(kindChips([]), [])
  const chips = kindChips([{ kind: "task" }, { kind: "task" }, { kind: "spec_row" }])
  assert.equal(chips[0]?.id, "all")
  assert.equal(chips.find((chip) => chip.id === "task")?.count, 2)
  assert.equal(chips.find((chip) => chip.id === "spec_row")?.count, 1)
  assert.equal(chips.some((chip) => chip.count === 0), false)
})

test("reviews are in-review rows oldest first and lists group by epic", () => {
  const rows = [
    { id: "T-1", column: "in_review", ageSeconds: 10, epic: "E-1", status: "open" },
    { id: "T-2", column: "queued", ageSeconds: 90, epic: "E-1", status: "approved" },
    { id: "S-1", column: "in_review", ageSeconds: 40, epic: "E-1", status: "open" },
    { id: "S-9", column: "done", ageSeconds: 3, status: "done" },
  ]
  assert.deepEqual(reviewRows(rows).map((row) => row.id), ["S-1", "T-1"])
  const groups = epicGroups(rows, new Map([["E-1", "Board filtering"]]))
  assert.equal(groups[0]?.id, "E-1")
  assert.equal(groups[0]?.title, "Board filtering")
  assert.equal(groups[0]?.done, 0)
  assert.equal(groups[0]?.total, 3)
  assert.equal(groups[1]?.id, "")
  assert.equal(groups[1]?.title, "No epic")
  assert.equal(groups[1]?.done, 1)
})

test("an hourly chart is hidden unless two buckets have events", () => {
  assert.equal(hourBars([]), null)
  assert.equal(hourBars([0, 0, 0]), null)
  assert.equal(hourBars([0, 2, 0]), null)
  assert.equal(hourBars([4]), null)
  assert.ok(hourBars([0, 2, 1, 0]))
})

test("queued and blocked cards show the engine waiting sentence", () => {
  const waiting = { id: "T-1", column: "queued", owner_role: "builder", ageSeconds: 120, waitingReason: { text: "No runner is on." } }
  assert.equal(metaLine(waiting), "No runner is on.")
  assert.equal(metaLine({ id: "T-2", column: "held", owner_role: "builder", ageSeconds: 90, waitingReason: { text: "Held until the dependency finishes." } }), "Held until the dependency finishes.")
  assert.equal(metaLine({ id: "T-3", column: "queued", owner_role: "builder", ageSeconds: 120 }), "builder · 2 min")
  assert.equal(metaLine({ id: "T-4", column: "in_progress", owner_role: "builder", ageSeconds: 120, waitingReason: { text: "No runner is on." } }), "builder · 2 min")
})

test("needs-you board cards use the same pill as home", () => {
  const t = tmpBoard()
  const parked = t.board.file({ kind: "spec_row", title: "Approve the release copy" }, "planner")
  t.board.claim("planner", { session: "s-gate-plan", model: "anthropic/claude", agent: "planner" }, parked.id)
  t.board.submit("s-gate-plan", parked.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-gate-review", model: "openai/gpt", agent: "reviewer" }, parked.id)
  t.board.verify("s-gate-review", parked.id, { verdict: "accept" })
  const taskId = readyTask(t, "Decide the empty copy")
  t.board.claim("builder", { session: "s-need", model: "openai/gpt", agent: "builder" }, taskId)
  t.board.requestApproval("s-need", taskId, "The empty board needs a sentence.")
  const items = (viewsFromBoard(t.board, { now: new Date(), view: "records" }).records as { items: { id: string; column?: string; kind?: string; gate?: boolean; requeueable?: boolean; seen?: { phase?: string } }[] }).items
  const question = items.find((row) => row.id === taskId)!
  const approval = items.find((row) => row.id === parked.id)!
  assert.equal(question.column, "needs_you")
  assert.equal(approval.column, "needs_you")
  assert.equal(pillKind(question), homePill(question))
  assert.equal(pillKind(question), "waiting")
  assert.equal(pillKind(approval), homePill(approval))
  assert.equal(pillKind(approval), "approval")
})

test("a record names its epic when it is part of one", () => {
  const t = tmpBoard()
  const epic = t.board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  const spec = t.board.file({ kind: "spec_row", title: "Add shout", links: [{ type: "part_of", target: epic.id }] }, "owner")
  const rows = viewsFromBoard(t.board, { now: new Date(), view: "records" }).records as { items: { id: string; epic?: string }[] }
  assert.equal(rows.items.find((row) => row.id === spec.id)?.epic, epic.id)
  assert.equal(rows.items.find((row) => row.id === epic.id)?.epic, undefined)
})
