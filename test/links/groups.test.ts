import assert from "node:assert/strict"
import { test } from "node:test"
import { briefPill, linkGroups, type LinkBrief } from "../../src/web/app/links/groups.ts"

const brief = (id: string, column: string, title = id): LinkBrief => ({ id, title, column, status: column === "done" ? "done" : "open" })

test("a card is listed once, under the strongest relation", () => {
  const groups = linkGroups({
    blocks: [brief("S-2", "ready", "Other")],
    related: [brief("S-2", "ready", "Other"), brief("S-9", "ready")],
  }, false)
  assert.deepEqual(groups.map((group) => group.label), ["Blocks", "Related"])
  assert.deepEqual(groups[0]!.rows.map((row) => row.id), ["S-2"])
  assert.deepEqual(groups[1]!.rows.map((row) => row.id), ["S-9"])
})

test("groups follow the display order and skip empty keys", () => {
  const groups = linkGroups({
    children: [brief("C-1", "ready")],
    related: [brief("R-1", "ready")],
    blocked_by: [brief("B-1", "ready")],
    parent: [brief("E-1", "ready")],
    blocks: [brief("K-1", "ready")],
  }, false)
  assert.deepEqual(groups.map((group) => group.label), ["Blocked by", "Blocks", "Part of", "Related", "Children"])
})

test("open cards come before done cards, sorted with numeric ids", () => {
  const groups = linkGroups({
    related: [brief("T-10", "ready"), brief("T-2", "done"), brief("T-1", "done"), brief("T-3", "queued")],
  }, false)
  assert.deepEqual(groups[0]!.rows.map((row) => row.id), ["T-3", "T-10", "T-1", "T-2"])
  assert.deepEqual(groups[0]!.rows.map((row) => row.done), [false, false, true, true])
})

test("more than four rows collapse to three and four do not", () => {
  const four = linkGroups({ related: ["T-1", "T-2", "T-3", "T-4"].map((id) => brief(id, "ready")) }, false)
  assert.equal(four[0]!.collapsed, false)
  assert.equal(four[0]!.rows.length, 4)
  const five = linkGroups({ related: ["T-1", "T-2", "T-3", "T-4", "T-5"].map((id) => brief(id, "ready")) }, false)
  assert.equal(five[0]!.collapsed, true)
  assert.equal(five[0]!.rows.length, 5)
})

test("group suffixes count open cards and children", () => {
  const open = linkGroups({
    blocks: [brief("T-1", "ready"), brief("T-2", "done")],
    blocked_by: [brief("S-1", "needs_you"), brief("S-3", "done")],
    children: [brief("C-1", "done"), brief("C-2", "done"), brief("C-3", "ready")],
  }, false)
  assert.equal(open.find((group) => group.key === "blocks")!.suffix, "1 card waits on this")
  assert.equal(open.find((group) => group.key === "blocked_by")!.suffix, "Waiting on 1")
  assert.equal(open.find((group) => group.key === "children")!.suffix, "2 of 3 done")
  const many = linkGroups({ blocks: [brief("T-1", "ready"), brief("T-2", "ready")] }, false)
  assert.equal(many[0]!.suffix, "2 cards wait on this")
  const done = linkGroups({ blocks: [brief("T-1", "ready")] }, true)
  assert.equal(done[0]!.suffix, "")
  const none = linkGroups({ blocks: [brief("T-1", "done")], blocked_by: [brief("S-1", "done")] }, false)
  assert.equal(none.find((group) => group.key === "blocks")!.suffix, "")
  assert.equal(none.find((group) => group.key === "blocked_by")!.suffix, "")
})

test("empty relations produce no groups", () => {
  assert.deepEqual(linkGroups(undefined, false), [])
  assert.deepEqual(linkGroups({ related: [] }, false), [])
})

test("brief pills use the live column and a quiet tone", () => {
  assert.deepEqual(briefPill({ id: "T-1", column: "draft", status: "open" }), { text: "Draft", tone: "neutral" })
  assert.deepEqual(briefPill({ id: "T-1", status: "ready" }), { text: "Ready", tone: "neutral" })
  assert.deepEqual(briefPill({ id: "T-1", status: "running" }), { text: "Running", tone: "neutral" })
  assert.deepEqual(briefPill({ id: "T-1", column: "in_review", status: "running" }), { text: "Review", tone: "neutral" })
  assert.deepEqual(briefPill({ id: "T-1", column: "review" }), { text: "Review", tone: "neutral" })
  assert.deepEqual(briefPill({ id: "T-1", column: "needs_you" }), { text: "Needs you", tone: "warn" })
  assert.deepEqual(briefPill({ id: "T-1", column: "held" }), { text: "Needs you", tone: "warn" })
  assert.deepEqual(briefPill({ id: "T-1", phase: "awaiting_approval" }), { text: "Needs you", tone: "warn" })
  assert.deepEqual(briefPill({ id: "T-1", status: "blocked" }), { text: "Blocked", tone: "danger" })
  assert.deepEqual(briefPill({ id: "T-1", column: "done" }), { text: "Done", tone: "ok" })
})
