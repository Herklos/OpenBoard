import assert from "node:assert/strict"
import { test } from "node:test"
import { resolveRailMode, readRailOpen, writeRailOpen, setAgentsRail, setRailStorage } from "../../../apps/openboard/src/team/rail-pref.ts"

test("resolveRailMode matches desktop, desktop+Ask, tablet, phone, and closed viewports", () => {
  assert.equal(resolveRailMode(false, 1440, false), "hidden")
  assert.equal(resolveRailMode(true, 1440, false), "full")
  assert.equal(resolveRailMode(true, 1200, true), "rail")
  assert.equal(resolveRailMode(true, 1440, true), "full")
  assert.equal(resolveRailMode(true, 900, false), "full")
  assert.equal(resolveRailMode(true, 900, true), "rail")
  assert.equal(resolveRailMode(true, 820, false), "full")
  assert.equal(resolveRailMode(true, 819, false), "rail")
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

test("rail preference tolerates blocked window.localStorage getter", () => {
  const origWindow = (globalThis as { window?: unknown }).window
  const fakeWin = {}
  Object.defineProperty(fakeWin, "localStorage", {
    get() { throw new Error("SecurityError: storage blocked") },
    configurable: true,
  })
  setRailStorage(null)
  ;(globalThis as { window?: unknown }).window = fakeWin
  try {
    assert.equal(readRailOpen(), false)
    assert.doesNotThrow(() => writeRailOpen(true))
    assert.doesNotThrow(() => setAgentsRail(true))
  } finally {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = origWindow
    setRailStorage(null)
  }
})

test("rail defaults open on viewports >= 1040px unless explicitly closed in storage", () => {
  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v) },
  }
  assert.equal(readRailOpen(storage, 1440), true)
  assert.equal(readRailOpen(storage, 1040), true)
  assert.equal(readRailOpen(storage, 1039), false)
  assert.equal(readRailOpen(storage, 820), false)
  writeRailOpen(false, storage)
  assert.equal(readRailOpen(storage, 1440), false)
  writeRailOpen(true, storage)
  assert.equal(readRailOpen(storage, 820), true)
})
