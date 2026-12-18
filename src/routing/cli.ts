import { InitError } from "../install.ts"
import { deposit, NO_SERVER, waitForItem } from "../inbox.ts"
import { openQuestions } from "./questions.ts"
import type { QuestionEvent } from "./questions.ts"

const USAGE = `Usage: openboard answer <id> "<text>" [--question <seq>] [--wait <s>]`

export async function runAnswerCli(rest: string[], boardDir: string, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const positional: string[] = []
  let ref: number | undefined
  let wait = 10
  let flags = true
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (flags && arg === "--") { flags = false; continue }
    if (flags && (arg === "--question" || arg === "--wait")) {
      const raw = rest[++i]
      if (arg === "--question") {
        if (!raw || !/^[1-9]\d*$/.test(raw)) throw new InitError("usage", `--question needs a question seq.\n\n${USAGE}`)
        ref = Number(raw)
      } else {
        if (!raw || !/^\d+$/.test(raw)) throw new InitError("usage", `Usage: --wait <seconds>\n\n${USAGE}`)
        wait = Number(raw)
      }
      continue
    }
    if (flags && arg.startsWith("-") && positional.length !== 1) throw new InitError("usage", `Unknown flag ${arg}.\n\n${USAGE}`)
    positional.push(arg)
  }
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
