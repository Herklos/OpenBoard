import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { ROOT } from "./helpers.ts"
import { runScenario, runAll, type Scenario } from "../conformance/run.ts"

const dir = join(ROOT, "conformance")
const scenarios = () => readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => ({ file: f, ...JSON.parse(readFileSync(join(dir, f), "utf8")) as Scenario }))

test("at least 25 scenarios, each with a name, tags, steps that expect ok or an error code, and unique names", () => {
  const all = scenarios()
  assert.ok(all.length >= 25, `${all.length} scenarios`)
  assert.equal(new Set(all.map((s) => s.name)).size, all.length)
  for (const s of all) {
    assert.ok(s.name && s.description && Array.isArray(s.tags) && s.tags.length > 0, s.file)
    assert.ok(s.steps.length > 0, s.file)
    for (const step of s.steps) {
      if ("advance_minutes" in step) { assert.equal(typeof step.advance_minutes, "number", s.file); continue }
      assert.ok(step.as?.agent && step.as.session && typeof step.as.model === "string", `${s.file}: as`)
      assert.ok(step.tool && step.expect && (("ok" in step.expect && step.expect.ok === true) || typeof (step.expect as { error?: string }).error === "string"), `${s.file}: expect`)
    }
  }
})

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

test("final.count fails when a second record of another kind exists", () => {
  const strategist = { agent: "strategist", session: "s-strat", model: "xai/grok-4.5" }
  const owner = { agent: "owner", session: "s-owner", model: "" }
  const extra: Scenario = {
    name: "extra record", description: "probe", tags: ["probe"], domains: ["product"],
    steps: [
      { as: strategist, tool: "board_file", input: { kind: "brief", title: "Weekly digest" }, expect: { ok: true } },
      { as: owner, tool: "board_file", input: { kind: "idea", title: "Digest layout" }, expect: { ok: true } },
    ],
    final: { count: 1, records: { "B-1": { status: "open" } } },
  }
  const bad = runScenario(extra)
  assert.equal(bad.ok, false)
  assert.match(bad.failure ?? "", /2 records/)
  const one: Scenario = {
    name: "one record", description: "probe", tags: ["probe"], domains: ["product"],
    steps: [{ as: strategist, tool: "board_file", input: { kind: "brief", title: "Weekly digest" }, expect: { ok: true } }],
    final: { count: 1, records: { "B-1": { status: "open" } } },
  }
  assert.equal(runScenario(one).ok, true)
})

test("owner-only tools refuse any other agent with owner_only, as the plugin does", () => {
  const s: Scenario = {
    name: "owner gate", description: "d", tags: ["probe"],
    steps: [{ as: { agent: "builder", session: "s1", model: "openai/gpt-6.2-sol" }, tool: "board_decide", input: { id: "S-1", decision: "approve" }, expect: { error: "owner_only" } }],
  }
  assert.equal(runScenario(s).ok, true)
})

test("npm run conformance runs them from the command line and exits 0", () => {
  assert.match(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.conformance, /conformance\/run\.ts/)
  const r = spawnSync(process.execPath, [join(ROOT, "conformance/run.ts")], { cwd: ROOT, encoding: "utf8" })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /\d+ scenarios, \d+ passed, 0 failed/)
})

test("the README documents the format for another executor", () => {
  assert.ok(existsSync(join(dir, "README.md")))
  const text = readFileSync(join(dir, "README.md"), "utf8")
  for (const w of ["as", "agent", "session", "model", "tool", "input", "expect", "ok", "error", "final", "advance_minutes", "not applicable", "idempot", "HTTP"])
    assert.ok(text.includes(w), `README does not mention ${w}`)
})
