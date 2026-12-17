import assert from "node:assert/strict"
import { test } from "node:test"
import { collapseLines, lineCounts, lineDiff, wordDiff } from "../../src/web/app/suggestions/diff.ts"

test("word diff keeps shared words and marks the edit", () => {
  const parts = wordDiff("Ship inbox replay", "Ship suggestion review")
  const removed = parts.filter((part) => part.kind === "del").map((part) => part.text).join("")
  const added = parts.filter((part) => part.kind === "add").map((part) => part.text).join("")
  assert.match(parts.filter((part) => part.kind === "same").map((part) => part.text).join(""), /Ship/)
  assert.match(removed, /inbox/)
  assert.match(removed, /replay/)
  assert.match(added, /suggestion/)
  assert.match(added, /review/)
})

test("line diff collapses an unchanged run longer than two lines", () => {
  const from = ["a", "b", "c", "d", "e", "old"].join("\n")
  const to = ["a", "b", "c", "d", "e", "new"].join("\n")
  const rows = collapseLines(lineDiff(from, to))
  assert.equal(rows[0]?.type, "fold")
  assert.equal(rows[0]?.type === "fold" ? rows[0].lines.length : 0, 5)
  assert.deepEqual(rows.slice(1), [{ type: "line", kind: "del", text: "old" }, { type: "line", kind: "add", text: "new" }])
  assert.deepEqual(lineCounts(lineDiff(from, to)), { added: 1, removed: 1 })
})

test("a short unchanged run stays expanded", () => {
  const rows = collapseLines(lineDiff("a\nold", "a\nnew"))
  assert.equal(rows.some((row) => row.type === "fold"), false)
  assert.equal(rows.filter((row) => row.type === "line" && row.kind === "same").length, 1)
})
