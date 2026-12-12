import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { parse } from "yaml"
import { OWNER_TOOLS, TOOLS, runTool } from "../src/tools.ts"
import { A, CH, REL, RM, ROOT, codeOf, doneTask, openTask, tmpBoard } from "./helpers.ts"
import { familyOf, loadConfig } from "../src/config.ts"

const tool = (n: string) => [...TOOLS, ...OWNER_TOOLS].find((t) => t.name === n)!
const call = (t: ReturnType<typeof tmpBoard>, name: string, who: any, input: any = {}) => {
  const r = runTool(tool(name), t.board, who, input)
  return { ok: r.ok, body: JSON.parse(r.text) }
}
const owner = { session: "o", model: "", agent: "owner" }

test("the three project-management roles are configured, with an independent challenger on another family", () => {
  const cfg = loadConfig(ROOT + "templates/board")
  // Fresh board config has engineering roles only; project roles live on the Projects domain.
  assert.equal(cfg.roles.roadmapper, undefined)
  const pm = parse(readFileSync(`${ROOT}templates/domains/projects/domain.yaml`, "utf8"))
  assert.deepEqual(pm.roles.roadmapper.writes.sort(), ["epic", "idea", "milestone", "risk", "roadmap_phase"])
  assert.deepEqual(pm.roles.releaser.writes, ["release"])
  assert.equal(pm.roles.challenger.class, "validator")
  assert.equal(pm.roles.challenger.independent_of, "roadmapper")
  assert.deepEqual(pm.roles.challenger.writes, [])
  for (const r of ["roadmapper", "releaser"]) assert.equal(pm.roles[r].skill, "plan")
  assert.equal(pm.roles.challenger.skill, "verify")
  const fam = (a: string) => familyOf(parse(/^---\n([\s\S]*?)\n---/.exec(readFileSync(`${ROOT}templates/domains/projects/agents/${a}.md`, "utf8"))![1]!).model, cfg.families)
  for (const a of ["roadmapper", "releaser", "challenger"]) assert.ok(existsSync(`${ROOT}templates/domains/projects/agents/${a}.md`), a)
  assert.notEqual(fam("challenger"), fam("roadmapper"))
  assert.notEqual(fam("challenger"), fam("releaser"))
})

test("the six project-management workflows ship and load", () => {
  const cfg = tmpBoard().board.config // code + projects domain workflows
  for (const n of ["roadmap-change", "roadmap-planning", "roadmap-review", "release-prepare", "release-run", "release-initial"]) assert.ok(cfg.workflows[n], n)
  assert.equal(cfg.workflows["roadmap-change"]!.applies_to, "roadmap_phase,epic,milestone,risk,idea")
  assert.ok(cfg.roles.roadmapper)
})

test("shipped PM workflows use only PM roles and never file from a flow", () => {
  const pm = `${ROOT}templates/domains/projects`
  const { roles } = parse(readFileSync(`${pm}/domain.yaml`, "utf8"))
  for (const file of readdirSync(`${pm}/workflows`)) {
    const { flow } = parse(readFileSync(`${pm}/workflows/${file}`, "utf8"))
    for (const entry of flow) {
      assert.ok(!("file" in entry), file)
      if ("step" in entry) assert.ok(Object.hasOwn(roles, entry.step.split(".")[0]), `${file}: ${entry.step}`)
    }
  }
  for (const name of ["roadmap-planning", "roadmap-review"]) {
    assert.equal(readFileSync(`${ROOT}templates/domains/growth/workflows/${name}.yaml`, "utf8"), readFileSync(`${pm}/workflows/${name}.yaml`, "utf8"))
  }
})

test("a filed roadmap-planning phase starts with a claimable roadmapper step", () => {
  const t = tmpBoard()
  const phase = t.board.file({ kind: "roadmap_phase", title: "Next phase", workflow: "roadmap-planning" }, "roadmapper")
  const claim = t.board.claim("roadmapper", RM, phase.id)
  assert.ok("record" in claim)
  assert.equal(claim.record.id, phase.id)
  assert.deepEqual(claim.record.flow[claim.record.run.pos], { step: "roadmapper.draft_phase" })
})

test("board_file accepts refs to existing records", () => {
  const t = tmpBoard()
  const epic = t.board.file({ kind: "epic", title: "Epic" }, "roadmapper")
  const row = call(t, "board_file", { ...A, agent: "planner" }, { kind: "spec_row", title: "Spec", refs: [epic.id] })
  assert.equal(row.ok, true)
  assert.deepEqual(t.board.get(row.body.id).refs, [epic.id])
})

test("owned pm kinds pick a default workflow; named secondary and unsupported stay available", () => {
  const t = tmpBoard()
  assert.equal(t.board.file({ kind: "release", title: "r" }, "releaser").workflow, "release-prepare")
  assert.equal(t.board.file({ kind: "roadmap_phase", title: "p" }, "roadmapper").workflow, "roadmap-change")
  assert.equal(t.board.file({ kind: "epic", title: "e" }, "roadmapper").workflow, "roadmap-change")
  assert.equal(t.board.file({ kind: "roadmap_phase", title: "p2", workflow: "roadmap-change" }, "roadmapper").workflow, "roadmap-change")
  assert.equal(t.board.file({ kind: "roadmap_phase", title: "p3", workflow: "roadmap-review" }, "roadmapper").workflow, "roadmap-review")
  assert.equal(codeOf(() => t.board.file({ kind: "epic", title: "e2", workflow: "release-prepare" }, "roadmapper")), "workflow_kind_mismatch")
})

test("release-prepare end to end through the tools: releaser, check, another family verifies, human gate", () => {
  const t = tmpBoard()
  const finished = doneTask(t, "finished work")
  const unfinished = openTask(t, "unfinished work")
  const rel = call(t, "board_file", REL, { kind: "release", title: "v1.0", workflow: "release-prepare", fields: { date: "2026-12-31" } }).body
  assert.equal(rel.id, "R-1")
  for (const id of [finished, unfinished]) assert.equal(call(t, "board_link", A, { id, type: "ships_in", target: rel.id }).ok, true)
  const detail = call(t, "board_get", REL, { id: rel.id }).body
  assert.deepEqual(detail.links.map((l: any) => [l.type, l.direction, l.target]).sort(), [["ships_in", "in", finished], ["ships_in", "in", unfinished]].sort())
  assert.deepEqual([detail.blocked_by, detail.blocks_count, detail.related_count], [[], 0, 0])

  assert.equal(call(t, "board_claim", REL).body.id, rel.id)
  assert.equal(call(t, "board_submit", REL, { id: rel.id, summary: "draft" }).body.step, "releaser.check")
  assert.equal(call(t, "board_claim", REL).body.id, rel.id)
  const refused = call(t, "board_submit", REL, { id: rel.id, summary: "check" })
  assert.equal(refused.ok, false)
  assert.equal(refused.body.error, "release_content_not_done")
  assert.ok(refused.body.next)
  assert.equal(call(t, "board_link", A, { id: unfinished, type: "ships_in", target: rel.id, remove: true }).ok, true)
  assert.equal(call(t, "board_submit", REL, { id: rel.id, summary: "check" }).body.step, "challenger.review")

  const sameFamily = { session: "s-ch2", model: "openai/gpt-6.2-sol", agent: "challenger" }
  assert.equal(call(t, "board_claim", sameFamily).body.you_are_verifying, true)
  assert.equal(call(t, "board_verify", sameFamily, { id: rel.id, verdict: "accept" }).body.error, "same_family")
  call(t, "board_release", sameFamily, { id: rel.id })
  assert.equal(call(t, "board_claim", CH).body.you_are_verifying, true)
  assert.equal(call(t, "board_verify", CH, { id: rel.id, verdict: "accept" }).body.phase, "awaiting_approval")
  assert.equal(call(t, "board_list", owner, { needs_you: true }).body.map((r: any) => r.id).includes(rel.id), true)
  assert.equal(call(t, "board_decide", owner, { id: rel.id, decision: "approve" }).body.status, "approved")
})

test("board_link is open to a role that writes the source kind, and board_get shows blocks and counts", () => {
  const t = tmpBoard()
  const [a, b] = ["a", "b"].map((x) => t.board.file({ kind: "idea", title: x }, "roadmapper").id)
  assert.equal(call(t, "board_link", { session: "x", model: "", agent: "planner" }, { id: a, type: "related_to", target: b }).body.error, "link_not_permitted")
  call(t, "board_link", { session: "x", model: "", agent: "roadmapper" }, { id: a, type: "depends_on", target: b })
  call(t, "board_link", { session: "x", model: "", agent: "roadmapper" }, { id: b, type: "related_to", target: a })
  const ga = call(t, "board_get", owner, { id: a }).body
  assert.deepEqual([ga.blocked_by, ga.blocks_count, ga.related_count], [[b], 0, 1])
  const gb = call(t, "board_get", owner, { id: b }).body
  assert.deepEqual([gb.blocked_by, gb.blocks_count, gb.related_count], [[], 1, 1])
  assert.ok(gb.links.some((l: any) => l.type === "blocks" && l.direction === "in" && l.target === a))
})