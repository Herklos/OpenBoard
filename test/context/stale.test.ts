import assert from "node:assert/strict"
import { test } from "node:test"
import { contextStale } from "../../src/context/stale.ts"

const NOW = new Date("2026-06-30T00:00:00.000Z")
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()

test("contextStale is quiet when empty, while a draft exists, within 7 days, or with no save time", () => {
  assert.equal(contextStale({ empty: true, draft: false, savedAt: day(40), doneAt: [day(1)], now: NOW }), null)
  assert.equal(contextStale({ empty: false, draft: true, savedAt: day(40), doneAt: Array.from({ length: 10 }, () => day(1)), now: NOW }), null)
  assert.equal(contextStale({ empty: false, draft: false, savedAt: day(6), doneAt: Array.from({ length: 12 }, () => day(1)), now: NOW }), null)
  assert.equal(contextStale({ empty: false, draft: false, savedAt: null, doneAt: [day(1)], now: NOW }), null)
})

test("contextStale counts done cards strictly after the save, then a 30 day move", () => {
  const after = Array.from({ length: 10 }, () => day(1))
  assert.deepEqual(contextStale({ empty: false, draft: false, savedAt: day(8), doneAt: [...after, day(9)], now: NOW }), { reason: "10 cards done since the last save." })
  assert.equal(contextStale({ empty: false, draft: false, savedAt: day(8), doneAt: [day(9), day(20)], now: NOW }), null)
  assert.deepEqual(contextStale({ empty: false, draft: false, savedAt: day(30), doneAt: [day(1)], now: NOW }), { reason: "Saved 30 days ago, and work has moved since." })
  assert.equal(contextStale({ empty: false, draft: false, savedAt: day(30), doneAt: [day(31)], now: NOW }), null)
  assert.deepEqual(contextStale({ empty: false, draft: false, savedAt: day(40), doneAt: Array.from({ length: 10 }, () => day(1)), now: NOW }), { reason: "10 cards done since the last save." })
})
