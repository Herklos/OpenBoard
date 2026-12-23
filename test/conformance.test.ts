import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./helpers.ts"
import { runScenario, runAll, type Scenario } from "../conformance/run.ts"

const dir = join(ROOT, "conformance")
const scenarios = () => readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => ({ file: f, ...JSON.parse(readFileSync(join(dir, f), "utf8")) as Scenario }))

test("the scenarios cover the behaviours shared with HBoard", () => {
  const tags = new Set(scenarios().flatMap((s) => s.tags))
  for (const t of ["claim_exclusive", "evidence", "other_family", "reject_loop", "human_gate", "dependencies", "lease_expiry", "links", "pm_guards", "tags_owner_only"])
    assert.ok(tags.has(t), `no scenario tagged ${t}`)
})

test("every scenario passes against the engine", () => {
  const results = runAll(dir)
  assert.equal(results.length, scenarios().length)
  for (const r of results) assert.equal(r.ok, true, `${r.name}: ${r.failure}`)
})

test("a wrong expectation, a wrong final state and an unknown tool are reported as failures", () => {
  const base: Scenario = {
    name: "probe", description: "probe", tags: ["probe"],
    steps: [{ as: { agent: "planner", session: "s1", model: "anthropic/claude-opus-5-5" }, tool: "board_file", input: { kind: "spec_row", title: "x" }, expect: { ok: true } }],
  }
  assert.equal(runScenario(base).ok, true)
  const wrong = { ...base, steps: [{ ...base.steps[0]!, expect: { error: "owner_only" } }] } as Scenario
  assert.equal(runScenario(wrong).ok, false)
  const state = { ...base, final: { records: { "S-1": { status: "done" } } } } as Scenario
  assert.equal(runScenario(state).ok, false)
  const unknown = { ...base, steps: [{ ...base.steps[0]!, tool: "board_nope" }] } as Scenario
  assert.equal(runScenario(unknown).ok, false)
})

test("expect.result fails when the tool JSON disagrees and passes when it matches", () => {
  const call = { as: { agent: "planner", session: "s1", model: "anthropic/claude-opus-5-5" }, tool: "board_file", input: { kind: "spec_row", title: "x" } }
  const agree: Scenario = {
    name: "result agrees", description: "probe", tags: ["probe"],
    steps: [{ ...call, expect: { ok: true, result: { id: "S-1", phase: "queued" } } }],
  }
  assert.equal(runScenario(agree).ok, true)
  const disagree: Scenario = {
    name: "result disagrees", description: "probe", tags: ["probe"],
    steps: [{ ...call, expect: { ok: true, result: { id: "S-1", phase: "leased" } } }],
  }
  const bad = runScenario(disagree)
  assert.equal(bad.ok, false)
  assert.match(bad.failure ?? "", /does not include/)
})

test("owner-only tools refuse any other agent with owner_only, as the plugin does", () => {
  const s: Scenario = {
    name: "owner gate", description: "d", tags: ["probe"],
    steps: [{ as: { agent: "builder", session: "s1", model: "openai/gpt-6.2-sol" }, tool: "board_decide", input: { id: "S-1", decision: "approve" }, expect: { error: "owner_only" } }],
  }
  assert.equal(runScenario(s).ok, true)
})
