process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, approvedSpecAndTask, readyTask, tmpBoard, tmpProject } from "../helpers.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import { openQuestionWarnings, routingStatusLines, runSettledCli } from "../../src/routing/cli.ts"

const PLANNER = { session: "s-plan", model: "anthropic/claude", agent: "planner" }

function routing(boardDir: string, questions: "owner" | "planner_first") {
  writeFileSync(join(boardDir, "config.yaml"), readFileSync(join(boardDir, "config.yaml"), "utf8") + `\nrouting:\n  questions: ${questions}\n  timeout_minutes: 30\n`)
}

function ask(board: Board, id: string, cause: string, topic?: string) {
  board.claim("builder", A, id)
  board.block(A.session, id, "question", cause, topic)
  const ref = foldQuestions(board.events, id).find((item) => item.question === cause)!.ref
  board.release(A.session, id)
  return ref
}

test("needs hides planner-owned questions, shows the escalated route, and attaches settled", () => {
  const t = tmpBoard()
  const boardDir = t.dir
  writeFileSync(join(boardDir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n")
  const owned = readyTask(t, "Owned")
  const escalated = readyTask(t, "Escalated")
  ask(t.board, owned, "Which parser?", "technical")
  const ref = ask(t.board, escalated, "Per session or per IP?", "technical")
  t.board.escalate(escalated, ref, "product call, outside its rules", "planner", { role: "planner" })
  const settledCard = readyTask(t, "Settled")
  const tech = ask(t.board, settledCard, "Retry count?", "technical")
  plannerAnswerQuestion(t.board, boardDir, settledCard, tech, "3, as T-12", PLANNER)
  const needs = viewsFromBoard(t.board, { now: new Date(), view: "needs" }).needs as {
    items: { id: string; question?: { ref: number; text: string; askedBy: string; route?: string; why?: string } }[]
    settled: { rows: { id: string; answer: string; state: string }[]; stats: { asked: number; settled: number; escalated: number; overruled: number; overruleRate: number }; unacked: number }
  }
  assert.equal(needs.items.some((item) => item.id === owned), false)
  const row = needs.items.find((item) => item.id === escalated)!
  assert.equal(row.question?.ref, ref)
  assert.equal(row.question?.text, "Per session or per IP?")
  assert.equal(row.question?.askedBy, "builder")
  assert.equal(row.question?.why, "product call, outside its rules")
  assert.equal(row.question?.route, "asked by builder › planner passed it on: product call, outside its rules › you")
  assert.equal(needs.settled.stats.settled, 1)
  assert.equal(needs.settled.unacked, 1)
  assert.equal(needs.settled.stats.escalated, 1)
  assert.equal(needs.settled.rows[0]?.answer, "3, as T-12")
  assert.equal(needs.settled.rows[0]?.state, "open")
  const record = viewsFromBoard(t.board, { now: new Date(), view: "record", id: settledCard }).record as {
    questions: { routed?: string; model?: string; answer?: string }[]
  }
  const answered = record.questions.find((item) => item.answer === "3, as T-12")!
  assert.equal(answered.routed, "planner")
  assert.equal(answered.model, PLANNER.model)
  t.board.close()
})

test("owner mode keeps every open question in needs without a route", () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  const id = readyTask(t, "Owner")
  const ref = ask(t.board, id, "SQLite or JSON?")
  const needs = viewsFromBoard(t.board, { now: new Date(), view: "needs" }).needs as {
    items: { id: string; question?: { ref: number; route?: string } }[]
  }
  const row = needs.items.find((item) => item.id === id)!
  assert.equal(row.question?.ref, ref)
  assert.equal(row.question?.route, undefined)
  t.board.close()
})

test("settled CLI, status lines, list --needs-you and the stale-skill doctor warning", async () => {
  const lines: string[] = []
  const errors: string[] = []
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  routing(boardDir, "planner_first")
  const id = readyTask(t, "Settled")
  const ref = ask(t.board, id, "Library?", "technical")
  plannerAnswerQuestion(t.board, boardDir, id, ref, "none", PLANNER)
  t.board.overrule({ id, ref, text: "Use the stdlib." })
  const seq = foldQuestions(t.board.events, id).find((item) => item.ref === ref)!.answerSeq!
  t.board.close()
  symlinkSync(join(t.dir, "log"), join(boardDir, "log"))
  const read = () => Board.openReadOnly(t.logPath, loadConfig(boardDir))
  let board = read()
  assert.deepEqual(routingStatusLines(board, boardDir), [
    "Settled without you: 1 (0 not reviewed)",
    "Planner answering: 0 questions",
  ])
  board.close()
  const json = await runSettledCli(["--json"], boardDir, (line) => lines.push(line), (line) => errors.push(line))
  assert.equal(json, 0)
  const body = JSON.parse(lines[0]!) as { rows: { state: string }[]; stats: { overruled: number }; unacked: number }
  assert.equal(body.rows.length, 0)
  assert.equal(body.stats.overruled, 1)
  lines.length = 0
  assert.equal(await runSettledCli(["--all", "--json"], boardDir, (line) => lines.push(line), (line) => errors.push(line)), 0)
  const all = JSON.parse(lines[0]!) as { rows: { state: string; overruledText?: string }[] }
  assert.equal(all.rows[0]?.state, "overruled")
  assert.equal(all.rows[0]?.overruledText, "Use the stdlib.")
  const fine = await runSettledCli(["fine", String(seq), "--wait", "0"], boardDir, () => {}, (line) => errors.push(line))
  assert.equal(fine, 2)
  assert.match(errors.join("\n"), /no opencode server/)
  const over = await runSettledCli(["overrule", String(seq), "No.", "--send-back", "--wait", "0"], boardDir, () => {}, (line) => errors.push(line))
  assert.equal(over, 2)
  const queued = readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(boardDir, "inbox", name), "utf8")) as { action: string; args: Record<string, unknown> })
  assert.equal(queued.some((item) => item.action === "settled_ack" && item.args.seq === seq), true)
  assert.equal(queued.some((item) => item.action === "overrule" && item.args.sendBack === true && item.args.text === "No."), true)

  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const rootBoard = join(p.dir, ".board")
  routing(rootBoard, "planner_first")
  const live = Board.open(p.log, loadConfig(rootBoard))
  const hidden = readyTask({ board: live, dir: p.dir, logPath: p.log, reopen: () => live }, "Hidden")
  const answered = readyTask({ board: live, dir: p.dir, logPath: p.log, reopen: () => live }, "Answered")
  const shown = readyTask({ board: live, dir: p.dir, logPath: p.log, reopen: () => live }, "Shown")
  ask(live, hidden, "Parser?", "technical")
  const pref = ask(live, shown, "Ship?", "product")
  live.escalate(shown, pref, "product", "tagged_product")
  const aref = ask(live, answered, "Count?", "technical")
  plannerAnswerQuestion(live, rootBoard, answered, aref, "3", PLANNER)
  live.close()
  const list = p.cli(["list", "--needs-you"])
  assert.match(list.out, new RegExp(shown))
  assert.doesNotMatch(list.out, new RegExp(`^${hidden}\\b`, "m"))
  const status = p.cli(["status"])
  assert.match(status.out, /Settled without you: 1 \(1 not reviewed\)/)
  assert.match(status.out, /Planner answering: 1 question/)
  const settled = p.cli(["settled", "--json"])
  assert.equal(settled.code, 0, settled.out)
  const rows = JSON.parse(settled.out) as { rows: { answer: string }[]; unacked: number }
  assert.equal(rows.unacked, 1)
  assert.equal(rows.rows[0]?.answer, "3")
  mkdirSync(join(p.dir, ".opencode/skills/plan"), { recursive: true })
  mkdirSync(join(p.dir, ".opencode/skills/build"), { recursive: true })
  writeFileSync(join(p.dir, ".opencode/skills/plan/SKILL.md"), "old planner skill\n")
  writeFileSync(join(p.dir, ".opencode/skills/build/SKILL.md"), "old builder skill\n")
  const doctor = p.cli(["doctor"])
  assert.match(doctor.out, /Routing is planner_first, but installed planner\/builder skills are stale\. Run openboard doctor --fix\./)
})

test("a queued product question is owner-visible before the runner journals escalated", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const rootBoard = join(p.dir, ".board")
  routing(rootBoard, "planner_first")
  const live = Board.open(p.log, loadConfig(rootBoard))
  const id = readyTask({ board: live, dir: p.dir, logPath: p.log, reopen: () => live }, "Product")
  ask(live, id, "Ship the free tier?", "product")
  assert.equal(live.events.some((event) => event.type === "escalated"), false)
  const needs = viewsFromBoard(live, { now: new Date(), view: "needs", boardDir: rootBoard }).needs as { items: { id: string }[] }
  assert.equal(needs.items.some((item) => item.id === id), true)
  assert.equal(live.list({ needsYou: true }).some((record) => record.id === id), true)
  live.close()
  const list = p.cli(["list", "--needs-you"])
  assert.match(list.out, new RegExp(id))
})

test("switching routing back to owner keeps an escalated question in needs and list --needs-you", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const rootBoard = join(p.dir, ".board")
  routing(rootBoard, "planner_first")
  const live = Board.open(p.log, loadConfig(rootBoard))
  const id = readyTask({ board: live, dir: p.dir, logPath: p.log, reopen: () => live }, "Escalated")
  const ref = ask(live, id, "Which parser?", "technical")
  live.escalate(id, ref, "Need the owner.", "planner")
  const cfg = join(rootBoard, "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace("questions: planner_first", "questions: owner"))
  const needs = viewsFromBoard(live, { now: new Date(), view: "needs" }).needs as { items: { id: string }[] }
  assert.equal(needs.items.some((item) => item.id === id), true)
  assert.equal(live.list({ needsYou: true }).some((record) => record.id === id), true)
  live.close()
  const list = p.cli(["list", "--needs-you"])
  assert.match(list.out, new RegExp(id))
})

test("doctor lists an unstamped open technical question under the default planner_first config", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const rootBoard = join(p.dir, ".board")
  const live = Board.open(p.log, loadConfig(rootBoard))
  const id = readyTask({ board: live, dir: p.dir, logPath: p.log, reopen: () => live }, "Unstamped")
  live.claim("builder", A, id)
  live.block(A.session, id, "question", "Which parser?", "technical")
  live.release(A.session, id)
  live.close()
  const doctor = p.cli(["doctor"])
  assert.match(doctor.out, new RegExp(`${id} has 1 open question\\.`))
  assert.match(doctor.out, /The planner answers it/)
  assert.match(doctor.out, new RegExp(`openboard answer ${id}`))
})

test("doctor reports an invalid routing mode and a PR1a builder skill", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  writeFileSync(join(p.dir, ".board/config.yaml"), readFileSync(join(p.dir, ".board/config.yaml"), "utf8") + "\nrouting:\n  questions: sideways\n")
  const invalid = p.cli(["doctor"])
  assert.match(invalid.out, /routing\.questions must be owner or planner_first\./)
  const cfgPath = join(p.dir, ".board/config.yaml")
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8").replace("questions: sideways", "questions: planner_first\n  timeout_minutes: 30"))
  mkdirSync(join(p.dir, ".opencode/skills/plan"), { recursive: true })
  mkdirSync(join(p.dir, ".opencode/skills/build"), { recursive: true })
  writeFileSync(join(p.dir, ".opencode/skills/plan/SKILL.md"), "Call board_answer and board_escalate.\n")
  writeFileSync(join(p.dir, ".opencode/skills/build/SKILL.md"), "Ask with topic product or technical.\n")
  const stale = p.cli(["doctor"])
  assert.match(stale.out, /installed planner\/builder skills are stale/)
  const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
  const lines = openQuestionWarnings(board, p.dir)
  board.close()
  assert.equal(lines.some((line) => /skills are stale/.test(line)), true)
})
