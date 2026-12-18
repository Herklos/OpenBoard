import { InitError } from "../install.ts"
import { deposit, NO_SERVER, waitForItem } from "../inbox.ts"
import { openQuestions } from "./questions.ts"
import type { QuestionEvent } from "./questions.ts"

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
    if (flags && arg === "--") { flags = false; continue }
    if (flags && positional.length === 1 && arg !== "--" && flagsOnly(rest, i + 1)) { positional.push(arg); continue }
    if (flags && (arg === "--question" || arg === "--wait")) { i = readFlag(rest, i, state) - 1; continue }
    if (flags && arg.startsWith("-")) throw new InitError("usage", `Unknown flag ${arg}.\n\n${USAGE}`)
    positional.push(arg)
  }
  const { ref, wait } = state
  const id = positional[0]
  const text = positional[1]
  if (!id || text === undefined || positional.length !== 2) throw new InitError("usage", USAGE)
  const { name } = deposit(boardDir, "answer", { id, text, ...(ref !== undefined ? { ref } : {}) })
  const result = await waitForItem(boardDir, name, wait)
  if (result.code === 2) err(NO_SERVER)
  else if (result.code === 0 && (wait <= 0 || result.text.startsWith("queued "))) out(result.text)
  else if (result.code === 0) out(`answered ${id}`)
  else err(result.text)
  return result.code
}

export function openQuestionWarnings(board: { events: readonly QuestionEvent[]; records(): { id: string; status?: string; run?: { phase?: string } }[] }): string[] {
  const lines: string[] = []
  for (const record of board.records()) {
    if (record.status === "done" || record.status === "cancelled" || record.run?.phase === "done" || record.run?.phase === "cancelled") continue
    const open = openQuestions(board.events, record.id)
    if (!open.length) continue
    const noun = open.length === 1 ? "question" : "questions"
    lines.push(`${record.id} has ${open.length} open ${noun}. Answer with openboard answer ${record.id} "<text>"`)
  }
  return lines
}
