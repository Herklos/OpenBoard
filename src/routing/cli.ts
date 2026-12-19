import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { InitError } from "../install.ts"
import { deposit, NO_SERVER, waitForItem } from "../inbox.ts"
import { Board } from "../store.ts"
import { loadConfig } from "../config.ts"
import { loadRoutingConfig } from "./config.ts"
import { openQuestions, plannerOpenQuestions, questionAudience } from "./questions.ts"
import type { QuestionEvent } from "./questions.ts"
import { sanitizeAnswerNote } from "./answer.ts"
import { settledView } from "./settled.ts"

const USAGE = `Usage: openboard answer <id> "<text>" [--question <seq>] [--wait <s>]`
const WAIT_MAX = 86400

function readFlag(rest: string[], i: number, state: { ref?: number; wait: number }): number {
  const arg = rest[i]!
  const raw = rest[i + 1]
  if (arg === "--question") {
    if (!raw || !/^[1-9]\d*$/.test(raw)) throw new InitError("usage", `--question needs a question seq.\n\n${USAGE}`)
    state.ref = Number(raw)
    return i + 2
  }
  const n = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : Number.NaN
  if (!Number.isSafeInteger(n) || n < 0 || n > WAIT_MAX) throw new InitError("usage", `Usage: --wait <seconds>\n\n${USAGE}`)
  state.wait = n
  return i + 2
}

function flagsOnly(rest: string[], start: number): boolean {
  for (let i = start; i < rest.length; i++) {
    const arg = rest[i]!
    const raw = rest[i + 1]
    if (arg === "--question") {
      if (!raw || !/^[1-9]\d*$/.test(raw)) return false
      i++
      continue
    }
    if (arg !== "--wait") return false
    const n = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : Number.NaN
    if (!Number.isSafeInteger(n) || n < 0 || n > WAIT_MAX) return false
    i++
  }
  return true
}

export async function runAnswerCli(rest: string[], boardDir: string, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const positional: string[] = []
  const state: { ref?: number; wait: number } = { wait: 10 }
  let flags = true
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (flags && positional.length === 1 && flagsOnly(rest, i + 1)) { positional.push(arg); continue }
    if (flags && arg === "--") { flags = false; continue }
    if (flags && (arg === "--question" || arg === "--wait")) { i = readFlag(rest, i, state) - 1; continue }
    if (flags && arg.startsWith("-")) throw new InitError("usage", `Unknown flag ${arg}.\n\n${USAGE}`)
    positional.push(arg)
  }
  const { ref, wait } = state
  const id = positional[0]
  const text = positional[1]
  if (!id || text === undefined || positional.length !== 2) throw new InitError("usage", USAGE)
  const { name } = deposit(boardDir, "answer", { id, text, ...(ref !== undefined ? { ref } : {}) })
  const result = await waitForItem(boardDir, name, wait, "answer")
  if (result.code === 2) err(NO_SERVER)
  else if (result.code === 0 && (wait <= 0 || result.text.startsWith("queued "))) out(result.text)
  else if (result.code === 0) out(`answered ${id}`)
  else err(result.text)
  return result.code
}

const SETTLED_USAGE = `Usage: openboard settled [--all] [--json]
       openboard settled fine <seq> [--wait <s>]
       openboard settled overrule <seq> "<text>" [--send-back] [--wait <s>]`

function settledWait(rest: string[], i: number): { wait: number; next: number } {
  const raw = rest[i + 1]
  const n = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : Number.NaN
  if (!Number.isSafeInteger(n) || n < 0 || n > WAIT_MAX) throw new InitError("usage", `Usage: --wait <seconds>\n\n${SETTLED_USAGE}`)
  return { wait: n, next: i + 2 }
}

function positiveSeq(raw: string | undefined): number {
  if (!raw || !/^[1-9]\d*$/.test(raw)) throw new InitError("usage", `seq must be a positive integer.\n\n${SETTLED_USAGE}`)
  return Number(raw)
}

export async function runSettledCli(rest: string[], boardDir: string, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const positional: string[] = []
  let wait = 10
  let all = false
  let json = false
  let sendBack = false
  let flags = true
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (flags && arg === "--") { flags = false; continue }
    if (flags && arg === "--all") { all = true; continue }
    if (flags && arg === "--json") { json = true; continue }
    if (flags && arg === "--send-back") { sendBack = true; continue }
    if (flags && arg === "--wait") { const parsed = settledWait(rest, i); wait = parsed.wait; i = parsed.next - 1; continue }
    if (flags && arg.startsWith("-")) throw new InitError("usage", `Unknown flag ${arg}.\n\n${SETTLED_USAGE}`)
    positional.push(arg)
  }
  const [verb, seqRaw, text] = positional
  if (verb === "fine" || verb === "overrule") {
    const seq = positiveSeq(seqRaw)
    if (verb === "fine" && positional.length !== 2) throw new InitError("usage", SETTLED_USAGE)
    if (verb === "overrule" && (text === undefined || positional.length !== 3)) throw new InitError("usage", SETTLED_USAGE)
    const action = verb === "fine" ? "settled_ack" : "overrule"
    const args = verb === "fine" ? { seq } : { seq, text, ...(sendBack ? { sendBack: true } : {}) }
    const { name } = deposit(boardDir, action, args)
    const result = await waitForItem(boardDir, name, wait, undefined)
    if (result.code === 2) err(NO_SERVER)
    else if (result.code === 0) out(result.text)
    else err(result.text)
    return result.code
  }
  if (positional.length) throw new InitError("usage", SETTLED_USAGE)
  const board = Board.openReadOnly(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  try {
    const view = settledView(board, boardDir)
    const rows = all ? view.rows : view.rows.filter((row) => row.state === "open")
    if (json) { out(JSON.stringify({ rows, stats: view.stats, unacked: view.unacked })); return 0 }
    const line = (value: string) => sanitizeAnswerNote(value, 500).replace(/[\r\n]+/g, " ")
    for (const row of rows) out(`${row.id} #${row.seq} ${row.state} ${line(row.question)} — ${line(row.answer)}`)
    out(`Settled without you: ${view.stats.settled} (${view.unacked} not reviewed)`)
    return 0
  } finally { board.close() }
}

export function routingStatusLines(board: { events: readonly QuestionEvent[]; records(): { id: string; title?: string; status?: string; run: { phase: string; pending?: { gate?: boolean } } }[] }, boardDir: string): string[] {
  const mode = loadRoutingConfig(boardDir).questions
  const settled = settledView(board, boardDir)
  let k = 0
  for (const record of board.records()) {
    if (record.status === "done" || record.status === "cancelled" || record.run.phase === "done" || record.run.phase === "cancelled") continue
    k += plannerOpenQuestions(board.events, record.id).filter((item) => questionAudience(item, mode) === "planner").length
  }
  if (mode !== "planner_first" && k === 0) return []
  return [
    `Settled without you: ${settled.stats.settled} (${settled.unacked} not reviewed)`,
    `Planner answering: ${k} ${k === 1 ? "question" : "questions"}`,
  ]
}

function skillStale(path: string, tokens: string[]): boolean {
  if (!existsSync(path)) return false
  const text = readFileSync(path, "utf8")
  return tokens.some((token) => !text.includes(token))
}

export function openQuestionWarnings(board: { events: readonly QuestionEvent[]; records(): { id: string; status?: string; run?: { phase?: string } }[] }, root?: string): string[] {
  const lines: string[] = []
  const routingCfg = root ? loadRoutingConfig(join(root, ".board")) : undefined
  const mode = routingCfg?.questions ?? "owner"
  for (const record of board.records()) {
    if (record.status === "done" || record.status === "cancelled" || record.run?.phase === "done" || record.run?.phase === "cancelled") continue
    const open = openQuestions(board.events, record.id)
    if (!open.length) continue
    const noun = open.length === 1 ? "question" : "questions"
    const refs = open.map((item) => item.ref).filter((ref) => ref > 0)
    const flag = refs.length > 1 ? " --question <ref>" : refs.length === 1 ? ` --question ${refs[0]}` : ""
    const answer = `openboard answer ${record.id}${flag} "<text>"`
    const planner = open.filter((item) => item.state !== "escalated" && questionAudience(item, mode) === "planner").length
    const who = planner === 0 ? `Answer with ${answer}` : planner === open.length ? `The planner answers ${open.length === 1 ? "it" : "them"}. The owner can still answer with ${answer}` : `${open.length - planner} for you, ${planner} for the planner. Answer with ${answer}`
    lines.push(`${record.id} has ${open.length} open ${noun}. ${who}`)
  }
  if (!root || !routingCfg) return lines
  if (routingCfg.error) lines.push(routingCfg.error)
  if (routingCfg.questions !== "planner_first") return lines
  const plan = join(root, ".opencode/skills/plan/SKILL.md")
  const build = join(root, ".opencode/skills/build/SKILL.md")
  if (skillStale(plan, ["board_answer", "board_escalate"]) || skillStale(build, ["planner"]))
    lines.push("Routing is planner_first, but installed planner/builder skills are stale. Run openboard doctor --fix.")
  return lines
}
