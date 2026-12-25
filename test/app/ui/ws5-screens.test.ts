import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import * as pairLink from "../../../apps/openboard/src/pair/pair-link.ts"
import { splitFilePath } from "../../../apps/openboard/src/files/model.ts"

const ROOT = join(import.meta.dirname, "..", "..", "..", "apps", "openboard", "src")
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8")

test("Pair initialPairState: bare /pair starts in form-first entry state, invalid params error, valid params confirm", () => {
  const fn = (pairLink as Record<string, unknown>).initialPairState as
    | ((params: Record<string, string | string[] | undefined>, incomingUrl: string | null, native?: boolean) => { at: string; error?: string; link?: unknown })
    | undefined
  assert.equal(typeof fn, "function", "initialPairState must be exported from pair-link.ts")
  assert.deepEqual(fn!({}, null, false), { at: "entry" })
  assert.deepEqual(fn!({ h: "127.0.0.1:4321" }, null, false), { at: "error", error: "not_a_link" })
  assert.deepEqual(fn!({ bad: "1" }, null, false), { at: "error", error: "not_a_link" })
  assert.deepEqual(fn!({}, "exp://127.0.0.1:8081", true), { at: "entry" })
  assert.deepEqual(fn!({}, "openboard://board", true), { at: "entry" })
  assert.deepEqual(fn!({}, "openboard://pair?h=bad", true), { at: "error", error: "not_a_link" })
  const valid = fn!({ h: "127.0.0.1:4321", c: "7KQM-4F2X", fp: "a".repeat(64) }, null, false)
  assert.equal(valid.at, "confirm")
  assert.ok(valid.link)
})

test("Settings uses Page, SettingsSection, SegmentedControl, Switch, Field, Skeleton*, ErrorState without legacy radio-set", () => {
  const settings = read("settings/SettingsView.tsx")
  const routing = read("settings/RoutingCard.tsx")
  const devices = read("settings/devices/DevicesCard.tsx")

  assert.match(settings, /<Page\b[^>]*width="narrow"/)
  assert.match(settings, /<SettingsSection\b/)
  assert.match(settings, /<SegmentedControl\b/)
  assert.match(settings, /<SkeletonCard\b/)
  assert.match(settings, /<ErrorState\b/)

  assert.doesNotMatch(routing, /className="radio-set"/)
  assert.match(routing, /<SettingsSection\b/)
  assert.match(routing, /<Field\b/)

  assert.match(devices, /<Switch\b/)
  assert.match(devices, /<SkeletonList\b/)
  assert.match(devices, /<ErrorState\b/)
  assert.doesNotMatch(devices, /Loading devices…/)
})

test("Home, Product, Activity, Files, Stats, Pair reuse Page, Skeleton*, EmptyState, and ErrorState", () => {
  const home = read("components/shell/HomeDashboard.tsx")
  const product = read("product/ProductView.tsx")
  const signals = read("product/SignalsSection.tsx")
  const decisions = read("product/DecisionsSection.tsx")
  const pitch = read("product/context/PitchEditor.tsx")
  const activity = read("activity/ActivityView.tsx")
  const files = read("files/FilesView.tsx")
  const stats = read("product/StatsView.tsx")
  const pair = read("pair/PairScreen.tsx")

  assert.match(home, /<Page\b/)
  assert.match(home, /<SkeletonCard\b/)
  assert.match(home, /<ErrorState\b/)

  assert.match(product, /<Page\b/)
  assert.match(product, /<SkeletonCard\b/)
  assert.match(product, /<ErrorState\b/)
  assert.doesNotMatch(product, />Loading…</)

  assert.match(signals, /<EmptyState\b/)
  assert.match(decisions, /<EmptyState\b/)
  assert.match(pitch, /<SkeletonCard\b/)
  assert.doesNotMatch(pitch, />Loading…</)

  assert.match(activity, /<Page\b/)
  assert.match(activity, /<SkeletonList\b/)
  assert.match(activity, /<EmptyState\b/)
  assert.match(activity, /<ErrorState\b/)
  assert.doesNotMatch(activity, />Loading…</)

  assert.match(files, /<Page\b/)
  assert.match(files, /<SkeletonList\b/)
  assert.match(files, /<EmptyState\b/)
  assert.match(files, /<ErrorState\b/)
  assert.doesNotMatch(files, /Loading files…/)

  assert.match(stats, /<Page\b/)
  assert.match(stats, /<SkeletonCard\b/)
  assert.match(stats, /<ErrorState\b/)
  assert.doesNotMatch(stats, />Loading…</)

  assert.match(pair, /<Page\b[^>]*width="narrow"/)
  assert.match(pair, /<Field\b/)
  assert.match(pair, /<Input\b/)
})

test("Files EmptyState is skipped when error is set and there are no rows", () => {
  const files = read("files/FilesView.tsx")
  assert.match(files, /rows\.length === 0 \?\s*\(\s*error \? null/)
  assert.match(files, /\{error && !offline \? <ErrorState/)
})

test("Product signal/decision EmptyState is suppressed while data.error is set", () => {
  const product = read("product/ProductView.tsx")
  const signals = read("product/SignalsSection.tsx")
  const decisions = read("product/DecisionsSection.tsx")
  assert.match(product, /error=\{data\.error\}/)
  assert.match(signals, /error \? null :\s*\(\s*<EmptyState\b/)
  assert.match(decisions, /error \? null :\s*\(\s*<EmptyState\b/)
})

test("Files paths keep the file name visible: the directory part truncates, the name stays", () => {
  assert.deepEqual(splitFilePath("apps/openboard/src/files/FilesView.tsx"), ["apps/openboard/src/files/", "FilesView.tsx"])
  assert.deepEqual(splitFilePath("README.md"), ["", "README.md"])
  const files = read("files/FilesView.tsx")
  assert.match(files, /className="files-path" title=\{row\.path\}/)
  assert.doesNotMatch(files, /className="files-path">\{row\.path\}/)
})
