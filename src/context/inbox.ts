import { join } from "node:path"
import { loadConfig } from "../config.ts"
import { applyContextSave, contextVersion } from "../context.ts"
import { bareTaskWarning } from "../guards.ts"
import { boardLayout } from "../setup.ts"
import { Board, BoardError, stepLabel, type BoardRecord } from "../store.ts"
import { discardContextDraft, fileContextScan, refuseGenerate, saveContextDraft } from "./draft.ts"

function decisionState(record: BoardRecord): { id: string; phase: string; step: string } {
  const phase = record.run.phase
  const step = phase === "done" || record.run.pos >= record.flow.length ? "done" : (stepLabel(record.flow[record.run.pos]) ?? "")
  return { id: record.id, phase, step }
}

export function guardContextDeposit(boardDir: string, action: string, args: Record<string, unknown>, waiting: { id: string; action: string }[]) {
  if (action !== "context_generate") return
  const mode = args.mode
  if (mode !== "fill" && mode !== "update") throw new BoardError("invalid", "mode must be fill or update.", "Pass fill or update.")
  const board = Board.openReadOnly(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  try { refuseGenerate(board, boardDir, mode, waiting) }
  finally { board.close() }
}

export function applyContextAction(board: Board, item: { id: string; action: string; args: Record<string, unknown> }, waiting: { id: string; action: string }[]): unknown | undefined {
  if (item.action === "context_generate") {
    const mode = item.args.mode
    if (mode !== "fill" && mode !== "update") throw new BoardError("schema_invalid", "mode must be fill or update.", "Pass fill or update.")
    const dir = boardLayout(board.logPath).boardDir
    const record = fileContextScan(board, dir, mode, waiting, item.id)
    const warning = bareTaskWarning(record)
    return { ...decisionState(record), kind: record.kind, title: record.title, ...(warning ? { warning } : {}) }
  }
  if (item.action === "context_save") {
    const dir = boardLayout(board.logPath).boardDir
    return saveContextDraft(board, dir, item.args, (fields, savedBy) => applyContextSave(dir, fields, savedBy))
  }
  if (item.action === "context_draft_discard") {
    const id = item.args.id
    if (typeof id !== "string" || !id) throw new BoardError("schema_invalid", "An id is required.", "Pass the draft id.")
    return discardContextDraft(board, id)
  }
  if (item.action === "context_edit") {
    const dir = boardLayout(board.logPath).boardDir
    const base = item.args.baseVersion
    const fields = item.args.fields
    if (typeof base !== "number" || !Number.isInteger(base)) throw new BoardError("schema_invalid", "baseVersion is required.", "Reload and send the current version.")
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new BoardError("schema_invalid", "fields is required.", "Send the fields to save.")
    if (contextVersion(dir).version !== base) throw new BoardError("context_stale", "Context changed since you loaded it.", "reload")
    applyContextSave(dir, fields as Record<string, unknown>, "you")
    return { saved: true }
  }
}
