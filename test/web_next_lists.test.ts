import assert from "node:assert/strict"
import { test } from "node:test"
import { viewsFromBoard } from "../src/views.ts"
import { tmpBoard } from "./helpers.ts"
import { epicGroups, kindChips, moveRow, placeColumn, reviewRows, shownStat, windowRange } from "../src/web/app/present.ts"

test("board columns map engine columns and hide zero kind chips", () => {
  assert.equal(placeColumn({ column: "queued", status: "open" }), "draft")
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

test("n/a stays n/a and zero stays zero", () => {
  assert.deepEqual(shownStat("n/a (no pricing for gpt-4.1)"), { text: "n/a", reason: "no pricing for gpt-4.1" })
  assert.deepEqual(shownStat(0), { text: "0" })
  assert.deepEqual(shownStat(undefined), { text: "n/a" })
  assert.equal(shownStat("n/a (no leases)").text, "n/a")
})

test("the window renders the visible rows plus ten", () => {
  const range = windowRange(200, 440, 200, 44)
  assert.equal(range.start, 10)
  assert.equal(range.end, 10 + Math.ceil(200 / 44) + 10)
  assert.equal(moveRow(0, 4, "j"), 1)
  assert.equal(moveRow(3, 4, "j"), 3)
  assert.equal(moveRow(2, 4, "k"), 1)
  assert.equal(moveRow(0, 4, "k"), 0)
})

test("a record names its epic when it is part of one", () => {
  const t = tmpBoard()
  const epic = t.board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  const spec = t.board.file({ kind: "spec_row", title: "Add shout", links: [{ type: "part_of", target: epic.id }] }, "owner")
  const rows = viewsFromBoard(t.board, { now: new Date(), view: "records" }).records as { items: { id: string; epic?: string }[] }
  assert.equal(rows.items.find((row) => row.id === spec.id)?.epic, epic.id)
  assert.equal(rows.items.find((row) => row.id === epic.id)?.epic, undefined)
})
