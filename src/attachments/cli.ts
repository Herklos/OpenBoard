import { resolve } from "node:path"
import { InitError } from "../install.ts"
import { deposit } from "../inbox.ts"
import { Board } from "../store.ts"
import { loadConfig } from "../config.ts"
import { attachmentsOf } from "./fold.ts"
import { putFile } from "./store.ts"
import { sanitiseName } from "./apply.ts"
import { basename } from "node:path"

type Finish = (boardDir: string, name: string, wait: number, out: (s: string) => void, err: (s: string) => void, cmd?: string) => Promise<number>

function storeOne(boardDir: string, root: string, path: string): { sha256: string; name: string } {
  if (!path || path.startsWith("-")) throw new InitError("usage", "Pass a file path.")
  try {
    const put = putFile(boardDir, resolve(root, path))
    return { sha256: put.sha256, name: sanitiseName(basename(path)) }
  } catch (error) {
    const code = (error as { code?: string }).code
    const message = error instanceof Error ? error.message : "Could not store the file."
    if (code === "not_found" || code === "empty" || code === "too_large" || code === "store_full") throw new InitError(code, message)
    throw error
  }
}

export function filesFromAttachFlags(rest: string[], root: string, boardDir: string): { sha256: string; name: string }[] {
  const files = []
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] !== "--attach") continue
    const path = rest[i + 1]
    if (!path || path.startsWith("-")) throw new InitError("usage", "Missing value for --attach.")
    files.push(storeOne(boardDir, root, path))
  }
  return files
}

export async function attachmentGesture(cmd: string, rest: string[], root: string, boardDir: string, out: (s: string) => void, err: (s: string) => void, finish: Finish, waitSeconds: (rest: string[]) => number): Promise<number> {
  const wait = waitSeconds(rest)
  const skip = new Set<number>()
  if (rest.includes("--wait")) skip.add(rest.indexOf("--wait") + 1)
  const positional = rest.filter((arg, index) => !arg.startsWith("-") && !skip.has(index))
  for (const arg of rest) if (arg.startsWith("-") && arg !== "--wait") throw new InitError("usage", `Unknown flag ${arg}.`)
  const id = positional[0]
  if (!id) throw new InitError("usage", `Usage: openboard ${cmd} <id> ${cmd === "attach" ? "<path>..." : "<sha-prefix|name>"} [--wait <s>]`)
  if (cmd === "attach") {
    const paths = positional.slice(1)
    if (!paths.length) throw new InitError("usage", "Usage: openboard attach <id> <path>... [--wait <s>]")
    const files = paths.map((path) => storeOne(boardDir, root, path))
    const { name } = deposit(boardDir, "attach", { id, files })
    return finish(boardDir, name, wait, out, err, cmd)
  }
  const key = positional[1]
  if (!key || positional.length !== 2) throw new InitError("usage", "Usage: openboard detach <id> <sha-prefix|name> [--wait <s>]")
  const log = resolve(boardDir, "log", "events.ndjson")
  const board = Board.openReadOnly(log, loadConfig(boardDir))
  try {
    const rows = attachmentsOf(board.events, id)
    const hex = /^[0-9a-fA-F]{8,64}$/.test(key)
    const byName = rows.filter((row) => row.name === key)
    const bySha = hex ? rows.filter((row) => row.sha256.startsWith(key.toLowerCase())) : []
    const matches = [...new Map([...byName, ...bySha].map((row) => [row.sha256, row])).values()]
    if (!hex && byName.length === 0) throw new InitError("usage", `No attachment named ${key}.`)
    if (hex && key.length < 8) throw new InitError("usage", "A sha prefix needs at least 8 hex characters.")
    if (matches.length !== 1) throw new InitError("usage", matches.length === 0 ? `No attachment matches ${key}.` : `Attachment ${key} is ambiguous.`)
    const { name } = deposit(boardDir, "detach", { id, sha256: matches[0]!.sha256 })
    return finish(boardDir, name, wait, out, err, cmd)
  } finally { board.close() }
}
