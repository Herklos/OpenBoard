import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, B, PASS, ROOT, approvedSpecAndTask, tmpBoard, tmpProject } from "./helpers.ts"
import { Board, snapshotSum } from "../src/store.ts"
import { BoardError } from "../src/store.ts"
import { canonical } from "../src/events.ts"
import { loadConfig } from "../src/config.ts"
import { TOOLS, runTool } from "../src/tools.ts"
import { parkCommands, parkLine, projectionFacts, statusData, statusText } from "../src/status.ts"
import { sanitizeProviderText } from "../src/cause.ts"
import { Projections, projectionFiles, writeProjections } from "../src/projections.ts"

const code = (fn: () => unknown) => {
  try { fn() } catch (e) { return (e as BoardError).code }
}

function heldTask() {
  const t = tmpBoard(() => new Date("2026-01-01T00:00:00Z"))
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.requestApproval(A.session, task.id, "the check is not green")
  t.board.decide(task.id, "reject", "not yet")
  return { t, task }
}

test("requeue sends a held record back at the same step, and the next claim reads the owner note", () => {
  const { t, task } = heldTask()
  const before = t.board.get(task.id)
  const links = before.links.map((l) => ({ ...l }))
  const back = t.board.requeue(task.id, "try the other index")
  assert.equal(back.run.phase, "queued")
  assert.equal(back.run.pos, before.run.pos)
  assert.equal(back.body, before.body)
  assert.deepEqual(back.links, links)
  const claim = t.board.claim("builder", { ...A, session: "next" })
  assert.equal("resumed_from" in claim && claim.resumed_from.summary, "the owner sent this back: try the other index")
  const shown = t.board.history(task.id).entries.map((e) => `${e.event}${e.by?.role ? ` by ${e.by.role}` : ""}`).join("\n")
  assert.match(shown, /requeued by owner/)
  assert.equal(code(() => t.board.requeue(task.id, "x")), "not_requeueable")
  t.board.release("next", task.id)
  t.board.claim("builder", { ...A, session: "fin" })
  t.board.submit("fin", task.id, { evidence: PASS })
  t.board.claim("reviewer", B)
  assert.equal(t.board.verify(B.session, task.id, { verdict: "accept" }).run.phase, "done")
  assert.equal(code(() => t.board.requeue(task.id)), "not_requeueable")
  t.board.close()
})

test("a gate and a lease are refused; an exhausted loop returns to zero; a suspension stays", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const gate = t.board.file({ kind: "spec_row", title: "Gate" }, "planner")
  t.board.claim("planner", { session: "p", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("p", gate.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "c", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("c", gate.id, { verdict: "accept" })
  assert.equal(t.board.get(gate.id).run.pending?.gate, true)
  assert.equal(code(() => t.board.requeue(gate.id, "no")), "not_requeueable")
  t.board.claim("builder", A)
  assert.equal(code(() => t.board.requeue(task.id)), "not_requeueable")
  t.board.release(A.session, task.id)
  for (let i = 1; i <= 3; i++) {
    t.board.claim("builder", { ...A, session: `b${i}` })
    t.board.submit(`b${i}`, task.id, { evidence: PASS })
    t.board.claim("reviewer", { ...B, session: `r${i}` })
    t.board.verify(`r${i}`, task.id, { verdict: "reject", reason: "no" })
  }
  assert.match(t.board.get(task.id).run.reason!, /loop_exhausted/)
  assert.equal(code(() => t.board.requeue(task.id, "n".repeat(501))), "too_large")
  const pos = t.board.get(task.id).run.pos
  t.board.note("runner_suspended", { role: "builder", failures: 3, until: "2026-01-02T00:00:00.000Z", level: 0 })
  let triggered = 0
  t.board.onCommit = (e) => { if (!e.type.startsWith("runner_")) triggered++ }
  const back = t.board.requeue(task.id, "once more")
  assert.equal(back.run.loops, 0)
  assert.equal(back.run.pos, pos)
  assert.equal(t.board.runner.suspended.builder?.failures, 3)
  assert.equal(t.board.eligible("reviewer").some((r) => r.id === task.id), true)
  assert.equal(triggered, 1)
  t.board.close()
})

test("parked records name since when, why, who, and the command", () => {
  const { t, task } = heldTask()
  const line = parkLine(t.board, t.board.get(task.id))!
  assert.match(line, /since 2026-01-01 00:00 UTC/)
  assert.match(line, /rejected/)
  assert.match(line, /parked by owner/)
  assert.match(line, new RegExp(`/requeue ${task.id}`))
  const facts = projectionFacts(t.board)
  facts.now = new Date("2026-01-01T00:00:00Z")
  assert.match(statusText(statusData(t.board, facts)), new RegExp(`Parked:\\n- ${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  new Projections(t.dir, t.board).attach()
  const md = projectionFiles(t.board)["BOARD.md"]!
  const needs = md.slice(md.indexOf("## Needs you"), md.indexOf("## Leases"))
  assert.match(needs, /rejected/)
  assert.match(needs, /parked by owner/)
  assert.match(needs, /\/requeue /)
  const listed = JSON.parse(runTool(TOOLS.find((x) => x.name === "board_list")!, t.board, { session: "o", model: "", agent: "owner" }, { needs_you: true }).text)
  assert.equal(listed.find((r: { id: string }) => r.id === task.id).parked, line)
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2026-01-01T00:00:00Z"))
  const filed = approvedSpecAndTask({ ...t, board, dir: join(p.dir, ".board"), logPath: p.log, reopen: t.reopen })
  board.claim("builder", A)
  board.requestApproval(A.session, filed.task.id, "red")
  board.decide(filed.task.id, "reject", "no")
  board.close()
  const cli = p.cli(["list", "--needs-you"])
  assert.match(cli.out, /rejected/)
  assert.match(cli.out, /parked by owner/)
  assert.match(cli.out, new RegExp(`/requeue ${filed.task.id}`))
  t.board.requeue(task.id, "again")
  t.board.claim("builder", A)
  t.board.requestApproval(A.session, task.id, "still red")
  const green = parkLine(t.board, t.board.get(task.id))!
  assert.match(green, /still red/)
  assert.doesNotMatch(green, /no green check/)
  assert.match(green, /parked by builder/)
  assert.match(green, new RegExp(`/requeue ${task.id}`))
  assert.deepEqual(parkCommands(t.board.get(task.id)), [`/requeue ${task.id} "…"`, `openboard requeue ${task.id}`])
  assert.match(readFileSync(join(ROOT, "templates/opencode/commands/requeue.md"), "utf8"), /board_requeue/)
  assert.match(readFileSync(join(ROOT, "templates/opencode/commands/approve.md"), "utf8"), /\/requeue/)
  assert.match(TOOLS.find((x) => x.name === "board_request_approval")!.description, /\/requeue/)
  const inst = JSON.parse(readFileSync(join(p.dir, ".board/install.json"), "utf8"))
  assert.equal(typeof inst.files[".opencode/commands/requeue.md"], "string")
  t.board.close()
})

test("a gate shows human.approve and /approve on status, BOARD.md, board_list and openboard list", () => {
  const t = tmpBoard(() => new Date("2026-01-01T00:00:00Z"))
  const gate = t.board.file({ kind: "spec_row", title: "Gate" }, "planner")
  t.board.claim("planner", { session: "p", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("p", gate.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "c", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("c", gate.id, { verdict: "accept" })
  assert.equal(t.board.get(gate.id).run.pending?.gate, true)
  const line = parkLine(t.board, t.board.get(gate.id))!
  assert.match(line, /human\.approve/)
  assert.match(line, new RegExp(`/approve ${gate.id} approve`))
  const facts = projectionFacts(t.board)
  facts.now = new Date("2026-01-01T00:00:00Z")
  const status = statusText(statusData(t.board, facts))
  assert.match(status, /human\.approve/)
  assert.match(status, new RegExp(`/approve ${gate.id} approve`))
  const md = projectionFiles(t.board)["BOARD.md"]!
  const needs = md.slice(md.indexOf("## Needs you"), md.indexOf("## Leases"))
  assert.match(needs, /human\.approve/)
  assert.match(needs, new RegExp(`/approve ${gate.id} approve`))
  const listed = JSON.parse(runTool(TOOLS.find((x) => x.name === "board_list")!, t.board, { session: "o", model: "", agent: "owner" }, { needs_you: true }).text)
  const parked = listed.find((r: { id: string }) => r.id === gate.id).parked as string
  assert.match(parked, /human\.approve/)
  assert.match(parked, new RegExp(`/approve ${gate.id} approve`))
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2026-01-01T00:00:00Z"))
  const filed = board.file({ kind: "spec_row", title: "Gate" }, "planner")
  board.claim("planner", { session: "p", model: "anthropic/claude-opus-5-5", agent: "planner" })
  board.submit("p", filed.id, { summary: "draft" })
  board.claim("reviewer", { session: "c", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  board.verify("c", filed.id, { verdict: "accept" })
  board.close()
  const cli = p.cli(["list", "--needs-you"])
  assert.match(cli.out, /human\.approve/)
  assert.match(cli.out, new RegExp(`/approve ${filed.id} approve`))
  t.board.close()
})

test("a gate names the role that reached it, never the owner", () => {
  const t = tmpBoard(() => new Date("2026-01-01T00:00:00Z"))
  const gate = t.board.file({ kind: "spec_row", title: "Gate" }, "planner")
  t.board.claim("planner", { session: "p", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("p", gate.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "c", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("c", gate.id, { verdict: "accept" })
  const line = parkLine(t.board, t.board.get(gate.id))!
  assert.match(line, /parked by reviewer/)
  assert.doesNotMatch(line, /parked by owner/)
  const unknown = parkLine({
    history: () => ({ updated: "2026-01-01T00:00:00.000Z", entries: [{ event: "accepted", ts: "2026-01-01T00:00:00.000Z" }] }),
  } as unknown as Board, { id: "S-9", run: { phase: "awaiting_approval", pending: { gate: true } } } as never)
  assert.match(unknown!, /parked by workflow/)
  assert.doesNotMatch(unknown!, /owner/)
  const { t: held, task } = heldTask()
  assert.match(parkLine(held.board, held.board.get(task.id))!, /parked by owner/)
  held.board.close()
  const mid = tmpBoard(() => new Date("2026-01-01T00:00:00Z"))
  const { task: waiting } = approvedSpecAndTask(mid)
  mid.board.claim("builder", A)
  mid.board.requestApproval(A.session, waiting.id, "still red")
  assert.equal(mid.board.get(waiting.id).run.pending?.gate, false)
  assert.match(parkLine(mid.board, mid.board.get(waiting.id))!, /parked by builder/)
  mid.board.close()
  t.board.close()
})

test("a pre-upgrade snapshot of a split emoji still matches journal replay", () => {
  const { t, task } = heldTask()
  const summary = "é".repeat(499) + "😀" + "tail"
  t.board.note("requeued", { id: task.id, resume: { session: "owner", steps: 0, summary } })
  writeProjections(t.dir, t.board)
  t.board.close()
  const path = join(t.dir, "state/snapshot.json")
  const snap = JSON.parse(readFileSync(path, "utf8"))
  const kept = sanitizeProviderText(summary, 10_000).slice(0, 500)
  assert.equal(kept.isWellFormed(), false)
  snap.state.runner.resume[task.id].summary = kept
  snap.sum = snapshotSum(snap.state)
  writeFileSync(path, canonical(snap) + "\n")
  const opened = t.reopen()
  assert.equal(opened.matchesSnapshot(path), true)
  assert.equal(opened.runner.resume[task.id]!.summary!.isWellFormed(), true)
  assert.equal(opened.runner.resume[task.id]!.summary, sanitizeProviderText(summary, 500))
  opened.close()
})

test("applying requeued sanitizes resume.summary", () => {
  const { t, task } = heldTask()
  const raw = "Bearer super-secret-token sk-abc1234567890\u0001" + "z".repeat(600)
  t.board.note("requeued", { id: task.id, resume: { session: "owner", steps: 0, summary: raw } })
  assert.equal(t.board.runner.resume[task.id]!.summary, sanitizeProviderText(raw, 500))
  t.board.close()
  const again = t.reopen()
  assert.equal(again.runner.resume[task.id]!.summary, sanitizeProviderText(raw, 500))
  again.close()
})

test("blocked and loop_exhausted parked lines name /requeue", () => {
  const t = tmpBoard(() => new Date("2026-01-01T00:00:00Z"))
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.submit(A.session, task.id, { evidence: PASS })
  t.board.claim("reviewer", B)
  t.board.verify(B.session, task.id, { verdict: "blocked", reason: "needs a person" })
  const blocked = parkLine(t.board, t.board.get(task.id))!
  assert.match(blocked, /blocked/)
  assert.match(blocked, new RegExp(`/requeue ${task.id} "…"`))
  assert.deepEqual(parkCommands(t.board.get(task.id)), [`/requeue ${task.id} "…"`, `openboard requeue ${task.id}`])
  const gate = t.board.file({ kind: "spec_row", title: "Gate cmds" }, "planner")
  t.board.claim("planner", { session: "p-gate", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("p-gate", gate.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "c-gate", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("c-gate", gate.id, { verdict: "accept" })
  assert.deepEqual(parkCommands(t.board.get(gate.id)), [
    `/approve ${gate.id}`,
    `openboard approve ${gate.id}`,
    `openboard reject ${gate.id} --note "…"`,
  ])
  const again = approvedSpecAndTask(t)
  for (let i = 1; i <= 3; i++) {
    t.board.claim("builder", { ...A, session: `b${i}` })
    t.board.submit(`b${i}`, again.task.id, { evidence: PASS })
    t.board.claim("reviewer", { ...B, session: `r${i}` })
    t.board.verify(`r${i}`, again.task.id, { verdict: "reject", reason: "no" })
  }
  assert.match(t.board.get(again.task.id).run.reason!, /loop_exhausted/)
  const exhausted = parkLine(t.board, t.board.get(again.task.id))!
  assert.match(exhausted, /loop_exhausted/)
  assert.match(exhausted, new RegExp(`/requeue ${again.task.id} "…"`))
  t.board.close()
})

test("requeue refuses a failed record", () => {
  const t = tmpBoard()
  const step = t.board.config.workflows["coding-task"]!.flow.find((e) => "step" in e && e.step === "reviewer.verify")
  if (step && "step" in step) step.on_exhausted = "fail"
  const { task } = approvedSpecAndTask(t)
  for (let i = 1; i <= 3; i++) {
    t.board.claim("builder", { ...A, session: `b${i}` })
    t.board.submit(`b${i}`, task.id, { evidence: PASS })
    t.board.claim("reviewer", { ...B, session: `r${i}` })
    t.board.verify(`r${i}`, task.id, { verdict: "reject", reason: "no" })
  }
  assert.equal(t.board.get(task.id).run.phase, "failed")
  assert.equal(code(() => t.board.requeue(task.id, "again")), "not_requeueable")
  t.board.close()
})

test("a 500 character requeue note is cut to 500 on the next claim, prefix included", () => {
  const { t, task } = heldTask()
  const note = "word ".repeat(100)
  t.board.requeue(task.id, note)
  const claim = t.board.claim("builder", { ...A, session: "next" })
  assert.equal("resumed_from" in claim, true)
  if (!("resumed_from" in claim)) return
  assert.equal(claim.resumed_from.summary!.length, 500)
  assert.equal(claim.resumed_from.summary, `the owner sent this back: ${note}`.slice(0, 500))
  t.board.close()
})

test("a reject journaled without by still matches the snapshot and verifies", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2026-01-01T00:00:00Z"))
  const filed = approvedSpecAndTask({ board, dir: join(p.dir, ".board"), logPath: p.log, reopen: () => board })
  board.claim("builder", A)
  board.requestApproval(A.session, filed.task.id, "red")
  board.decide(filed.task.id, "reject", "no")
  writeProjections(join(p.dir, ".board"), board)
  const snap = JSON.parse(readFileSync(join(p.dir, ".board/state/snapshot.json"), "utf8"))
  for (const history of Object.values(snap.state.history) as { entries: { reason?: string; by?: unknown }[] }[]) {
    for (const entry of history.entries) {
      if (typeof entry.reason === "string" && entry.reason.startsWith("rejected:")) delete entry.by
    }
  }
  snap.sum = snapshotSum(snap.state)
  writeFileSync(join(p.dir, ".board/state/snapshot.json"), canonical(snap) + "\n")
  board.close()
  const again = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2026-01-01T00:00:00Z"), false)
  const rejected = again.history(filed.task.id).entries.find((entry) => entry.reason?.startsWith("rejected:"))
  assert.equal(rejected?.by, undefined)
  assert.equal(again.matchesSnapshot(join(p.dir, ".board/state/snapshot.json")), true)
  again.close()
  const verify = p.cli(["verify"])
  assert.equal(verify.code, 0, verify.out)
  assert.match(verify.out, /projections ok/)
})

test("requeue clears the reject reason so show does not keep it on a queued record", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2026-01-01T00:00:00Z"))
  const { task } = approvedSpecAndTask({ board, dir: join(p.dir, ".board"), logPath: p.log, reopen: () => board })
  board.claim("builder", A)
  board.requestApproval(A.session, task.id, "red")
  board.decide(task.id, "reject", "not yet")
  assert.match(board.get(task.id).run.reason!, /^rejected:/)
  const back = board.requeue(task.id, "try again")
  assert.equal(back.run.phase, "queued")
  assert.equal(back.run.reason, undefined)
  board.close()
  const shown = p.cli(["show", task.id])
  assert.equal(shown.code, 0, shown.out)
  assert.match(shown.out, /phase: queued/)
  assert.doesNotMatch(shown.out, /reason: rejected/)
})

test("awaiting_approval without a gate requeues to queued at the same step", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  const pos = t.board.get(task.id).run.pos
  t.board.requestApproval(A.session, task.id, "the check is not green")
  assert.equal(t.board.get(task.id).run.phase, "awaiting_approval")
  assert.equal(t.board.get(task.id).run.pending?.gate, false)
  const back = t.board.requeue(task.id, "continue here")
  assert.equal(back.run.phase, "queued")
  assert.equal(back.run.pos, pos)
  assert.equal(back.run.pending, undefined)
  t.board.close()
})
