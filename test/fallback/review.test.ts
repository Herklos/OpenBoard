import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fallbackCountsFromSources, focusCycleItem, switchNowLine } from "../../src/web/app/fallback/model.ts"

test("a non-provider stop says it does not switch models by itself", () => {
  assert.equal(switchNowLine("idle"), "stopped on idle, which doesn't switch models by itself")
  assert.equal(switchNowLine("no_progress"), "stopped on no_progress, which doesn't switch models by itself")
  assert.equal(switchNowLine(undefined), "stopped on idle, which doesn't switch models by itself")
  assert.equal(switchNowLine("quota"), "stopped on quota")
  assert.equal(switchNowLine("auth"), "stopped on auth")
  assert.equal(switchNowLine("provider_error"), "stopped on provider_error")
  assert.equal(switchNowLine("model_unavailable"), "stopped on model_unavailable")
  const pop = readFileSync(new URL("../../src/web/app/fallback/switch-popover.tsx", import.meta.url), "utf8")
  assert.match(pop, /switchNowLine\(request\.cause\)/)
})

test("settings failure hides fallback counts and a models failure still counts settings chains", () => {
  const settings = {
    values: {
      providers: ["openai/gpt-5", "google/gemini-2.5-pro"],
      "roles.reviewer.providers": ["google/gemini-2.5-pro"],
    },
    models: { builder: { model: "anthropic/claude-sonnet-4-5" }, reviewer: {} },
  }
  assert.equal(fallbackCountsFromSources(null, { roles: { builder: { providers: ["openai/gpt-5", "google/gemini-2.5-pro"] } } }), null)
  assert.deepEqual(fallbackCountsFromSources(settings, null), { builder: 2, reviewer: 1 })
  assert.deepEqual(fallbackCountsFromSources(
    { values: { "roles.builder.model": "anthropic/claude-sonnet-4-5", providers: ["openai/gpt-5"] }, models: {} },
    null,
  ), { builder: 1 })
})

test("the switch focus cycle skips unchecked radios", () => {
  const radio = (checked: boolean, disabled = false) => ({
    hasAttribute: (name: string) => disabled && name === "disabled",
    getAttribute: (name: string) => name === "type" ? "radio" : null,
    checked,
  })
  const button = { hasAttribute: () => false, getAttribute: () => null }
  assert.equal(focusCycleItem(radio(false)), false)
  assert.equal(focusCycleItem(radio(true)), true)
  assert.equal(focusCycleItem(radio(true, true)), false)
  assert.equal(focusCycleItem(button), true)
  const pop = readFileSync(new URL("../../src/web/app/fallback/switch-popover.tsx", import.meta.url), "utf8")
  assert.match(pop, /focusCycleItem\(node\)/)
})
