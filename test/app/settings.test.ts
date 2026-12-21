import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  applyWebDensity,
  buildFallbackRoleRows,
  buildRoutingSummary,
  buildRunnerLimitSummary,
  buildStorageSummary,
  DENSITY_STORAGE_KEY,
  parseSettingsFocus,
  readWebPref,
  runnerIsPaused,
  SCHEME_STORAGE_KEY,
  storedDensity,
  writeWebPref,
} from "../../apps/openboard/src/settings/model.ts"

test("settings model projects routing, runner limit, fallback chains, and storage for read view", () => {
  const routing = buildRoutingSummary({
    values: { "routing.questions": "planner_first", "routing.timeout_minutes": 45 },
    write: true,
  })
  assert.equal(routing.mode, "planner_first")
  assert.equal(routing.threshold, 45)
  assert.match(routing.label, /planner/i)

  const fromDefaults = buildRoutingSummary({
    values: {},
    defaults: { "routing.questions": "owner", "routing.timeout_minutes": 15 },
  })
  assert.equal(fromDefaults.mode, "owner")
  assert.equal(fromDefaults.threshold, 15)

  const limit = buildRunnerLimitSummary({
    values: { "runner.max_sessions_per_day": 40, "usage.stop.cost": 12.5 },
    paused: false,
    startsToday: 12,
  })
  assert.equal(limit.dailyLimit, 40)
  assert.equal(limit.cost, 12.5)
  assert.equal(limit.startsToday, 12)
  assert.equal(limit.paused, false)

  const limitDefaults = buildRunnerLimitSummary({
    defaults: { "runner.max_sessions_per_day": 20, "usage.stop.cost": 8 },
  })
  assert.equal(limitDefaults.dailyLimit, 20)
  assert.equal(limitDefaults.cost, 8)

  const chains = buildFallbackRoleRows(
    { values: { providers: ["xai/grok-4.7", "openai/gpt-6.2-sol"], "roles.builder.providers": ["xai/grok-4.7"] }, models: { builder: "xai/grok-4.7", reviewer: "openai/gpt-6.2-sol" } },
    { roles: { builder: { model: "xai/grok-4.7", providers: ["xai/grok-4.7"] }, reviewer: { model: "openai/gpt-6.2-sol", providers: ["xai/grok-4.7", "openai/gpt-6.2-sol"] } } },
  )
  assert.equal(chains.length, 2)
  assert.equal(chains.find((r) => r.role === "builder")?.fallbacks.length, 1)
  assert.equal(chains.find((r) => r.role === "reviewer")?.fallbacks.length, 2)

  const fromObjects = buildFallbackRoleRows(
    { values: {}, models: { builder: { model: "xai/grok-4.7", family: "grok", version: "abc" }, reviewer: { model: "openai/gpt-6.2-sol", family: "gpt", version: "def" } } },
    null,
  )
  assert.equal(fromObjects.find((row) => row.role === "builder")?.model, "xai/grok-4.7")
  assert.equal(fromObjects.find((row) => row.role === "reviewer")?.model, "openai/gpt-6.2-sol")

  const storage = buildStorageSummary({ commit: false, bytes: 2048, files: 3, limit: 10_485_760, lfs: false, version: "abc", write: true })
  assert.equal(storage.modeLabel, "Local")
  assert.equal(storage.count, 3)
  assert.equal(storage.location, ".board/attachments")
  assert.match(storage.usageText, /2.0 KB|2 KB/)
  assert.equal(buildStorageSummary({ commit: true, bytes: 0, files: 0, limit: 1, write: false }).modeLabel, "Git")
})

test("settings pause follows stop.paused and a stop-file runner, and appearance prefs persist on web", () => {
  assert.equal(runnerIsPaused({ stop: { paused: true } }, { state: "on", why: "ok" }), true)
  assert.equal(buildRunnerLimitSummary({ paused: runnerIsPaused({ stop: { paused: true } }, { state: "on" }) }).paused, true)
  assert.equal(runnerIsPaused({}, { state: "off", why: "stopped by stop file" }), true)
  assert.equal(runnerIsPaused({ paused: true }, { state: "paused", why: "paused" }), false)
  assert.equal(runnerIsPaused({}, { state: "off", why: "runner disabled" }), false)

  const memory = new Map<string, string>()
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  Object.assign(globalThis, {
    window: { localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value) } } },
    document: { documentElement: { dataset: {} as Record<string, string> } },
  })
  try {
    writeWebPref(SCHEME_STORAGE_KEY, "dark")
    writeWebPref(DENSITY_STORAGE_KEY, "compact")
    assert.equal(readWebPref(SCHEME_STORAGE_KEY), "dark")
    assert.equal(storedDensity(readWebPref(DENSITY_STORAGE_KEY)), "compact")
    applyWebDensity("compact")
    assert.equal(document.documentElement.dataset.density, "compact")
    assert.equal(SCHEME_STORAGE_KEY, "openboard-scheme")
    assert.equal(DENSITY_STORAGE_KEY, "openboard-density")
  } finally {
    Object.assign(globalThis, { window: previousWindow, document: previousDocument })
  }
})

test("settings model parses focus and role search params safely", () => {
  assert.deepEqual(parseSettingsFocus({ focus: "fallbacks", role: "builder" }), { focus: "fallbacks", role: "builder" })
  assert.deepEqual(parseSettingsFocus({ focus: "daily-limit" }), { focus: "daily-limit", role: null })
  assert.deepEqual(parseSettingsFocus({ focus: "unknown" }), { focus: null, role: null })
  assert.deepEqual(parseSettingsFocus({ focus: "max_sessions_per_day" }), { focus: "daily-limit", role: null })
  assert.deepEqual(parseSettingsFocus({ focus: "usage" }), { focus: "daily-limit", role: null })
  assert.deepEqual(parseSettingsFocus({ focus: "usage.stop.cost" }), { focus: "daily-limit", role: null })
})

test("native SettingsView restores theme, routing, fallbacks, storage, and links", () => {
  const native = readFileSync(new URL("../../apps/openboard/src/settings/SettingsView.native.tsx", import.meta.url), "utf8")
  assert.match(native, /Appearance/)
  assert.match(native, /Question routing/)
  assert.match(native, /Model & provider fallbacks/)
  assert.match(native, /Attachment storage/)
  assert.match(native, /\/product\/signals/)
  assert.match(native, /setPreference/)
  const web = readFileSync(new URL("../../apps/openboard/src/settings/SettingsView.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(web, /if \(!WEB\)/)
})
