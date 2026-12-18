import { InitError } from "../install.ts"
import { deposit, NO_SERVER, waitForItem } from "../inbox.ts"
import { openQuestions } from "./questions.ts"
import type { QuestionEvent } from "./questions.ts"

const USAGE = `Usage: openboard answer <id> "<text>" [--question <seq>] [--wait <s>]`

function flagValue(rest: string[], name: string): string | undefined {
  const at = rest.indexOf(name)
  return at >= 0 ? rest[at + 1] : undefined
}

function waitSeconds(rest: string[]): number {
  if (!rest.includes("--wait")) return 10
  const raw = flagValue(rest, "--wait")
  if (!raw || !/^\d+$/.test(raw)) throw new InitError("usage", `Usage: --wait <seconds>\n\n${USAGE}`)
  return Number(raw)
}

export async function runAnswerCli(rest: string[], boardDir: string, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const known = new Set(["--question", "--wait"])
  for (const arg of rest) if (arg.startsWith("-") && !known.has(arg)) throw new InitError("usage", `Unknown flag ${arg}.\n\n${USAGE}`)
  const skip = new Set<number>()
  for (let i = 0; i < rest.length; i++) if (rest[i] === "--wait" || rest[i] === "--question") skip.add(i + 1)
  const positional = rest.filter((arg, i) => !arg.startsWith("-") && !skip.has(i))
  const id = positional[0]
  const text = positional[1]
  if (!id || text === undefined || positional.length !== 2) throw new InitError("usage", USAGE)
  let ref: number | undefined
  if (rest.includes("--question")) {
    const raw = flagValue(rest, "--question")
    if (!raw || !/^[1-9]\d*$/.test(raw)) throw new InitError("usage", `--question needs a question seq.\n\n${USAGE}`)
    ref = Number(raw)
  }
  const wait = waitSeconds(rest)
  const { name } = deposit(boardDir, "answer", { id, text, ...(ref !== undefined ? { ref } : {}) })
  const result = await waitForItem(boardDir, name, wait)
  if (result.code === 2) err(NO_SERVER)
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
