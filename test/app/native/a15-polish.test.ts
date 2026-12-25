import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
  createHapticsAdapter,
  noopHaptics,
  type HapticsDriver,
} from "../../../apps/openboard/src/native/haptics-core.ts"
import { triggerHaptic } from "../../../apps/openboard/src/native/haptics.ts"
import {
  MIN_TOUCH_TARGET,
  computeHitSlop,
  ensureTouchTargetSize,
  touchTargetStyle,
} from "../../../apps/openboard/src/native/touch-target.ts"
import {
  computeSheetInsets,
  mergeSafeAreaPadding,
} from "../../../apps/openboard/src/native/safe-area.ts"

const ROOT = join(import.meta.dirname, "../../..")

test("haptics adapter maps every feedback kind and swallows driver errors; web haptics is a no-op", async () => {
  const calls: string[] = []
  const driver: HapticsDriver = {
    selection: async () => { calls.push("selection") },
    impact: async (style) => { calls.push(`impact:${style}`) },
    notification: async (type) => { calls.push(`notification:${type}`) },
  }
  const haptics = createHapticsAdapter(driver)
  await haptics("selection")
  await haptics("impact_light")
  await haptics("impact_medium")
  await haptics("success")
  await haptics("warning")
  await haptics("error")

  assert.deepEqual(calls, [
    "selection",
    "impact:light",
    "impact:medium",
    "notification:success",
    "notification:warning",
    "notification:error",
  ])

  const failing = createHapticsAdapter({
    selection: async () => { throw new Error("unsupported") },
    impact: async () => { throw new Error("unsupported") },
    notification: async () => { throw new Error("unsupported") },
  })
  await assert.doesNotReject(() => failing("selection"))
  await assert.doesNotReject(() => failing("success"))
  await assert.doesNotReject(() => noopHaptics("error"))
  await assert.doesNotReject(() => triggerHaptic("selection"))
})

test("touch target helpers enforce 44 px minimum size and hitSlop on touch without growing desktop", () => {
  assert.equal(MIN_TOUCH_TARGET, 44)
  assert.equal(ensureTouchTargetSize(32, true), 44)
  assert.equal(ensureTouchTargetSize(48, true), 48)
  assert.equal(ensureTouchTargetSize(32, false), 32)

  assert.deepEqual(computeHitSlop(28, 28), { top: 8, bottom: 8, left: 8, right: 8 })
  assert.deepEqual(computeHitSlop(44, 44), { top: 0, bottom: 0, left: 0, right: 0 })
  assert.deepEqual(computeHitSlop(60, 32), { top: 6, bottom: 6, left: 0, right: 0 })

  assert.deepEqual(touchTargetStyle(true), { minHeight: 44, minWidth: 44 })
  assert.deepEqual(touchTargetStyle(false), {})
})

test("safe-area helpers compute sheet and container padding cleanly for notches and home indicators", () => {
  const insets = { top: 59, bottom: 34, left: 16, right: 16 }
  assert.deepEqual(
    computeSheetInsets(insets, { sheetLayout: true, placement: "center", basePadding: 16 }),
    { paddingTop: 12, paddingBottom: 50, paddingLeft: 32, paddingRight: 32 },
  )
  assert.deepEqual(
    computeSheetInsets(insets, { sheetLayout: true, placement: "top", basePadding: 16 }),
    { paddingTop: 71, paddingBottom: 50, paddingLeft: 32, paddingRight: 32 },
  )
  assert.deepEqual(
    mergeSafeAreaPadding(insets, { top: 8, bottom: 12, horizontal: 16 }),
    { paddingTop: 67, paddingBottom: 46, paddingLeft: 32, paddingRight: 32 },
  )
})

test("native-only modules stay isolated from web files", () => {
  const webHaptics = readFileSync(join(ROOT, "apps/openboard/src/native/haptics.ts"), "utf8")
  assert.equal(webHaptics.includes("expo-haptics"), false)

  const nativeHaptics = readFileSync(join(ROOT, "apps/openboard/src/native/haptics.native.ts"), "utf8")
  assert.equal(nativeHaptics.includes("expo-haptics"), true)

  const webDispatch = readFileSync(join(ROOT, "apps/openboard/src/notifications/dispatch.ts"), "utf8")
  assert.equal(webDispatch.includes("expo-haptics"), false)
  assert.equal(webDispatch.includes("expo-notifications"), false)

  const nativeDialog = readFileSync(join(ROOT, "apps/openboard/src/components/ui/dialog.native.tsx"), "utf8")
  assert.equal(nativeDialog.includes("react-dom"), false)
  assert.equal(nativeDialog.includes("useSafeAreaInsets"), true)
})

test("native board switcher, remove, and new-card controls meet 44 px with hit slop", () => {
  const switcher = readFileSync(join(ROOT, "apps/openboard/src/instances/InstanceSwitcher.native.tsx"), "utf8")
  assert.match(switcher, /ensureTouchTargetSize\(34/)
  assert.match(switcher, /hitSlop=\{/)
  const trigger = switcher.slice(switcher.indexOf("testID=\"instance-switcher\""), switcher.indexOf("instance-menu"))
  assert.match(trigger, /minWidth: side/)
  assert.equal(trigger.includes("minWidth: 0"), false)
  assert.equal(switcher.includes("minHeight: 34"), false)
  assert.equal(switcher.includes("minWidth: 34"), false)

  const dialog = readFileSync(join(ROOT, "apps/openboard/src/components/shell/NewCardDialog.tsx"), "utf8")
  assert.match(dialog, /nativeControl/)
  assert.match(dialog, /minHeight: 44/)
  assert.match(dialog, /minWidth: 44/)
  const nativeKind = dialog.slice(dialog.indexOf("KIND_ROWS.map"))
  assert.match(nativeKind, /style=\{nativeControl\}/)
  const nativeTask = dialog.slice(dialog.indexOf("row.taskTypes.map"))
  assert.match(nativeTask, /style=\{nativeControl\}/)
})

test("instance filter chips use the shared 32px visual / 44px touch target helpers", () => {
  assert.equal(ensureTouchTargetSize(32, true), 44)
  assert.deepEqual(computeHitSlop(32, 32), { top: 6, bottom: 6, left: 6, right: 6 })
  assert.equal(ensureTouchTargetSize(32, false), 32)
})

test("native shell insets the route content and agents rail on the left and right", () => {
  const shell = readFileSync(join(ROOT, "apps/openboard/src/components/shell/AppShell.native.tsx"), "utf8")
  assert.match(shell, /flex: 1, flexDirection: "row", paddingLeft: insets\.left, paddingRight: insets\.right/)
  assert.match(shell, /paddingBottom: phone \? 0 : insets\.bottom/)
  const rail = readFileSync(join(ROOT, "apps/openboard/src/team/AgentsRail.native.tsx"), "utf8")
  assert.match(rail, /ensureTouchTargetSize\(28/)
  assert.match(rail, /mergeSafeAreaPadding\(insets\)/)
  assert.equal(rail.includes("minWidth: 28, minHeight: 28"), false)
  const toggle = readFileSync(join(ROOT, "apps/openboard/src/team/AgentsToggle.native.tsx"), "utf8")
  assert.match(toggle, /ensureTouchTargetSize/)
  assert.match(toggle, /hitSlop=/)
  assert.equal(toggle.includes("height: compact ? 34 : 36"), false)
  const agentsLink = rail.slice(rail.indexOf("const linkSide"), rail.indexOf("agents-rail-close"))
  assert.match(agentsLink, /hitSlop=\{linkSlop\}/)
  assert.match(agentsLink, /ensureTouchTargetSize\(28/)
  const pause = rail.slice(rail.indexOf("agents-rail-pause"))
  assert.match(pause, /hitSlop=/)
  assert.equal(pause.includes("minHeight: 32"), false)
})

test("instance switcher accessible name includes the visible status word", () => {
  const switcher = readFileSync(join(ROOT, "apps/openboard/src/instances/InstanceSwitcher.native.tsx"), "utf8")
  assert.match(switcher, /switchLabel = `Board \$\{name\}, \$\{state\.word\}/)
  assert.match(switcher, /aria-label=\{switchLabel\}/)
  assert.match(switcher, /\{name\}<\/Text>/)
})
