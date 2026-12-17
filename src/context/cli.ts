import { existsSync } from "node:fs"
import { join } from "node:path"
import { actionFrom } from "../actions.ts"
import { loadConfig } from "../config.ts"
import { contextVersion, readContext } from "../context.ts"
import { suggestionRows } from "../context-suggestions.ts"
import { deposit } from "../inbox.ts"
import { InitError } from "../install.ts"
import { Board, BoardError } from "../store.ts"
import { contextDraftView } from "./draft.ts"

function flagValue(rest: string[], name: string): string | undefined {
  const i = rest.indexOf(name)
  return i >= 0 ? rest[i + 1] : undefined
}

export function contextList(boardDir: string, out: (s: string) => void) {
  const context = readContext(boardDir)
  out(`version: ${contextVersion(boardDir).version}`)
  for (const field of ["pitch", "stage", "focus", "guidance"] as const) {
    const value = context[field]
    if (value) out(`${field}: ${value}`)
  }
  const logPath = join(boardDir, "log", "events.ndjson")
  if (!existsSync(logPath)) return
  const board = Board.openReadOnly(logPath, loadConfig(boardDir))
  try {
    for (const row of suggestionRows(board.events, boardDir)) {
      const who = row.task ? `${row.role}, ${row.task.id}` : row.role
      out(`${row.id} ${row.field}: "${row.from}" -> "${row.to}" (${who}): ${row.reason}`)
    }
  } finally { board.close() }
}

export function printDraft(boardDir: string, out: (s: string) => void) {
  const logPath = join(boardDir, "log", "events.ndjson")
  if (!existsSync(logPath)) { out("No context draft."); return }
  const board = Board.openReadOnly(logPath, loadConfig(boardDir))
  try {
    const draft = contextDraftView(board, boardDir)
    if (!draft) { out("No context draft."); return }
    out(`${draft.status} ${draft.id} base ${draft.baseVersion}${draft.stale ? " stale" : ""}`)
    const run = [draft.run.agent, draft.run.model].filter(Boolean).join(" ")
    if (run) out(run)
    for (const [field, row] of Object.entries(draft.fields)) {
      if (!row) continue
      out(`${field}: ${row.value}`)
    }
  } finally { board.close() }
}

type Finish = (boardDir: string, name: string, wait: number, out: (s: string) => void, err: (s: string) => void, cmd?: string) => Promise<number>

export async function contextDraftWrite(sub: string, positional: string[], rest: string[], boardDir: string, out: (s: string) => void, err: (s: string) => void, usage: string, wait: number, finish: Finish): Promise<number | undefined> {
  if (sub === "generate" && positional.length === 1) {
    const parsed = actionFrom({ action: "context_generate", mode: rest.includes("--update") ? "update" : "fill" })
    if ("error" in parsed) throw new InitError(parsed.error, parsed.message ?? "Invalid generate.", "Pass --update to refresh a filled context.")
    try {
      const { name } = deposit(boardDir, "context_generate", parsed.args)
      return finish(boardDir, name, wait, out, err, "file")
    } catch (error) {
      if (error instanceof BoardError) throw new InitError(error.code, error.message, error.next)
      throw error
    }
  }
  if (sub === "save" && positional.length === 2) {
    const draftId = positional[1]!
    const fields: Record<string, { decision: string; value?: string }> = {}
    const accept = flagValue(rest, "--accept")
    if (accept && !accept.startsWith("-")) {
      for (const field of accept.split(",").map((part) => part.trim()).filter(Boolean)) fields[field] = { decision: "accepted" }
    }
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] !== "--edit") continue
      const raw = rest[i + 1]
      if (!raw || raw.startsWith("-") || !raw.includes("=")) throw new InitError("usage", usage, "Pass --edit field=value.")
      const cut = raw.indexOf("=")
      fields[raw.slice(0, cut)] = { decision: "edited", value: raw.slice(cut + 1) }
    }
    const parsed = actionFrom({ action: "context_save", draftId, baseVersion: contextVersion(boardDir).version, fields })
    if ("error" in parsed) throw new InitError(parsed.error, parsed.message ?? "Invalid draft save.", "Accept or edit at least one field.")
    const { name } = deposit(boardDir, "context_save", parsed.args)
    return finish(boardDir, name, wait, out, err, "context-set")
  }
  if (sub === "discard" && positional.length === 2) {
    const parsed = actionFrom({ action: "context_draft_discard", id: positional[1] })
    if ("error" in parsed) throw new InitError(parsed.error, parsed.message ?? "Invalid draft.", "Pass a draft id.")
    const { name } = deposit(boardDir, "context_draft_discard", parsed.args)
    return finish(boardDir, name, wait, out, err, "context-discard")
  }
}

export function contextSentence(cmd: string, text: string): string {
  if (text.startsWith("queued ")) return "queued for the server (not applied yet); openboard inbox shows it"
  let body: { id?: unknown; outcome?: unknown; saved?: unknown }
  try { body = JSON.parse(text) } catch { return text }
  const id = typeof body.id === "string" ? body.id : ""
  if (cmd === "context-set" && body.saved === true) return "saved context"
  if (cmd === "context-approve" && body.outcome === "approved" && id) return `approved ${id}`
  if (cmd === "context-dismiss" && body.outcome === "dismissed" && id) return `dismissed ${id}`
  if (cmd === "context-discard" && body.outcome === "discarded" && id) return `discarded ${id}`
  return text
}
