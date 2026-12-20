import assert from "node:assert/strict"
import { test } from "node:test"
import {
  buildFallbackRoleRows,
  buildRoutingSummary,
  buildRunnerLimitSummary,
  buildStorageSummary,
  parseSettingsFocus,
} from "../../apps/openboard/src/settings/model.ts"

test("settings model projects routing, runner limit, fallback chains, and storage for read view", () => {
  const routing = buildRoutingSummary({
    values: { "questions.routing": "planner_first", "questions.overrule_threshold": 0.2 },
    write: true,
  })
  assert.equal(routing.mode, "planner_first")
  assert.match(routing.label, /planner/i)

  const limit = buildRunnerLimitSummary({
    values: { "runner.daily_limit": 40 },
    paused: false,
    startsToday: 12,
  })
  assert.equal(limit.dailyLimit, 40)
  assert.equal(limit.startsToday, 12)
  assert.equal(limit.paused, false)

  const chains = buildFallbackRoleRows(
    { values: { providers: ["xai/grok-4.7", "openai/gpt-6.2-sol"], "roles.builder.providers": ["xai/grok-4.7"] }, models: { builder: "xai/grok-4.7", reviewer: "openai/gpt-6.2-sol" } },
    { roles: { builder: { model: "xai/grok-4.7", providers: ["xai/grok-4.7"] }, reviewer: { model: "openai/gpt-6.2-sol", providers: ["xai/grok-4.7", "openai/gpt-6.2-sol"] } } },
  )
  assert.equal(chains.length, 2)
  assert.equal(chains.find((r) => r.role === "builder")?.fallbacks.length, 1)
  assert.equal(chains.find((r) => r.role === "reviewer")?.fallbacks.length, 2)

  const storage = buildStorageSummary({ mode: "local", dir: ".openboard/attachments", bytes: 2048, count: 3, maxBytes: 10_485_760 })
  assert.equal(storage.modeLabel, "Local")
  assert.equal(storage.count, 3)
  assert.match(storage.usageText, /2.0 KB|2 KB/)
})

test("settings model parses focus and role search params safely", () => {
  assert.deepEqual(parseSettingsFocus({ focus: "fallbacks", role: "builder" }), { focus: "fallbacks", role: "builder" })
  assert.deepEqual(parseSettingsFocus({ focus: "daily-limit" }), { focus: "daily-limit", role: null })
  assert.deepEqual(parseSettingsFocus({ focus: "unknown" }), { focus: null, role: null })
})
