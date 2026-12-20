import assert from "node:assert/strict"
import { test } from "node:test"
import { getNavItems, resolveActiveTab } from "../../apps/openboard/src/components/shell/nav.ts"

test("getNavItems returns 5 desktop topbar tabs and 4 phone bottom tabs", () => {
  const desktop = getNavItems("topbar", "web")
  assert.deepEqual(desktop.map((item) => item.key), ["board", "needs", "activity", "agents", "settings"])

  const phoneWeb = getNavItems("tabs", "web")
  assert.deepEqual(phoneWeb.map((item) => item.key), ["needs", "board", "activity", "settings"])
  assert.equal(phoneWeb[3]!.label, "Settings")

  const phoneNative = getNavItems("tabs", "ios")
  assert.deepEqual(phoneNative.map((item) => item.key), ["needs", "board", "activity", "settings"])
  assert.equal(phoneNative[3]!.label, "Instances")
})

test("resolveActiveTab matches the active tab from root paths", () => {
  assert.equal(resolveActiveTab("/board"), "board")
  assert.equal(resolveActiveTab("/needs"), "needs")
  assert.equal(resolveActiveTab("/activity"), "activity")
  assert.equal(resolveActiveTab("/agents"), "agents")
  assert.equal(resolveActiveTab("/settings"), "settings")
  assert.equal(resolveActiveTab("/"), "board")
  assert.equal(resolveActiveTab("/product/signals"), null)
  assert.equal(resolveActiveTab("/product/context"), null)
  assert.equal(resolveActiveTab("/stats"), null)
})
