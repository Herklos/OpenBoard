process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, approvedSpecAndTask, codeOf, tmpBoard, tmpProject } from "../helpers.ts"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { runnerNextSessions } from "../../src/runner.ts"
import { actionFrom } from "../../src/actions.ts"
import { deposit, drainInbox } from "../../src/inbox.ts"
import { TOOLS, runTool } from "../../src/tools.ts"
import { waitingReason } from "../../src/observe/wait.ts"
import { openQuestionWarnings } from "../../src/routing/cli.ts"
import { applyRoutingAction } from "../../src/routing/inbox.ts"

function callTool(board: Board, name: string, who: typeof A, input: Record<string, unknown>) {
  const def = TOOLS.find((t) => t.name === name)
  assert.ok(def, "tool " + name + " exists")
  const res = runTool(def, board, who, input)
  return { ok: res.ok, body: JSON.parse(res.text) }
}

test("board_block accepts optional topic for question and rejects invalid or non-question topic", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)

  const okTech = callTool(t.board, "board_block", A, { id: task.id, kind: "question", cause: "Fixed or exponential backoff?", topic: "technical" })
  assert.equal(okTech.ok, true)

  const okProd = callTool(t.board, "board_block", A, { id: task.id, kind: "question", cause: "Should free tier include export?", topic: "product" })
  assert.equal(okProd.ok, true)

  const badTopic = callTool(t.board, "board_block", A, { id: task.id, kind: "question", cause: "x?", topic: "billing" })
  assert.equal(badTopic.ok, false)
  assert.equal(badTopic.body.error, "schema_invalid")

  const wrongKind = callTool(t.board, "board_block", A, { id: task.id, kind: "conflict", cause: "merge", topic: "technical" })
  assert.equal(wrongKind.ok, false)
  assert.equal(wrongKind.body.error, "schema_invalid")

  const rec = viewsFromBoard(t.board, { now: new Date(), view: "record", id: task.id }).record as Record<string, unknown>
  const questions = rec.questions as { topic?: string; ref?: number }[]
  assert.equal(questions.length, 2)
  assert.equal(questions[0]?.topic, "technical")
  assert.equal(questions[1]?.topic, "product")
  assert.equal(typeof questions[0]?.ref, "number")
  assert.equal(typeof questions[1]?.ref, "number")
  t.board.close()
})

test("open question blocks claim and runner until answered; ref-scoped answer closes only that question", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Fixed or exponential backoff?", "technical")
  b.block(A.session, task.id, "question", "Max retry count?", "technical")
  b.release(A.session, task.id, "waiting for answers")

  assert.equal(b.eligible("builder").some((r) => r.id === task.id), false)
  assert.equal(runnerNextSessions(b, new Date()).next.some((n) => n.record.id === task.id), false)
  assert.deepEqual(b.claim("builder", { ...A, session: "s-b2" }, task.id), { none: true })

  const recBefore = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as {
    waitingReason?: { kind?: string; code?: string }
    questions: { ref: number; state: string; answer?: string; answeredBy?: string }[]
  }
  assert.equal(recBefore.waitingReason?.kind, "question")
  assert.equal(recBefore.waitingReason?.code, "question")
  const blockedAndAsked = waitingReason({
    column: "queued", depends: ["T-9"], gate: { on: true, why: "", usageStopped: false },
    busy: false, leaseActive: false, triggered: true, id: task.id, events: b.events,
  })
  assert.equal(blockedAndAsked?.kind, "question")
  assert.equal(blockedAndAsked?.code, "question")
  const [q1, q2] = recBefore.questions

  b.runStamped({ via: "cli" }, () => b.answer(task.id, "Exponential backoff.", { ref: q1!.ref, answeredBy: "owner" }))

  const recMid = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as typeof recBefore
  assert.equal(recMid.questions[0]?.state, "answered")
  assert.equal(recMid.questions[0]?.answer, "Exponential backoff.")
  assert.equal(recMid.questions[0]?.answeredBy, "owner")
  assert.equal(recMid.questions[1]?.state, "open")
  assert.equal(b.eligible("builder").some((r) => r.id === task.id), false)

  b.runStamped({ via: "web" }, () => b.answer(task.id, "3 retries.", { ref: q2!.ref, answeredBy: "owner" }))

  assert.equal(b.eligible("builder").some((r) => r.id === task.id), true)
  assert.equal(runnerNextSessions(b, new Date()).next.some((n) => n.record.id === task.id), true)

  const claimed = callTool(b, "board_claim", { ...A, session: "s-b2" }, { role: "builder", prefer: task.id })
  assert.equal(claimed.ok, true)
  const notes = claimed.body.owner_notes as { decision: string; note: string; via?: string }[]
  assert.equal(notes.filter((n) => n.decision === "answer").length, 2)
  assert.match(notes[0]!.note, /Exponential backoff\./)
  assert.equal(notes[0]!.via, "cli")
  assert.match(notes[1]!.note, /3 retries\./)
  assert.equal(notes[1]!.via, "web")

  const got = callTool(b, "board_get", { ...A, session: "s-b2" }, { id: task.id })
  assert.equal(got.ok, true)
  assert.equal((got.body.owner_notes as { decision: string }[]).filter((n) => n.decision === "answer").length, 2)
  b.close()
})

test("actionFrom and inbox apply owner answer action", async () => {
  const parsed = actionFrom({ action: "answer", id: "T-1", text: "Use SQLite.", ref: 7 })
  assert.ok(!("error" in parsed))
  assert.equal(parsed.action, "answer")
  assert.deepEqual(parsed.args, { id: "T-1", text: "Use SQLite.", ref: 7 })

  const empty = actionFrom({ action: "answer", id: "T-1", text: "   " })
  assert.ok("error" in empty)

  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  const boardDir = join(t.dir, "b")
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "SQLite or JSON?")
  b.release(A.session, task.id)
  deposit(boardDir, "answer", { id: task.id, text: "Use SQLite." }, undefined, new Date(), "web")
  const drained = await drainInbox(b, boardDir)
  assert.equal(drained.applied, 1)
  assert.equal(b.eligible("builder").some((r) => r.id === task.id), true)
  const notes = b.ownerNotes(task.id)
  assert.equal(notes.at(-1)?.decision, "answer")
  assert.match(notes.at(-1)?.note ?? "", /Use SQLite\./)
  b.close()
})

test("CLI openboard answer queues with exit 2 when no server is running, and doctor lists open questions", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const boardDir = join(p.dir, ".board")
  const b = Board.open(p.log, loadConfig(boardDir))
  const { task } = approvedSpecAndTask({ board: b, dir: p.dir, logPath: p.log, reopen: () => b })
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Which backoff?")
  b.release(A.session, task.id)
  b.close()

  const doc = p.cli(["doctor"])
  assert.match(doc.out, new RegExp(task.id))
  assert.match(doc.out, /openboard answer/)

  const ans = p.cli(["answer", task.id, "Exponential.", "--wait", "0"])
  assert.equal(ans.code, 2)
  assert.match(ans.out, /queued in \.board\/inbox\//)

  mkdirSync(join(boardDir, "state"), { recursive: true })
  writeFileSync(join(boardDir, "state/reader.json"), "{\"seconds\":5}\n")
  const dashed = p.cli(["answer", "--wait", "0", task.id, "- Keep SQLite"])
  assert.equal(dashed.code, 0, dashed.out)
  assert.match(dashed.out, /^queued /)
  assert.doesNotMatch(dashed.out, /answered /)
  const stopped = p.cli(["answer", task.id, "--wait", "0", "--", "- Keep SQLite"])
  assert.equal(stopped.code, 0, stopped.out)
  assert.match(stopped.out, /^queued /)
})

test("legacy unblock closes every open question; a closed or unknown ref is refused; replay keeps the answer", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "One?")
  b.block(A.session, task.id, "question", "Two?")
  b.unblock(A.session, task.id, "both settled")
  const closed = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as {
    questions: { state: string; answer?: string }[]
  }
  assert.equal(closed.questions.length, 2)
  assert.equal(closed.questions.every((item) => item.state === "answered" && item.answer === "both settled"), true)
  b.release(A.session, task.id)
  assert.equal(b.eligible("builder").some((r) => r.id === task.id), true)

  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Keep JSON?")
  b.release(A.session, task.id)
  const open = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as { questions: { ref: number; state: string }[] }
  const ref = open.questions.find((item) => item.state === "open")!.ref
  b.answer(task.id, "Yes.", { ref, answeredBy: "planner", routed: "planner" })
  assert.equal(codeOf(() => b.answer(task.id, "Again.", { ref })), "question_already_answered")
  assert.equal(codeOf(() => b.answer(task.id, "Missing.", { ref: 999999 })), "question_not_found")
  assert.equal(codeOf(() => b.answer(task.id, "None.")), "no_open_question")
  const note = b.ownerNotes(task.id).find((item) => item.decision === "answer")
  assert.match(note?.note ?? "", /\[planner answer, not owner\] Q: Keep JSON\? — A: Yes\./)

  const seq = b.events.length
  b.close()
  const again = t.reopen()
  const replayed = viewsFromBoard(again, { now: new Date(), view: "record", id: task.id }).record as { questions: { state: string; answer?: string }[] }
  assert.equal(replayed.questions.filter((item) => item.state === "answered").length, 3)
  assert.equal(again.events.length, seq)
  assert.equal(again.eligible("builder").some((r) => r.id === task.id), true)
  again.close()
})

test("multiline question and answer stay separated in owner notes", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "First line\nSecond line?")
  b.release(A.session, task.id)
  const open = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as { questions: { ref: number }[] }
  b.answer(task.id, "First line\nSecond line", { ref: open.questions[0]!.ref, answeredBy: "owner" })
  const note = b.ownerNotes(task.id).find((item) => item.decision === "answer")
  assert.match(note?.note ?? "", /Q: First line Second line\? — A: First line Second line/)
  assert.doesNotMatch(note?.note ?? "", /lineSecond/)
  b.close()
})

test("open-question warnings skip finished records and a non-positive ref is refused", () => {
  const events = ["T-open", "T-done", "T-cancel", "T-phase", "T-cphase"].map((id, i) => (
    { seq: i + 1, type: "block", data: { id, kind: "question", cause: "Which?" } }
  ))
  const lines = openQuestionWarnings({
    events,
    records: () => [
      { id: "T-open", status: "open" },
      { id: "T-done", status: "done" },
      { id: "T-cancel", status: "cancelled" },
      { id: "T-phase", status: "open", run: { phase: "done" } },
      { id: "T-cphase", status: "open", run: { phase: "cancelled" } },
    ],
  })
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /^T-open has 1 open question\./)

  const t = tmpBoard()
  const bad = (ref: unknown) => codeOf(() => applyRoutingAction(t.board, "answer", { id: "T-1", text: "x", ref }))
  assert.equal(bad(0), "schema_invalid")
  assert.equal(bad(1.5), "schema_invalid")
  assert.equal(bad(-2), "schema_invalid")
  assert.equal(bad("1"), "schema_invalid")
  t.board.close()
})

test("builder skill instructs block with topic, handoff, and release for questions", () => {
  const skill = readFileSync(join(process.cwd(), "templates/domains/engineering/skills/build/SKILL.md"), "utf8")
  assert.match(skill, /topic/)
  assert.match(skill, /board_hold/)
})
