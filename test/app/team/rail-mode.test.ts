import assert from "node:assert/strict"
import { test } from "node:test"
import { resolveRailMode, readRailOpen, writeRailOpen } from "../../../apps/openboard/src/team/rail-pref.ts"

test("resolveRailMode matches desktop, desktop+Ask, tablet, phone, and closed viewports", () => {
  assert.equal(resolveRailMode(false, 1440, false), "hidden")
  assert.equal(resolveRailMode(true, 1440, false), "full")
  assert.equal(resolveRailMode(true, 1200, true), "rail")
  assert.equal(resolveRailMode(true, 1440, true), "full")
  assert.equal(resolveRailMode(true, 900, false), "rail")
  assert.equal(resolveRailMode(true, 600, false), "rail")
  assert.equal(resolveRailMode(true, 390, false), "drawer")
  assert.equal(resolveRailMode(false, 390, false), "hidden")
})

test("rail preference persists across reloads via storage", () => {
  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v) },
  }
  assert.equal(readRailOpen(storage), false)
  writeRailOpen(true, storage)
  assert.equal(readRailOpen(storage), true)
  writeRailOpen(false, storage)
  assert.equal(readRailOpen(storage), false)
})
