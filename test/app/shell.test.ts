import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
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

test("search dialog lets Tab move focus and needs actions stay write-gated", () => {
  const search = readFileSync(new URL("../../apps/openboard/src/components/shell/SearchDialog.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(search, /event\.key !== "Tab"/)
  assert.doesNotMatch(search, /key !== "Tab"/)
  assert.match(search, /event\.key === "Tab"/)
  assert.match(search, /ArrowDown/)
  assert.match(search, /ArrowUp/)
  assert.match(search, /Enter/)
  const shell = readFileSync(new URL("../../apps/openboard/src/components/shell/AppShell.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(shell, /data-home/)
  assert.doesNotMatch(shell, /homeScreen/)
  assert.match(shell, /key\.toLowerCase\(\) === "j"/)
  assert.match(shell, /openPanel\("orchestrator"\)/)
  assert.match(shell, /hydrated \? "app-shell"/)
  assert.match(shell, /orchestrator/)
  const need = readFileSync(new URL("../../apps/openboard/src/needs/NeedCard.tsx", import.meta.url), "utf8")
  assert.match(need, /writeMode && writes\.length && !queued/)
  assert.match(need, /ok && action\.verb === "approve"/)
  const board = readFileSync(new URL("../../apps/openboard/src/board/BoardView.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(board, /dataSet: \{ doneMenu: "1" \}[\s\S]{0,80}width: 1, height: 1/)
  assert.match(board, /dataSet: \{ doneMenu: "1" \}/)
  assert.match(board, /Done cards shown for/)
  assert.match(board, /doneOpen/)
})

test("Dialog traps focus, restores it, and marks the shell inert", () => {
  const dialog = readFileSync(new URL("../../apps/openboard/src/components/ui/dialog.tsx", import.meta.url), "utf8")
  assert.match(dialog, /holdPage/)
  assert.match(dialog, /setAttribute\("inert"/)
  assert.match(dialog, /back\?\.focus\(\)/)
  assert.match(dialog, /event\.key !== "Tab"/)
  assert.match(dialog, /aria-modal/)
  const context = readFileSync(new URL("../../apps/openboard/src/instances/context.tsx", import.meta.url), "utf8")
  assert.match(context, /apply\(mapStatusFromError\(error\)/)
  assert.match(context, /if \(!stopAuth\(error\)\) return/)
  assert.match(context, /authFailed = true/)
  assert.match(context, /authFailed \|\| ctrl\.signal\.aborted/)
})
