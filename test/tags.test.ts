import { test } from "node:test"
import assert from "node:assert/strict"
import { OWNER_TOOLS, TOOLS, runTool } from "../src/tools.ts"
import { RM, codeOf, tmpBoard } from "./helpers.ts"

const tool = (n: string) => [...TOOLS, ...OWNER_TOOLS].find((t) => t.name === n)!
const call = (t: ReturnType<typeof tmpBoard>, name: string, who: any, input: any = {}) => {
  const r = runTool(tool(name), t.board, who, input)
  return { ok: r.ok, body: JSON.parse(r.text) }
}
const owner = { session: "o", model: "", agent: "owner" }
const idea = (t: ReturnType<typeof tmpBoard>, title = "i") => t.board.file({ kind: "idea", title }, "roadmapper").id

test("board_tag is an owner-only tool: any other agent is refused in code", () => {
  const t = tmpBoard()
  const id = idea(t)
  assert.ok(OWNER_TOOLS.some((x) => x.name === "board_tag"))
  assert.ok(!TOOLS.some((x) => x.name === "board_tag"))
  for (const agent of ["roadmapper", "builder", "", undefined]) {
    const r = call(t, "board_tag", { session: "s", model: "", agent }, { id, add: ["alpha"] })
    assert.equal(r.ok, false)
    assert.equal(r.body.error, "owner_only")
    assert.ok(r.body.next)
  }
  assert.deepEqual(t.board.get(id).tags, [])
  assert.deepEqual(call(t, "board_tag", owner, { id, add: ["alpha"] }).body.tags, ["alpha"])
})

test("tags are trimmed, lowercased, de-duplicated and sorted; remove drops them", () => {
  const t = tmpBoard()
  const id = idea(t)
  assert.deepEqual(call(t, "board_tag", owner, { id, add: [" Beta ", "alpha", "ALPHA", "v1.2_x-y"] }).body.tags, ["alpha", "beta", "v1.2_x-y"])
  assert.deepEqual(call(t, "board_tag", owner, { id, remove: ["BETA"], add: ["gamma"] }).body.tags, ["alpha", "gamma", "v1.2_x-y"])
})

test("a bad label, a long label and too many tags are refused and change nothing", () => {
  const t = tmpBoard()
  const id = idea(t)
  for (const bad of ["has space", "slash/x", "colon:x", "", "é", "x".repeat(33)]) {
    const r = call(t, "board_tag", owner, { id, add: ["fine", bad] })
    assert.equal(r.body.error, "invalid_tag", bad)
  }
  assert.equal(call(t, "board_tag", owner, { id, add: Array.from({ length: 13 }, (_, i) => `t${i}`) }).body.error, "too_many_tags")
  assert.deepEqual(t.board.get(id).tags, [])
  assert.equal(call(t, "board_tag", owner, { id: "I-99", add: ["a"] }).body.error, "not_found")
})

test("a role cannot set tags through fields when filing or submitting", () => {
  const t = tmpBoard()
  assert.equal(codeOf(() => t.board.file({ kind: "idea", title: "x", fields: { tags: ["a"] } }, "roadmapper")), "tags_owner_only")
  const id = idea(t)
  t.board.claim("roadmapper", RM)
  assert.equal(codeOf(() => t.board.submit(RM.session, id, { fields: { tags: ["a"] } })), "tags_owner_only")
})

test("board_list filters by tag, with the filter normalised", () => {
  const t = tmpBoard()
  const [a, b] = [idea(t, "a"), idea(t, "b")]
  call(t, "board_tag", owner, { id: a, add: ["Alpha"] })
  call(t, "board_tag", owner, { id: b, add: ["beta"] })
  assert.deepEqual(call(t, "board_list", owner, { tag: " ALPHA " }).body.map((r: any) => r.id), [a])
  assert.deepEqual(call(t, "board_list", owner, { tag: "none" }).body, [])
  assert.deepEqual(call(t, "board_list", owner, {}).body.length, 2)
  assert.equal(call(t, "board_list", owner, { tag: "bad tag" }).body.error, "invalid_tag")
})

test("tags are events with the result, and replay gives the same tags", () => {
  const t = tmpBoard()
  const id = idea(t)
  call(t, "board_tag", owner, { id, add: ["b", "a"] })
  call(t, "board_tag", owner, { id, remove: ["b"] })
  const before = JSON.stringify(t.board.list())
  t.board.close()
  assert.equal(JSON.stringify(t.reopen().list()), before)
  assert.deepEqual(t.board.get(id).tags, ["a"])
})
