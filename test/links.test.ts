import { test } from "node:test"
import assert from "node:assert/strict"
import { A, RM, approveAll, codeOf, openTask, toGate, tmpBoard } from "./helpers.ts"
import { EventLog } from "../src/events.ts"
import { LINK_TYPES } from "../src/store.ts"
import { parseRole } from "../src/config.ts"

const ideas = (t: ReturnType<typeof tmpBoard>, n = 3) => Array.from({ length: n }, (_, i) => t.board.file({ kind: "idea", title: `idea ${i + 1}` }, "roadmapper").id)

test("the vocabulary is the seven link types and the kinds get their own ids", () => {
  assert.deepEqual([...LINK_TYPES].sort(), ["depends_on", "duplicates", "part_of", "related_to", "ships_in", "supersedes", "targets"])
  const t = tmpBoard()
  const ids = ["roadmap_phase", "epic", "milestone", "risk", "idea"].map((kind) => t.board.file({ kind, title: kind, workflow: kind === "roadmap_phase" ? "roadmap-change" : undefined }, "roadmapper").id)
  ids.push(t.board.file({ kind: "release", title: "r", workflow: "release-prepare" }, "releaser").id)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(codeOf(() => t.board.file({ kind: "nonsense", title: "x" })), "unknown_kind")
})

test("a link is normalised, and a bad type, a missing target, a self link and a duplicate are refused", () => {
  const t = tmpBoard()
  const [a, b] = ideas(t)
  const r = t.board.link(a!, { type: " Depends_On ", target: ` ${b} ` }, "roadmapper")
  assert.deepEqual(r.links, [{ type: "depends_on", target: b }])
  assert.equal(codeOf(() => t.board.link(a!, { type: "blocks", target: b! }, "roadmapper")), "invalid_link_type")
  assert.equal(codeOf(() => t.board.link(a!, { type: "related_to", target: "I-99" }, "roadmapper")), "link_target_missing")
  assert.equal(codeOf(() => t.board.link(a!, { type: "related_to", target: a! }, "roadmapper")), "link_self")
  assert.equal(codeOf(() => t.board.link(a!, { type: "depends_on", target: a! }, "roadmapper")), "link_self")
  assert.equal(codeOf(() => t.board.link(a!, { type: "depends_on", target: b! }, "roadmapper")), "duplicate_link")
  assert.equal(t.board.get(a!).links.length, 1)
  assert.equal(codeOf(() => t.board.link(a!, { type: "related_to", target: b! }, "planner")), "link_not_permitted")
})

test("a link is changed by the owner or a role that writes the source record's kind, not the target's", () => {
  const t = tmpBoard()
  const task = openTask(t)
  const epic = t.board.file({ kind: "epic", title: "e" }, "roadmapper").id
  const refusedLink = (f: () => unknown) => { try { f() } catch (e) { return e as { code: string; next: string } } assert.fail("no refusal") }
  const r = refusedLink(() => t.board.link(task, { type: "part_of", target: epic }, "roadmapper"))
  assert.equal(r.code, "link_not_permitted")
  assert.ok(r.next.includes("task") && r.next.includes("builder"))
  t.board.link(task, { type: "part_of", target: epic }, "builder")
  assert.equal(codeOf(() => t.board.unlink(task, { type: "part_of", target: epic }, "roadmapper")), "link_not_permitted")
  assert.equal(t.board.get(task).links.length, 1)
  t.board.link(epic, { type: "related_to", target: task }, "roadmapper")
  t.board.unlink(epic, { type: "related_to", target: task }, "roadmapper")
  t.board.unlink(task, { type: "part_of", target: epic }, "owner")
  t.board.link(task, { type: "part_of", target: epic })
  t.board.unlink(task, { type: "part_of", target: epic })
  assert.deepEqual([t.board.get(task).links, t.board.get(epic).links], [[], []])
})

test("every refusal carries a next hint", () => {
  const t = tmpBoard()
  const [a] = ideas(t, 1)
  try { t.board.link(a!, { type: "related_to", target: "I-99" }, "roadmapper"); assert.fail("no refusal") } catch (e) { assert.ok((e as { next?: string }).next) }
})

test("dependency cycles are refused when written: direct, indirect and the previous links stay", () => {
  const t = tmpBoard()
  const [a, b, c] = ideas(t)
  t.board.link(a!, { type: "depends_on", target: b! }, "roadmapper")
  assert.equal(codeOf(() => t.board.link(b!, { type: "depends_on", target: a! }, "roadmapper")), "dependency_cycle")
  t.board.link(b!, { type: "depends_on", target: c! }, "roadmapper")
  assert.equal(codeOf(() => t.board.link(c!, { type: "depends_on", target: a! }, "roadmapper")), "dependency_cycle")
  assert.deepEqual(t.board.get(c!).links, [])
  t.board.link(c!, { type: "related_to", target: a! }, "roadmapper") // related_to has no cycle check
})

test("related_to is symmetric and stored once; reading either end shows it, depends_on shows as blocks", () => {
  const t = tmpBoard()
  const [a, b, c] = ideas(t)
  t.board.link(a!, { type: "related_to", target: b! }, "roadmapper")
  t.board.link(c!, { type: "depends_on", target: a! }, "roadmapper")
  assert.deepEqual(t.board.get(b!).links, [])
  assert.deepEqual(t.board.linksOf(b!), [{ type: "related_to", target: a, direction: "in", title: "idea 1", status: "open" }])
  assert.deepEqual(t.board.linksOf(a!).map((l) => [l.type, l.target, l.direction]), [["related_to", b, "out"], ["blocks", c, "in"]])
  assert.deepEqual(t.board.blockedBy(c!), [a])
})

test("the reverse of an existing related_to is accepted on a proposal and refused when it is published", () => {
  const t = tmpBoard()
  const [a, b] = ideas(t)
  t.board.link(a!, { type: "related_to", target: b! }, "roadmapper")
  t.board.link(b!, { type: "related_to", target: a! }, "roadmapper") // a proposal: accepted
  approveAll(t, a!) // A publishes its link: fine, B's reverse is only a proposal
  toGate(t, b!)
  assert.equal(codeOf(() => t.board.decide(b!, "approve")), "duplicate_link")
  assert.equal(t.board.get(b!).run.phase, "awaiting_approval")
  t.board.unlink(b!, { type: "related_to", target: a! }, "roadmapper") // drop the duplicate: now publishable
  assert.equal(t.board.decide(b!, "approve").status, "approved")
})

test("on a published record a direct write of the reverse related_to is refused at write time", () => {
  const t = tmpBoard()
  const [a, b] = ideas(t, 2)
  t.board.link(b!, { type: "related_to", target: a! }, "roadmapper")
  approveAll(t, a!)
  assert.equal(t.board.get(a!).status, "approved")
  assert.equal(codeOf(() => t.board.link(a!, { type: "related_to", target: b! }, "roadmapper")), "duplicate_link")
  assert.equal(t.board.get(a!).links.length, 0)
})

test("unlink removes a link, and removing a link that is not there is refused", () => {
  const t = tmpBoard()
  const [a, b] = ideas(t)
  t.board.link(a!, { type: "part_of", target: b! }, "roadmapper")
  assert.equal(t.board.unlink(a!, { type: "part_of", target: b! }, "roadmapper").links.length, 0)
  assert.equal(codeOf(() => t.board.unlink(a!, { type: "part_of", target: b! }, "roadmapper")), "link_not_found")
})

test("links are events that carry the result, and replaying the journal gives the same state", () => {
  const t = tmpBoard()
  const [a, b, c] = ideas(t)
  t.board.link(a!, { type: "depends_on", target: b! }, "roadmapper")
  t.board.link(a!, { type: "related_to", target: c! }, "roadmapper")
  t.board.unlink(a!, { type: "depends_on", target: b! }, "roadmapper")
  const before = JSON.stringify(t.board.list())
  t.board.close()
  const events = EventLog.open(t.logPath)
  const types = events.events.map((e) => e.type)
  assert.deepEqual(types.filter((x) => x.includes("link")), ["linked", "linked", "unlinked"])
  const last = events.events.filter((e) => e.type === "unlinked").at(-1)!
  assert.deepEqual(last.data.links, [{ type: "related_to", target: c }])
  events.close()
  assert.equal(JSON.stringify(t.reopen().list()), before)
})

test("a task is blocked by a depends_on added with board_link, and free again after unlink", () => {
  const t = tmpBoard()
  const [idea] = ideas(t, 1)
  const waiting = openTask(t, "waiting")
  t.board.link(waiting, { type: "depends_on", target: idea! }, "builder")
  assert.deepEqual(t.board.blockedBy(waiting), [idea])
  assert.deepEqual(t.board.claim("builder", { ...A, session: "x" }), { none: true })
  t.board.unlink(waiting, { type: "depends_on", target: idea! }, "builder")
  assert.deepEqual(t.board.blockedBy(waiting), [])
  const c = t.board.claim("builder", { ...A, session: "y" })
  assert.ok("record" in c && c.record.id === waiting)
})

test("links[].new files records with the parent, reports their ids, and refuses a malformed element as a whole", () => {
  const t = tmpBoard()
  const p = t.board.file({ kind: "epic", title: "parent", fields: { acceptance: "ok" }, links: [{ type: "depends_on", new: { title: "Follow-up" } }, { type: "related_to", new: { title: "Idea", kind: "idea", criterion: "it is checked" } }] }, "roadmapper")
  assert.deepEqual(p.links.map((l) => l.type), ["depends_on", "related_to"])
  const [c1, c2] = p.links.map((l) => t.board.get(l.target))
  assert.equal(c1!.kind, "epic")
  assert.equal(c1!.body, "Follow-up")
  assert.equal(c2!.kind, "idea")
  assert.equal(c2!.body, "it is checked")
  const n = t.board.list().length
  const bad = (links: any[]) => { try { t.board.file({ kind: "epic", title: "bad", links }, "roadmapper"); return "no_error" } catch (e) { return `${(e as any).code}:${(e as Error).message}` } }
  assert.match(bad([{ type: "related_to", new: { title: "fine" } }, { type: "part_of", new: { title: "no" } }]), /^invalid_link:.*links\[1\]/)
  assert.match(bad([{ type: "related_to", new: { title: "fine" } }, { type: "related_to", target: "I-99" }]), /^link_target_missing:.*links\[1\]/)
  assert.match(bad([{ type: "related_to", new: { title: "" } }]), /^invalid_link:.*links\[0\]/)
  assert.match(bad([null]), /^invalid_link:.*links\[0\]/)
  assert.match(bad(["nope"]), /^invalid_link:.*links\[0\]/)
  assert.match(bad([{ type: "related_to", new: { title: "x", kind: "planet" } }]), /^unknown_kind|invalid_link/)
  assert.match(bad(Array.from({ length: 11 }, () => ({ type: "related_to", new: { title: "n" } }))), /^too_large/)
  assert.match(bad(Array.from({ length: 31 }, () => ({ type: "related_to", target: p.id }))), /^too_large/)
  assert.equal(t.board.list().length, n) // nothing was written
})

test("max_children caps the new linked records a role files per call, and an owner can raise it", () => {
  const t = tmpBoard()
  const children = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "related_to", new: { title: `child ${i + 1}` } }))
  const file = (n: number) => { try { return t.board.file({ kind: "epic", title: "parent", fields: { acceptance: "ok" }, links: children(n) }, "roadmapper").id } catch (e) { return `${(e as any).code}:${(e as any).next}` } }
  t.board.config.roles.roadmapper!.max_children = 0
  assert.match(file(1), /^too_many_children:File only the record that was asked for\. The owner raises roles\.roadmapper\.max_children/)
  assert.match(file(0), /^E-/)
  t.board.config.roles.roadmapper!.max_children = 2
  assert.match(file(2), /^E-/)
  assert.match(file(3), /^too_many_children/)
  assert.equal(parseRole("roadmapper", { class: "manager", max_children: 11 }).error, "roles.roadmapper.max_children must be an integer from 0 to 10")
  assert.equal(parseRole("roadmapper", { class: "manager", max_children: 0 }).max_children, 0)
})

test("an inherited new property does not count toward nested-record limits", () => {
  const t = tmpBoard()
  const existing = t.board.file({ kind: "idea", title: "existing" }, "roadmapper")
  const inherited = () => Object.assign(Object.create({ new: { title: "ghost" } }), { type: "related_to", target: existing.id })
  t.board.config.roles.roadmapper!.max_children = 0
  t.board.config.roles.roadmapper!.children = { epic: 0 }
  const parent = t.board.file({ kind: "epic", title: "parent", fields: { acceptance: "ok" }, links: Array.from({ length: 11 }, inherited) }, "roadmapper")
  const ghosts = t.board.list().filter((record) => record.title === "ghost")
  assert.equal(ghosts.length, 11)
  assert.equal(parent.links.length, 11)
  assert.ok(ghosts.every((record) => record.kind === "epic"))
})

test("a role cannot file a linked record of a kind it may not write", () => {
  const t = tmpBoard()
  assert.equal(codeOf(() => t.board.file({ kind: "epic", title: "p", links: [{ type: "depends_on", new: { title: "t", kind: "task" } }] }, "roadmapper")), "role_cannot_write")
  assert.equal(t.board.list().length, 0)
})

test("the workflow is pinned: editing the file after filing does not change a record in progress", async () => {
  const { readFileSync, writeFileSync } = await import("node:fs")
  const { join } = await import("node:path")
  const t = tmpBoard()
  const e = t.board.file({ kind: "epic", title: "pinned" }, "roadmapper")
  const f = join(t.dir, "b/workflows/roadmap-change.yaml")
  writeFileSync(f, readFileSync(f, "utf8").replace("requires: [links_resolve, no_dependency_cycle, dates_ordered, epic_has_acceptance]", "requires: []"))
  t.board.close()
  const b2 = t.reopen()
  const c = b2.claim("roadmapper", RM)
  assert.ok("record" in c && c.record.id === e.id)
  b2.submit(RM.session, e.id, { summary: "draft" })
  b2.claim("roadmapper", RM)
  assert.equal(codeOf(() => b2.submit(RM.session, e.id, { summary: "check" })), "epic_acceptance_missing") // the pinned flow still demands it
  const fresh = b2.file({ kind: "epic", title: "new one" }, "roadmapper") // a new record gets the edited workflow
  assert.deepEqual((fresh.flow[1] as { requires?: string[] }).requires, [])
})

test("only a task is held back from a claim by unsettled dependencies; planning records stay claimable", () => {
  const t = tmpBoard()
  const [a, b] = ideas(t, 2)
  t.board.link(a!, { type: "depends_on", target: b! }, "roadmapper")
  const c = t.board.claim("roadmapper", RM)
  assert.ok("record" in c && c.record.id === a)
})
