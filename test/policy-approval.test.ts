import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "../src/config.ts"
import { Board, stepLabel } from "../src/store.ts"
import { viewsFromBoard } from "../src/views.ts"
import { CH, RM, tmpBoard, tmpProject } from "./helpers.ts"

const POLICY = `
approvals:
  delegate: [spec_row, decision, task, roadmap_phase, release, milestone, risk, idea, feedback, persona, vision, experience, goal, brief]
  keep:
    - { kind: decision, field: impact, equals: architecture }
`

const PLAN = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }
const CRIT = { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }
const SAME = { session: "s-same", model: "anthropic/claude-opus-5-5", agent: "reviewer" }

function openWith(extra = "") {
  const t = tmpBoard(() => new Date("2026-06-01T00:00:00Z"))
  t.board.close()
  const cfg = join(t.dir, "b", "config.yaml")
  if (extra) writeFileSync(cfg, readFileSync(cfg, "utf8") + extra)
  const boardDir = join(t.dir, "b")
  const open = () => Board.open(t.logPath, loadConfig(boardDir), () => new Date("2026-06-01T00:00:00Z"))
  return { ...t, board: open(), reopen: open, cfg, boardDir }
}

function draftAndAccept(board: Board, id: string, role: string, who: typeof PLAN, verifier = CRIT) {
  board.claim(role, who, id)
  board.submit(who.session, id, { summary: "draft" })
  board.claim(verifier.agent, verifier, id)
  return board.verify(verifier.session, id, { verdict: "accept" })
}

function policyEvents(board: Board) {
  return board.events.filter((event) => event.data.by === "policy")
}

test("spec_row is approved by policy after an other-family accept, and the handoff fires", () => {
  const t = openWith(POLICY)
  t.board.config.domains.engineering!.handoffs = [{ kind: "spec_row", on: "approved", to: "task" }]
  const spec = t.board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  const done = draftAndAccept(t.board, spec.id, "planner", PLAN)
  assert.equal(done.status, "approved")
  assert.equal(done.run.phase, "queued")
  assert.equal(stepLabel(done.flow[done.run.pos]), "planner.split_tasks")
  assert.equal(policyEvents(t.board).length, 1)
  assert.equal(policyEvents(t.board)[0]!.data.status, "approved")
  const filed = t.board.records().find((record) => record.kind === "task")
  assert.ok(filed)
  assert.deepEqual(filed!.refs, [spec.id])
  const activity = viewsFromBoard(t.board, { now: new Date("2026-06-01T00:00:00Z"), view: "activity" }) as { activity: { events: { actor: string; verb: string; record: string }[] } }
  const row = activity.activity.events.find((event) => event.actor === "policy")
  assert.ok(row)
  assert.equal(row!.verb, "advanced")
  assert.equal(row!.record, spec.id)
  assert.equal(t.board.list({ needsYou: true }).some((record) => record.id === spec.id), false)
})

test("an epic stays in Needs me when it is not delegated", () => {
  const t = openWith(POLICY)
  const epic = t.board.file({ kind: "epic", title: "Ship the policy", fields: { acceptance: "owner still sees it" } }, "roadmapper")
  t.board.claim("roadmapper", RM, epic.id)
  t.board.submit(RM.session, epic.id, { summary: "draft" })
  t.board.claim("roadmapper", RM, epic.id)
  t.board.submit(RM.session, epic.id, { summary: "check", fields: { acceptance: "owner still sees it" } })
  t.board.claim("challenger", CH, epic.id)
  const waiting = t.board.verify(CH.session, epic.id, { verdict: "accept" })
  assert.equal(waiting.run.phase, "awaiting_approval")
  assert.equal(waiting.run.pending?.gate, true)
  assert.equal(waiting.status, "open")
  assert.deepEqual(t.board.list({ needsYou: true }).map((record) => record.id), [epic.id])
  assert.equal(policyEvents(t.board).length, 0)
})

test("an architecture decision waits and a plain decision closes", () => {
  const t = openWith(POLICY)
  const kept = t.board.file({ kind: "decision", title: "Split the store", fields: { impact: "architecture" } }, "planner")
  const plain = t.board.file({ kind: "decision", title: "Name the retry limit" }, "planner")
  const waiting = draftAndAccept(t.board, kept.id, "planner", PLAN)
  assert.equal(waiting.run.phase, "awaiting_approval")
  assert.equal(waiting.run.pending?.gate, true)
  const closed = draftAndAccept(t.board, plain.id, "planner", { ...PLAN, session: "s-plan-2" }, { ...CRIT, session: "s-crit-2" })
  assert.equal(closed.status, "approved")
  assert.equal(closed.run.phase, "done")
  assert.deepEqual(policyEvents(t.board).map((event) => event.data.id), [plain.id])
  assert.deepEqual(t.board.list({ needsYou: true }).map((record) => record.id), [kept.id])
})

test("a same-family validator accept is still refused and does not close by policy", () => {
  const t = openWith(POLICY)
  const spec = t.board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  t.board.claim("planner", PLAN, spec.id)
  t.board.submit(PLAN.session, spec.id, { summary: "draft" })
  t.board.claim("reviewer", SAME, spec.id)
  assert.throws(() => t.board.verify(SAME.session, spec.id, { verdict: "accept" }), (error: unknown) => (error as { code?: string }).code === "same_family")
  const stuck = t.board.get(spec.id)
  assert.equal(stuck.run.phase, "leased")
  assert.equal(policyEvents(t.board).length, 0)
  assert.equal(t.board.list({ needsYou: true }).length, 0)
})

test("an absent policy leaves the gate with the owner", () => {
  const t = openWith()
  const spec = t.board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  const waiting = draftAndAccept(t.board, spec.id, "planner", PLAN)
  assert.equal(waiting.run.phase, "awaiting_approval")
  assert.equal(waiting.status, "open")
  assert.equal(policyEvents(t.board).length, 0)
  assert.equal(t.board.list({ needsYou: true }).some((record) => record.id === spec.id), true)
})

test("a policy edit leaves an approved record approved and only later gates use the new policy", () => {
  const t = openWith()
  const first = t.board.file({ kind: "spec_row", title: "Already waiting" }, "planner")
  draftAndAccept(t.board, first.id, "planner", PLAN)
  assert.equal(t.board.get(first.id).run.phase, "awaiting_approval")
  t.board.close()
  writeFileSync(t.cfg, readFileSync(t.cfg, "utf8") + POLICY)
  const next = t.reopen()
  assert.equal(next.get(first.id).run.phase, "awaiting_approval")
  assert.equal(next.get(first.id).status, "open")
  const second = next.file({ kind: "spec_row", title: "Closes now" }, "planner")
  const closed = draftAndAccept(next, second.id, "planner", { ...PLAN, session: "s-plan-b" }, { ...CRIT, session: "s-crit-b" })
  assert.equal(closed.status, "approved")
  next.close()
  writeFileSync(t.cfg, readFileSync(t.cfg, "utf8").replace(POLICY, "\napprovals:\n  delegate: []\n"))
  const later = t.reopen()
  assert.equal(later.get(second.id).status, "approved")
  assert.equal(later.get(first.id).run.phase, "awaiting_approval")
  const third = later.file({ kind: "spec_row", title: "Human again" }, "planner")
  const waiting = draftAndAccept(later, third.id, "planner", { ...PLAN, session: "s-plan-c" }, { ...CRIT, session: "s-crit-c" })
  assert.equal(waiting.run.phase, "awaiting_approval")
  assert.equal(waiting.status, "open")
  later.close()
})

test("requestApproval is never closed by policy", () => {
  const t = openWith(POLICY)
  const spec = t.board.file({ kind: "spec_row", title: "Ask first" }, "planner")
  t.board.claim("planner", PLAN, spec.id)
  const asked = t.board.requestApproval(PLAN.session, spec.id, "please look")
  assert.equal(asked.run.phase, "awaiting_approval")
  assert.equal(asked.run.pending?.gate, false)
  assert.equal(policyEvents(t.board).length, 0)
})

test("an unknown kind in delegate or a bad keep rule is a config error", () => {
  const t = openWith()
  t.board.close()
  const write = (text: string) => writeFileSync(t.cfg, readFileSync(join(t.boardDir, "config.yaml"), "utf8").split("\napprovals:")[0] + text)
  write("\napprovals:\n  delegate: [not_a_kind]\n")
  assert.throws(() => loadConfig(t.boardDir), /unknown kind/)
  write("\napprovals:\n  keep:\n    - { kind: decision }\n")
  assert.throws(() => loadConfig(t.boardDir), /keep/)
  write("\napprovals:\n  delegate: epic\n")
  assert.throws(() => loadConfig(t.boardDir), /delegate/)
})

test("doctor names the approval policy", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const cfg = join(p.dir, ".board/config.yaml")
  const absent = p.cli(["doctor"])
  assert.match(absent.out, /approvals: every gate needs the owner/)
  writeFileSync(cfg, readFileSync(cfg, "utf8") + "\napprovals:\n  delegate: [spec_row, decision]\n  keep:\n    - { kind: decision, field: impact, equals: architecture }\n")
  const on = p.cli(["doctor"])
  assert.match(on.out, /approvals: policy \(2 kinds delegated, keep rules 1\)/)
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace("delegate: [spec_row, decision]", "delegate: [nope]"))
  const bad = p.cli(["doctor"])
  assert.match(bad.out, /FAIL\s+config:.*unknown kind/)
})
