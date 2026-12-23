import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, B, PASS, ROOT, tmpBoard, tmpProject } from "./helpers.ts"
import { projectionFiles } from "../src/projections.ts"
import { TOOLS, runTool } from "../src/tools.ts"
import { projectionFacts, statusData, statusText } from "../src/status.ts"
import { sandboxUsable } from "../src/sandbox.ts"

const PLAN = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }
const SPLIT = { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }
const CRIT = { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }
const NEXT = "File one task per unit of work with board_file kind=task and cites=[S-n], then submit again."

function toApproved(t: ReturnType<typeof tmpBoard>, title = "Retries are bounded") {
  const s = t.board.file({ kind: "spec_row", title }, "planner")
  t.board.claim("planner", PLAN)
  t.board.submit(PLAN.session, s.id, { summary: "draft" })
  t.board.claim("reviewer", CRIT)
  t.board.verify(CRIT.session, s.id, { verdict: "accept" })
  t.board.decide(s.id, "approve")
  return s.id
}

test("a planner on draft_spec cannot file another spec_row, and split_tasks can still file a task", () => {
  const t = tmpBoard(() => new Date("2026-06-01T00:00:00Z"))
  const s = t.board.file({ kind: "spec_row", title: "Add a two function" }, "planner")
  t.board.claim("planner", PLAN)
  const step = t.board.get(s.id).flow[t.board.get(s.id).run.pos]
  assert.equal(step && "step" in step && step.step, "planner.draft_spec")
  const refused = (fn: () => unknown) => {
    try { fn(); return "no_error" } catch (e) { const err = e as { code?: string; message?: string; next?: string }; return `${err.code}:${err.message} ${err.next}` }
  }
  const side = refused(() => t.board.file({ kind: "spec_row", title: "node:test covers two()" }, "planner"))
  const child = refused(() => t.board.file({ kind: "spec_row", title: "Add a two function", links: [{ type: "related_to", new: { title: "node:test covers two()", kind: "spec_row" } }] }, "planner"))
  assert.match(side, /^too_many_children:.*[Kk]eep tests inside the same spec/)
  assert.match(child, /^too_many_children:.*[Kk]eep tests inside the same spec/)
  assert.equal(t.board.list().filter((r) => r.kind === "spec_row").length, 1)
  t.board.submit(PLAN.session, s.id, { summary: "draft" })
  t.board.claim("reviewer", CRIT)
  t.board.verify(CRIT.session, s.id, { verdict: "accept" })
  t.board.decide(s.id, "approve")
  t.board.claim("planner", SPLIT)
  const task = t.board.file({ kind: "task", title: "Implement two", body: "two() returns 2.", cites: [s.id] }, "planner")
  assert.equal(task.kind, "task")
  assert.equal(t.board.list().filter((r) => r.kind === "spec_row").length, 1)
})

test("after approval the planner files the tasks, the spec stays approved, and a builder can claim", () => {
  const t = tmpBoard(() => new Date("2026-06-01T00:00:00Z"))
  const id = toApproved(t)
  const spec = t.board.get(id)
  assert.equal(spec.status, "approved")
  assert.equal(spec.run.phase, "queued")
  assert.equal(spec.flow[spec.run.pos] && "step" in spec.flow[spec.run.pos]! && spec.flow[spec.run.pos].step, "planner.split_tasks")
  assert.deepEqual(t.board.claim("builder", A), { none: true })
  assert.deepEqual(t.board.claim("reviewer", B), { none: true })
  t.board.claim("planner", SPLIT)
  t.board.file({ kind: "task", title: "filed by the owner", cites: [id] }, "owner")
  assert.throws(() => t.board.submit(SPLIT.session, id, { summary: "not mine" }), (e: { code?: string; next?: string }) => e.code === "tasks_cite_spec" && e.next === NEXT)
  t.board.file({ kind: "task", title: "Bound retries", body: "A test fails when retries exceed 3.", cites: [id], dependsOn: [] }, "planner")
  const claim = t.board.claim("builder", A)
  assert.ok("record" in claim && claim.record.cites.includes(id))
  assert.equal(t.board.get(id).run.phase, "leased")
  t.board.submit(SPLIT.session, id, { summary: "one task" })
  assert.equal(t.board.get(id).status, "approved")
  assert.equal(t.board.get(id).run.phase, "done")
  t.board.submit(A.session, claim.record.id, { evidence: PASS })
  t.board.claim("reviewer", B)
  t.board.verify(B.session, claim.record.id, { verdict: "accept" })
  assert.equal(t.board.get(claim.record.id).status, "done")
  assert.equal(t.board.get(id).status, "approved")
})

test("tasks past the 10 new linked records of one call are filed in more calls that cite the spec, without a split request", () => {
  const t = tmpBoard(() => new Date("2026-06-01T00:00:00Z"))
  const id = toApproved(t)
  t.board.claim("planner", SPLIT)
  const links = Array.from({ length: 11 }, (_, i) => ({ type: "related_to", new: { title: `linked ${i}`, kind: "task" } }))
  assert.throws(() => t.board.file({ kind: "task", title: "batch", cites: [id], links }, "planner"), (e: { code?: string; next?: string }) =>
    e.code === "too_large" && e.next === "Call board_file again with the remaining tasks, each citing the spec; do not redraft the spec.")
  for (let i = 0; i < 23; i++) t.board.file({ kind: "task", title: `task ${i}`, cites: [id] }, "planner")
  t.board.submit(SPLIT.session, id, { summary: "23 tasks" })
  assert.equal(t.board.get(id).run.phase, "done")
  assert.equal(t.board.list().filter((r) => r.kind === "task" && r.cites.includes(id)).length, 23)
})

test("only the session that holds a lease can file children of that record", () => {
  const t = tmpBoard(() => new Date("2026-06-01T00:00:00Z"))
  const id = toApproved(t)
  t.board.claim("planner", SPLIT)
  const file = TOOLS.find((tool) => tool.name === "board_file")!
  const holder = runTool(file, t.board, SPLIT, { kind: "task", title: "from the holder", cites: [id] })
  assert.equal(holder.ok, true)
  const other = runTool(file, t.board, { ...SPLIT, session: "s-other" }, { kind: "task", title: "duplicate", cites: [id] })
  assert.equal(other.ok, false)
  const body = JSON.parse(other.text)
  assert.equal(body.error, "lease_required")
  assert.match(body.message, new RegExp(`${id}`))
  assert.match(body.message, /planner/)
  const linked = runTool(file, t.board, { ...SPLIT, session: "s-other" }, { kind: "task", title: "linked", links: [{ type: "part_of", target: id }] })
  assert.equal(JSON.parse(linked.text).error, "lease_required")
  const refd = runTool(file, t.board, { ...SPLIT, session: "s-other" }, { kind: "task", title: "ref", refs: [id] })
  assert.equal(JSON.parse(refd.text).error, "lease_required")
  t.board.submit(SPLIT.session, id, { summary: "tasks" })
  const free = runTool(file, t.board, { ...SPLIT, session: "s-other" }, { kind: "task", title: "after", cites: [id] })
  assert.equal(free.ok, true)
})

test("a non-task record that is too large keeps the generic next", () => {
  const t = tmpBoard()
  const links = Array.from({ length: 11 }, (_, i) => ({ type: "related_to", new: { title: `linked ${i}`, kind: "epic" } }))
  assert.throws(() => t.board.file({ kind: "epic", title: "epic", links }, "roadmapper"), (e: { next?: string }) => e.next === "File linked records separately.")
})

test("status names an approved spec with no citing task; needs-you does not", () => {
  const t = tmpBoard(() => new Date("2026-06-01T00:00:00Z"))
  const id = toApproved(t)
  const facts = { ...projectionFacts(t.board), now: new Date("2026-06-01T02:00:00Z") }
  const text = statusText(statusData(t.board, facts))
  assert.match(text, /Needs attention:\n- S-1 approved, no task cites it \(for 2h\)/)
  const md = projectionFiles(t.board)["BOARD.md"]!
  assert.match(md, /## Needs attention\n\n- S-1 approved, no task cites it \(approved 2026-06-01 00:00 UTC\)/)
  assert.doesNotMatch(md, /for \d+m/)
  assert.equal(t.board.list({ needsYou: true }).length, 0)
  t.board.file({ kind: "task", title: "cites it", cites: [id] }, "owner")
  assert.doesNotMatch(statusText(statusData(t.board, facts)), /Needs attention/)
})

test("a spec filed on the previous workflow stays finished at the gate", () => {
  const t = tmpBoard()
  t.board.close()
  writeFileSync(join(t.dir, "b/workflows/spec-change.yaml"), readFileSync(join(ROOT, "test/fixtures/spec-change-before-split.yaml")))
  const board = t.reopen()
  const s = board.file({ kind: "spec_row", title: "old" }, "planner")
  board.claim("planner", PLAN)
  board.submit(PLAN.session, s.id, { summary: "draft" })
  board.claim("reviewer", CRIT)
  board.verify(CRIT.session, s.id, { verdict: "accept" })
  board.decide(s.id, "approve")
  assert.equal(board.get(s.id).status, "approved")
  assert.equal(board.get(s.id).run.phase, "done")
  assert.equal(board.get(s.id).flow.length, 3)
  board.close()
  writeFileSync(join(t.dir, "b/workflows/spec-change.yaml"), readFileSync(join(ROOT, "templates/domains/engineering/workflows/spec-change.yaml")))
  const again = t.reopen()
  assert.equal(again.get(s.id).flow.length, 3)
  assert.equal(again.get(s.id).run.phase, "done")
  again.close()
})

test("doctor warns when spec-change has no split_tasks and does not fail the run", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const current = p.cli(["doctor"])
  assert.equal(current.code, 0, current.out)
  assert.doesNotMatch(current.out, /spec-change older/)
  writeFileSync(join(p.dir, ".board/workflows/spec-change.yaml"), readFileSync(join(ROOT, "test/fixtures/spec-change-before-split.yaml")))
  const warned = p.cli(["doctor"])
  assert.equal(warned.code, 0, warned.out)
  assert.match(warned.out, /warn\s+workflow: workflow spec-change older than the template\. Run `openboard domain install engineering --force`/)
})

test("doctor warns when the planner cannot write task records and does not fail the run", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code === 0, true)
  const fresh = p.cli(["doctor"])
  assert.doesNotMatch(fresh.out, /planner cannot write task/)
  const file = join(p.dir, ".board/config.yaml")
  const before = readFileSync(file, "utf8")
  const after = before.replace("writes: [spec_row, decision, task]", "writes: [spec_row, decision]")
  assert.notEqual(after, before)
  writeFileSync(file, after)
  const warned = p.cli(["doctor"])
  assert.match(warned.out, /warn\s+roles: planner cannot write task records, so planner\.split_tasks cannot file tasks\. Add `task` to roles\.planner\.writes in \.board\/config\.yaml/)
  assert.equal(warned.code, fresh.code, warned.out)
  if (sandboxUsable()) assert.equal(warned.code, 0, warned.out)
})
