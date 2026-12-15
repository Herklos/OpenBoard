import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import type { BoardEvent } from "../src/events.ts"
import { boardStats } from "../src/stats.ts"
import { statsTiles } from "../src/web/app/present.ts"

test("stats tiles use the server totals for the journal fixture", () => {
  const events = JSON.parse(readFileSync(new URL("./fixtures/stats-journal.json", import.meta.url), "utf8")) as BoardEvent[]
  const stats = boardStats(events, { since: "2026-12-08T00:00:00.000Z", until: "2026-12-15T21:30:00.000Z", verifiers: new Set(["reviewer"]) })
  const tiles = statsTiles(stats)
  assert.equal(tiles.cards, "3")
  assert.equal(tiles.kinds, "3 spec_row")
  const usage = stats.usage as { total: { total: number } }
  assert.equal(usage.total.total, 3_927_386)
  assert.equal(tiles.tokens, "3.92M")
  assert.equal(tiles.tokenNote, "partial: 13 sessions without usage")
  assert.match(tiles.spend, /\$2\.98/)
  assert.equal(tiles.spendNote, "partial: 13 sessions without usage")
  assert.equal(typeof tiles.cycle, "string")
  assert.notEqual(tiles.cycle, "n/a")
  const text = [tiles.cards, tiles.kinds, tiles.cycle, tiles.tokens, tiles.tokenNote, tiles.spend, tiles.spendNote].join(" ")
  assert.doesNotMatch(text, /no pricing/)
})
