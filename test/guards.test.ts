import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, B, PASS, REL, RM, approveAll, approvedSpecAndTask, codeOf, doneTask, openTask, tmpBoard, ROOT } from "./helpers.ts"
import { EVALUATORS, GUARD_NAMES } from "../src/guards.ts"
import { KINDS } from "../src/store.ts"
import { EventLog } from "../src/events.ts"
import { loadConfig } from "../src/config.ts"

type TB = ReturnType<typeof tmpBoard>

/** Appends events the engine would never write, then reopens: replay applies recorded results without re-checking them. */
function forge(t: TB, events: [string, Record<string, unknown>][]) {
  t.board.close()
  const log = EventLog.open(t.logPath)
  for (const [type, data] of events) log.append(type, data, new Date().toISOString())
  log.close()
  return t.reopen()
}
/** Refusal as {code, next}. */
function refusal(f: () => unknown) {
  try { f() } catch (e) { return { code: (e as any).code as string, next: (e as any).next as string | undefined, message: (e as Error).message } }
  return { code: "no_error", next: undefined, message: "" }
}
/** Claims the draft step and submits it, then claims the check step: the next submit is the guarded one. */
function atCheck(t: TB, id: string, who: typeof RM | typeof REL = RM) {
  t.board.claim(who.agent, who, id)
  t.board.submit(who.session, id, { summary: "draft" })
  const c = t.board.claim(who.agent, who, id)
  assert.ok("record" in c && c.record.id === id)
}
const submitCheck = (t: TB, id: string, who: typeof RM | typeof REL = RM, fields?: Record<string, unknown>) => refusal(() => t.board.submit(who.session, id, { summary: "check", fields }))

test("every guard name has an evaluator, and every guard a shipped workflow requires is known", () => {
  assert.deepEqual(Object.keys(EVALUATORS).sort(), [...GUARD_NAMES].sort())
  for (const n of GUARD_NAMES) assert.equal(typeof EVALUATORS[n].evaluate, "function", n)
  for (const n of ["links_resolve", "no_dependency_cycle", "dates_ordered", "epic_has_acceptance", "release_content_done", "schema_valid", "tests_pass", "spec_rows_approved", "tasks_cite_spec"])
    assert.ok((GUARD_NAMES as readonly string[]).includes(n), n)
  const cfg = loadConfig(join(ROOT, "templates/board"))
  for (const w of Object.values(cfg.workflows)) {
    if (!w.applies_to.split(",").every((k) => (KINDS as readonly string[]).includes(k))) continue // product documents are another lot
    for (const e of w.flow) for (const g of ("step" in e ? (e.requires ?? []) : [])) assert.ok((GUARD_NAMES as readonly string[]).includes(g), `${w.name}: ${g}`)
  }
})

test("links_resolve: green with existing targets, red when a recorded link points at nothing", () => {
  const t = tmpBoard()
  const e = t.board.file({ kind: "epic", title: "e", fields: { acceptance: "ok" } }, "roadmapper").id
  const i = t.board.file({ kind: "idea", title: "i" }, "roadmapper").id
  t.board.link(e, { type: "related_to", target: i }, "roadmapper")
  atCheck(t, e)
  assert.equal(submitCheck(t, e).code, "no_error")
  const t2 = tmpBoard()
  const e2 = t2.board.file({ kind: "epic", title: "e", fields: { acceptance: "ok" } }, "roadmapper").id
  const b2 = forge(t2, [["linked", { id: e2, link: { type: "related_to", target: "I-99" }, links: [{ type: "related_to", target: "I-99" }] }]])
  const t3 = { ...t2, board: b2 }
  atCheck(t3, e2)
  const r = submitCheck(t3, e2)
  assert.equal(r.code, "link_target_missing")
  assert.ok(r.next && /I-99/.test(r.message))
})

test("no_dependency_cycle: green on a chain, red on a direct, an indirect and a self cycle found in the journal", () => {
  const green = tmpBoard()
  const [a, b] = ["a", "b"].map((x) => green.board.file({ kind: "epic", title: x, fields: { acceptance: "ok" } }, "roadmapper").id)
  green.board.link(a!, { type: "depends_on", target: b! }, "roadmapper")
  atCheck(green, a!)
  assert.equal(submitCheck(green, a!).code, "no_error")
  const edges: [string, string][][] = [
    [["E-1", "E-2"], ["E-2", "E-1"]], // direct
    [["E-1", "E-2"], ["E-2", "E-3"], ["E-3", "E-1"]], // indirect
    [["E-1", "E-1"]], // self
  ]
  for (const cycle of edges) {
    const t = tmpBoard()
    for (const x of ["a", "b", "c"]) t.board.file({ kind: "epic", title: x, fields: { acceptance: "ok" } }, "roadmapper")
    const b2 = forge(t, cycle.map(([from, to]) => ["linked", { id: from!, link: { type: "depends_on", target: to! }, links: [{ type: "depends_on", target: to! }] }] as [string, Record<string, unknown>]))
    const t2 = { ...t, board: b2 }
    atCheck(t2, "E-1")
    const r = submitCheck(t2, "E-1")
    assert.equal(r.code, "dependency_cycle", JSON.stringify(cycle))
    assert.ok(r.next)
  }
})

test("no_dependency_cycle walks a long chain without recursion", () => {
  const t = tmpBoard()
  const n = 3000
  for (let i = 0; i < n; i++) t.board.file({ kind: "idea", title: `i${i}` }, "roadmapper")
  const events: [string, Record<string, unknown>][] = []
  for (let i = 1; i < n; i++) events.push(["linked", { id: `I-${i}`, link: { type: "depends_on", target: `I-${i + 1}` }, links: [{ type: "depends_on", target: `I-${i + 1}` }] }])
  const b2 = forge(t, events)
  assert.equal(codeOf(() => b2.link(`I-${n}`, { type: "depends_on", target: "I-1" }, "roadmapper")), "dependency_cycle")
})

test("dates_ordered: a dependent may not be dated before what it depends on", () => {
  const t = tmpBoard()
  const shipped = doneTask(t, "shipped")
  const m = t.board.file({ kind: "milestone", title: "m", fields: { date: "2026-07-01" } }, "roadmapper").id
  const r = t.board.file({ kind: "release", title: "r", workflow: "release-prepare", fields: { date: "2026-06-01" } }, "releaser").id
  t.board.link(shipped, { type: "ships_in", target: r }, "builder")
  t.board.link(r, { type: "depends_on", target: m }, "releaser")
  atCheck(t, r, REL)
  const red = submitCheck(t, r, REL)
  assert.equal(red.code, "dates_out_of_order")
  assert.ok(red.next && red.message.includes(m))
  assert.equal(submitCheck(t, r, REL, { date: "2026-07-01" }).code, "no_error") // equal dates are fine, and fields given at submit are checked
})

test("dates_ordered ignores a record with no date", () => {
  const t = tmpBoard()
  const shipped = doneTask(t, "shipped")
  const m = t.board.file({ kind: "milestone", title: "m", fields: { date: "2026-07-01" } }, "roadmapper").id
  const r = t.board.file({ kind: "release", title: "r", workflow: "release-prepare", fields: { date: "2026-06-01" } }, "releaser").id
  const i = t.board.file({ kind: "idea", title: "i" }, "roadmapper").id
  t.board.link(i, { type: "depends_on", target: m }, "roadmapper")
  t.board.link(shipped, { type: "ships_in", target: r }, "builder")
  t.board.link(r, { type: "related_to", target: m }, "releaser")
  atCheck(t, r, REL)
  assert.equal(submitCheck(t, r, REL).code, "no_error")
})

test("epic_has_acceptance: red without acceptance (or with a blank one), green once it is given", () => {
  const t = tmpBoard()
  const e = t.board.file({ kind: "epic", title: "e" }, "roadmapper").id
  atCheck(t, e)
  const red = submitCheck(t, e)
  assert.equal(red.code, "epic_acceptance_missing")
  assert.ok(red.next)
  assert.equal(submitCheck(t, e, RM, { acceptance: "   " }).code, "epic_acceptance_missing")
  assert.equal(submitCheck(t, e, RM, { acceptance: "All tests pass" }).code, "no_error")
  assert.equal(t.board.get(e).fields.acceptance, "All tests pass")
})

test("release_content_done: tasks that ship in it and epics that target it must be accepted", () => {
  const t = tmpBoard()
  const epic = t.board.file({ kind: "epic", title: "epic", fields: { acceptance: "ok" } }, "roadmapper").id
  const rel = t.board.file({ kind: "release", title: "rel", workflow: "release-prepare", fields: { date: "2026-12-31" } }, "releaser").id
  const done = doneTask(t, "finished") // done tasks first: a builder claims the earliest queued task
  const part2 = doneTask(t, "epic work done")
  const open = openTask(t, "unfinished")
  t.board.link(done, { type: "ships_in", target: rel }, "builder")
  t.board.link(open, { type: "ships_in", target: rel }, "builder")
  atCheck(t, rel, REL)
  const r1 = submitCheck(t, rel, REL)
  assert.equal(r1.code, "release_content_not_done")
  assert.ok(r1.message.includes(open) && !r1.message.includes(done) && r1.next)
  t.board.unlink(open, { type: "ships_in", target: rel }, "builder")
  t.board.link(epic, { type: "targets", target: rel }, "roadmapper")
  assert.equal(submitCheck(t, rel, REL).code, "release_content_not_done") // the epic is not approved
  approveAll(t, epic)
  assert.equal(t.board.get(epic).status, "approved")
  const r3 = submitCheck(t, rel, REL)
  assert.equal(r3.code, "release_content_not_done") // approved but no task is part_of it
  assert.ok(r3.message.includes(epic))
  const part = openTask(t, "epic work")
  t.board.link(part, { type: "part_of", target: epic }, "builder")
  assert.equal(submitCheck(t, rel, REL).code, "release_content_not_done") // its task is not accepted
  t.board.unlink(part, { type: "part_of", target: epic }, "builder")
  t.board.link(part2, { type: "part_of", target: epic }, "builder")
  assert.equal(submitCheck(t, rel, REL).code, "no_error")
})

test("release_content_done: a release with no content is refused; a done task makes it pass, an unfinished one keeps the old refusal", () => {
  const t = tmpBoard()
  const done = doneTask(t, "finished")
  const open = openTask(t, "unfinished")
  const rel = t.board.file({ kind: "release", title: "rel", workflow: "release-prepare", fields: { date: "2026-12-31" } }, "releaser").id
  atCheck(t, rel, REL)
  const empty = submitCheck(t, rel, REL)
  assert.equal(empty.code, "release_content_empty")
  assert.equal(empty.next, "Link the tasks or epics this release ships, then submit again.")
  const epic = t.board.file({ kind: "epic", title: "epic" }, "roadmapper").id
  t.board.link(epic, { type: "targets", target: rel }, "roadmapper")
  assert.equal(submitCheck(t, rel, REL).code, "release_content_not_done") // an epic alone is content
  t.board.unlink(epic, { type: "targets", target: rel }, "roadmapper")
  t.board.link(open, { type: "ships_in", target: rel }, "builder")
  assert.equal(submitCheck(t, rel, REL).code, "release_content_not_done")
  t.board.unlink(open, { type: "ships_in", target: rel }, "builder")
  t.board.link(done, { type: "ships_in", target: rel }, "builder")
  assert.equal(submitCheck(t, rel, REL).code, "no_error")
})

test("schema_valid: required fields and types per kind, checked at the step that requires it", () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "b/workflows/pm-schema.yaml"), "name: pm-schema\napplies_to: release\nflow:\n  - step: releaser.draft\n  - step: releaser.check\n    requires: [schema_valid]\n")
  t.board.close()
  const b = t.reopen()
  const t2 = { ...t, board: b }
  const r = b.file({ kind: "release", title: "r", workflow: "pm-schema" }, "releaser").id
  atCheck(t2, r, REL)
  const red = submitCheck(t2, r, REL)
  assert.equal(red.code, "schema_invalid")
  assert.ok(red.next && /date/.test(red.message))
  assert.equal(submitCheck(t2, r, REL, { date: "2026-12-31" }).code, "no_error")
})

test("fields are type-checked when a record is filed or submitted", () => {
  const t = tmpBoard()
  const bad = (fields: Record<string, unknown>, kind = "release", wf = "release-prepare") => codeOf(() => t.board.file({ kind, title: "x", workflow: wf, fields }, kind === "release" ? "releaser" : "roadmapper"))
  assert.equal(bad({ date: "2026-13-45" }), "schema_invalid")
  assert.equal(bad({ date: "2026-02-30" }), "schema_invalid")
  assert.equal(bad({ date: "31/12/2026" }), "schema_invalid")
  assert.equal(bad({ date: 20261231 }), "schema_invalid")
  assert.equal(bad({ acceptance: 5 }, "epic", "roadmap-change"), "schema_invalid")
  assert.equal(bad({ date: "2026-12-31" }), "no_error")
  assert.equal(codeOf(() => t.board.file({ kind: "idea", title: "x", fields: "nope" as any }, "roadmapper")), "schema_invalid")
})

test("a guard declared in requires runs at the submit of that step only", () => {
  const t = tmpBoard()
  const e = t.board.file({ kind: "epic", title: "e" }, "roadmapper").id // no acceptance
  t.board.claim("roadmapper", RM)
  assert.equal(t.board.submit(RM.session, e, { summary: "draft" }).run.pos, 1) // the draft step does not require it
})

test("release_content_done resolves tasks through spec rows", () => {
  for (const rowUsesRef of [true, false]) {
    for (const taskRelation of ["cites", "part_of", "refs"]) {
      const t = tmpBoard()
      const epic = t.board.file({ kind: "epic", title: "epic", fields: { acceptance: "ok" } }, "roadmapper").id
      const rel = t.board.file({ kind: "release", title: "release", fields: { date: "2026-12-31" } }, "releaser").id
      t.board.link(epic, { type: "targets", target: rel }, "roadmapper")
      approveAll(t, epic)
      const { s, task } = approvedSpecAndTask(t, rowUsesRef ? [epic] : undefined)
      if (!rowUsesRef) t.board.link(s.id, { type: "part_of", target: epic }, "planner")
      const unrelated = taskRelation === "cites" ? undefined : approvedSpecAndTask(t).s.id
      const part = unrelated === undefined ? task : t.board.file({
        kind: "task", title: "Epic work", cites: [unrelated],
        ...(taskRelation === "refs" ? { refs: [s.id] } : { links: [{ type: "part_of", target: s.id }] }),
      }, "planner")
      atCheck(t, rel, REL)
      const blocked = submitCheck(t, rel, REL)
      assert.equal(blocked.code, "release_content_not_done")
      assert.ok(blocked.message.includes(part.id), blocked.message)
      for (const id of new Set([task.id, part.id])) {
        t.board.claim("builder", A, id)
        t.board.submit(A.session, id, { evidence: PASS })
        t.board.claim("reviewer", B, id)
        t.board.verify(B.session, id, { verdict: "accept" })
      }
      assert.equal(submitCheck(t, rel, REL).code, "no_error")
      t.board.close()
    }
  }
})
