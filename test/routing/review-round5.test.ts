process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, PASS, approvedSpecAndTask, tmpBoard } from "../helpers.ts"
import { deposit, drainInbox } from "../../src/inbox.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { foldQuestions } from "../../src/routing/questions.ts"

const PLANNER = { session: "s-plan", model: "anthropic/claude", agent: "planner" }

function plannerFirst(dir: string) {
  writeFileSync(join(dir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n")
}

function asked() {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  plannerFirst(boardDir)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)
  t.board.block(A.session, task.id, "question", "Which parser?", "technical")
  const ref = foldQuestions(t.board.events, task.id)[0]!.ref
  t.board.release(A.session, task.id)
  plannerAnswerQuestion(t.board, boardDir, task.id, ref, "stdlib", PLANNER)
  const seq = foldQuestions(t.board.events, task.id)[0]!.answerSeq!
  return { t, boardDir, id: task.id, ref, seq }
}

function doneBody(boardDir: string): { result?: { sentBack?: boolean; already?: boolean } } {
  const dir = join(boardDir, "inbox", "done")
  const name = readdirSync(dir).find((entry) => entry.endsWith(".json"))
  assert.ok(name)
  return JSON.parse(readFileSync(join(dir, name), "utf8"))
}

test("recovery does not rewind when the owner answer was not a planned send-back", async () => {
  const { t, boardDir, id, seq } = asked()
  const board = t.board
  const orig = board.note.bind(board)
  board.note = ((type: string, data: Record<string, unknown>) => {
    if (type === "inbox_applied") throw new Error("crash")
    return orig(type, data)
  }) as typeof board.note
  deposit(boardDir, "overrule", { seq, text: "Leave it.", sendBack: true })
  await drainInbox(board, boardDir)
  const answer = board.events.find((event) => event.type === "unblock" && event.data.supersedes === seq)
  assert.equal(answer?.data.sendBack, undefined)
  assert.equal(board.get(id).run.phase, "queued")
  board.note = orig as typeof board.note
  board.claim("builder", A, id)
  board.submit(A.session, id, { summary: "done", evidence: PASS, files_changed: ["src/a.ts"] })
  const phase = board.get(id).run.phase
  const pos = board.get(id).run.pos
  await drainInbox(board, boardDir)
  assert.equal(board.get(id).run.phase, phase)
  assert.equal(board.get(id).run.pos, pos)
  assert.equal(board.events.some((event) => event.type === "advanced" && event.data.rewind === true), false)
  assert.equal(readdirSync(join(boardDir, "inbox")).some((name) => name.endsWith(".json")), false)
  assert.equal(doneBody(boardDir).result?.sentBack, false)
  assert.equal(doneBody(boardDir).result?.already, true)
  board.close()
})

test("recovery appends the missing requeued event after a rewind advanced", async () => {
  const { t, boardDir, id, seq } = asked()
  const board = t.board
  board.claim("builder", A, id)
  board.submit(A.session, id, { summary: "done", evidence: PASS, files_changed: ["src/a.ts"] })
  board.claim("reviewer", A, id)
  const orig = board.note.bind(board)
  board.note = ((type: string, data: Record<string, unknown>) => {
    if (type === "requeued") throw new Error("crash")
    return orig(type, data)
  }) as typeof board.note
  deposit(boardDir, "overrule", { seq, text: "Use the other parser.", sendBack: true })
  await drainInbox(board, boardDir)
  assert.equal(board.events.filter((event) => event.type === "advanced" && event.data.rewind === true).length, 1)
  assert.equal(board.events.some((event) => event.type === "requeued"), false)
  assert.equal(board.events.some((event) => event.type === "inbox_applied"), false)
  board.note = orig as typeof board.note
  await drainInbox(board, boardDir)
  assert.equal(board.events.filter((event) => event.type === "advanced" && event.data.rewind === true).length, 1)
  const requeued = board.events.find((event) => event.type === "requeued" && event.data.id === id)
  assert.equal(requeued?.data.note, "Use the other parser.")
  assert.deepEqual(requeued?.data.resume, { session: "owner", steps: 0, summary: "the owner sent this back: Use the other parser." })
  assert.equal(board.get(id).run.phase, "queued")
  assert.equal(board.get(id).run.pos, 0)
  assert.equal(readdirSync(join(boardDir, "inbox")).some((name) => name.endsWith(".json")), false)
  board.close()
})

test("recovery preserves sentBack when the writer stops after requeued and before inbox_applied", async () => {
  const { t, boardDir, id, seq } = asked()
  const board = t.board
  board.claim("builder", A, id)
  board.submit(A.session, id, { summary: "done", evidence: PASS, files_changed: ["src/a.ts"] })
  board.claim("reviewer", A, id)
  const orig = board.note.bind(board)
  board.note = ((type: string, data: Record<string, unknown>) => {
    if (type === "inbox_applied") throw new Error("crash")
    return orig(type, data)
  }) as typeof board.note
  deposit(boardDir, "overrule", { seq, text: "Use the other parser.", sendBack: true })
  await drainInbox(board, boardDir)
  assert.equal(board.events.some((event) => event.type === "requeued" && event.data.id === id), true)
  assert.equal(board.events.some((event) => event.type === "inbox_applied"), false)
  board.note = orig as typeof board.note
  await drainInbox(board, boardDir)
  const applied = board.events.find((event) => event.type === "inbox_applied" && event.data.action === "overrule")
  assert.equal((applied?.data.result as { sentBack?: boolean } | undefined)?.sentBack, true)
  assert.equal(doneBody(boardDir).result?.sentBack, true)
  assert.equal(board.get(id).run.phase, "queued")
  board.close()
})
