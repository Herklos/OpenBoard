import { test } from "node:test"
import assert from "node:assert/strict"
import { OWNER_TOOLS, TOOLS, runTool } from "../src/tools.ts"
import { PASS, tmpBoard } from "./helpers.ts"

const tool = (n: string) => [...TOOLS, ...OWNER_TOOLS].find((t) => t.name === n)!
const call = (t: ReturnType<typeof tmpBoard>, name: string, who: any, input: any = {}) => {
  const r = runTool(tool(name), t.board, who, input)
  return { ok: r.ok, body: JSON.parse(r.text) }
}
const planner = { session: "p", model: "anthropic/claude-opus-5-5", agent: "planner" }
const builder = { session: "b", model: "openai/gpt-6.2-sol", agent: "builder" }
const reviewer = { session: "r", model: "anthropic/claude-opus-5-5", agent: "reviewer" }
const reviewer2 = { session: "r2", model: "openai/gpt-6.2-sol", agent: "reviewer" }

test("end to end through the tools: spec, approval, build, independent verify", () => {
  const t = tmpBoard()
  const s = call(t, "board_file", planner, { kind: "spec_row", title: "Retries are bounded" }).body
  assert.equal(call(t, "board_claim", planner).body.id, s.id)
  call(t, "board_submit", planner, { id: s.id, summary: "draft" })
  assert.equal(call(t, "board_claim", reviewer2).body.id, s.id) // a different family critiques the planner
  call(t, "board_verify", reviewer2, { id: s.id, verdict: "accept" })
  assert.equal(call(t, "board_get", builder, { id: s.id }).body.phase, "awaiting_approval")
  assert.equal(call(t, "board_decide", {}, { id: s.id, decision: "approve" }).body.status, "approved")
  const task = call(t, "board_file", builder, { kind: "task", title: "Bound retries", cites: [s.id] }).body
  assert.equal(call(t, "board_claim", builder).body.id, task.id)
  call(t, "board_submit", builder, { id: task.id, commit: "abc123", evidence: PASS })
  assert.equal(call(t, "board_claim", reviewer).body.you_are_verifying, true)
  assert.equal(call(t, "board_verify", reviewer, { id: task.id, verdict: "accept" }).body.status, "done")
})

test("refusals come back as {error, message, next}, not as exceptions", () => {
  const t = tmpBoard()
  const r = call(t, "board_file", planner, { kind: "task", title: "x" })
  assert.equal(r.ok, false)
  assert.equal(r.body.error, "role_cannot_write")
  assert.ok(r.body.next)
})

import { declaredModel } from "../src/agents.ts"
test("each work agent declares a model, and builder and reviewer are different families", async () => {
  const root = new URL("..", import.meta.url).pathname
  const { familyOf, loadConfig } = await import("../src/config.ts")
  const cfg = loadConfig(root + ".board")
  const fam = (a: string) => familyOf(declaredModel(root, a)!, cfg.families)
  assert.ok(declaredModel(root, "builder") && declaredModel(root, "reviewer") && declaredModel(root, "planner"))
  assert.notEqual(fam("builder"), fam("reviewer"))
  assert.notEqual(fam("planner"), fam("reviewer")) // the reviewer also critiques the planner's drafts
})
