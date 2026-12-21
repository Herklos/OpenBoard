import { approveSuggestion } from "../context-suggestions.ts"
import { applyContextSave, contextVersion } from "../context.ts"
import { applyRuleChange, nextLocalRuleId, readRules, rulesVersion, rulesVersionNum } from "../rules.ts"
import { boardLayout } from "../setup.ts"
import { Board, BoardError } from "../store.ts"
import { projectSuggestions } from "./store.ts"
import type { SuggestionRecord } from "./types.ts"

const INSTALL = "openboard domain install engineering --force"
const DAY = 24 * 60 * 60 * 1000

function recentSendBacks(board: Board, now = Date.now()): string {
  const cutoff = now - 30 * DAY
  const lines: string[] = []
  for (const event of board.events) {
    if (Date.parse(event.ts) < cutoff) continue
    const id = typeof event.data.id === "string" ? event.data.id : ""
    if (event.type === "requeued" && typeof event.data.note === "string" && event.data.note.trim()) {
      lines.push(`${id} requeued: ${event.data.note.trim()}`)
    } else if ((event.type === "held" || event.type === "advanced") && typeof event.data.rule === "string") {
      const reason = typeof event.data.reason === "string" && event.data.reason.trim() ? `: ${event.data.reason.trim()}` : ""
      lines.push(`${id} ${event.type} ${event.data.rule}${reason}`)
    }
  }
  return lines.join("\n")
}

function openScan(board: Board, workflow: string) {
  return board.list().find((record) => record.workflow === workflow && record.run.phase !== "done" && record.run.phase !== "failed" && record.run.phase !== "cancelled")
}

function requireRow(board: Board, id: string, statuses: SuggestionRecord["status"][]): SuggestionRecord {
  const row = projectSuggestions(board.events, board).find((item) => item.id === id)
  if (!row || !statuses.includes(row.status)) throw new BoardError("unknown_suggestion", "That suggestion is not pending.", "Reload the list.")
  return row
}

function expectFresh(boardDir: string, row: SuggestionRecord, expect: unknown): void {
  if (expect === undefined) return
  if (!expect || typeof expect !== "object" || Array.isArray(expect)) throw new BoardError("invalid", "expect must be a target and version.", "Reload.")
  const body = expect as { target?: unknown; version?: unknown }
  if (body.target !== row.target || typeof body.version !== "number") throw new BoardError("stale", "The suggestion target changed.", "Reload.")
  const current = row.target === "rule" ? rulesVersionNum(boardDir) : contextVersion(boardDir).version
  if (body.version !== current) throw new BoardError("stale", "The file changed since this suggestion.", "Reload.")
}

function approveRule(board: Board, boardDir: string, row: SuggestionRecord, finalText?: string): { id: string; newId?: string } {
  const version = rulesVersion(boardDir)
  const text = (finalText ?? row.to).trim()
  if (row.kind === "add") {
    const newId = nextLocalRuleId(boardDir)
    applyRuleChange(boardDir, { id: newId, status: "added", text, version })
    return { id: row.id, newId }
  }
  if (row.kind === "decline") {
    const note = (row.reason || "declined").slice(0, 200)
    applyRuleChange(boardDir, { id: row.ref, status: "declined", note, version })
    return { id: row.id }
  }
  const known = readRules(boardDir).rules.find((rule) => rule.id === row.ref)
  const status = known?.source === "repo" ? "added" : "changed"
  applyRuleChange(boardDir, { id: row.ref, status, text, ...(row.reason ? { note: row.reason.slice(0, 200) } : {}), version })
  return { id: row.id }
}

export function applySuggestionItem(board: Board, item: { action: string; args: Record<string, unknown> }): unknown {
  const boardDir = boardLayout(board.logPath).boardDir
  const id = typeof item.args.id === "string" ? item.args.id : ""
  if (item.action === "scan.start") return startScan(board, boardDir, item.args.target)
  if (item.action === "scan.cancel") return cancelScan(board, item.args.target, item.args.id)
  if (!id) throw new BoardError("schema_invalid", "An id is required.", "Pass the suggestion id.")
  if (item.action === "suggestion.approve") return approve(board, boardDir, id, item.args)
  if (item.action === "suggestion.refuse") {
    requireRow(board, id, ["pending", "revising"])
    const note = typeof item.args.note === "string" ? item.args.note : undefined
    board.note("suggestion.refused", { id, ...(note ? { note } : {}) })
    if (id.startsWith("sg-")) board.note("context_suggestion_resolved", { id, outcome: "dismissed" })
    return { id, outcome: "refused" }
  }
  if (item.action === "suggestion.note") return note(board, boardDir, id, item.args.text)
  if (item.action === "suggestion.cancel_revision") return cancelRevision(board, id)
  if (item.action === "suggestion.restore") {
    requireRow(board, id, ["refused"])
    board.note("suggestion.restored", { id })
    return { id, status: "pending" }
  }
  throw new BoardError("unknown_action", "Unknown suggestion action.", "Use approve, refuse, note, cancel_revision or restore.")
}

function approve(board: Board, boardDir: string, id: string, args: Record<string, unknown>): unknown {
  if (id.startsWith("sg-")) {
    const row = requireRow(board, id, ["pending", "revising"])
    expectFresh(boardDir, row, args.expect)
    const finalText = typeof args.finalText === "string" ? args.finalText : undefined
    const written = approveSuggestion(board, boardDir, id, finalText)
    board.note("suggestion.approved", { id, ...(finalText ? { finalText } : {}) })
    return written
  }
  const row = requireRow(board, id, ["pending", "revising"])
  expectFresh(boardDir, row, args.expect)
  const finalText = typeof args.finalText === "string" ? args.finalText : undefined
  if (row.target === "rule") {
    const written = approveRule(board, boardDir, row, finalText)
    board.note("suggestion.approved", { id, ...(finalText ? { finalText } : {}), ...(written.newId ? { newId: written.newId } : {}) })
    return { id, outcome: "approved", ...(written.newId ? { newId: written.newId } : {}) }
  }
  if (row.target === "context" && row.ref) {
    applyContextSave(boardDir, { [row.ref]: finalText ?? row.to }, `suggestion ${id}`)
  }
  board.note("suggestion.approved", { id, ...(finalText ? { finalText } : {}) })
  return { id, outcome: "approved" }
}

function note(board: Board, boardDir: string, id: string, text: unknown): unknown {
  if (typeof text !== "string" || !text.trim()) throw new BoardError("invalid", "A note is required.", "Write the note.")
  const row = requireRow(board, id, ["pending"])
  if (!board.config.workflows["suggestion-revise"]) throw new BoardError("no_workflow", "No workflow suggestion-revise.", INSTALL)
  const record = board.file({
    kind: "task",
    title: "Revise a suggestion",
    workflow: "suggestion-revise",
    body: [`Revise ${id}. Call the suggest tool once with revises: ${id}. You may keep the text and explain why in reason.`, `Current: ${row.to}`, `Note: ${text.trim()}`, `Thread: ${JSON.stringify(row.thread)}`].join("\n"),
    fields: { hidden: true, revises: id },
  }, "owner")
  board.note("suggestion.noted", { id, text: text.trim(), task: record.id })
  return { id, status: "revising", task: record.id }
}

function cancelRevision(board: Board, id: string): unknown {
  const row = requireRow(board, id, ["revising"])
  if (row.reviseTask) {
    try {
      const task = board.get(row.reviseTask)
      if (task.run.phase !== "done" && task.run.phase !== "cancelled" && task.run.phase !== "failed") board.cancel(row.reviseTask, "revision cancelled")
    } catch { /* the task is already gone */ }
  }
  board.note("suggestion.revise_cancelled", { id })
  return { id, status: "pending" }
}

function startScan(board: Board, boardDir: string, target: unknown): { id?: string; ignored?: boolean } {
  if (target !== "rules" && target !== "context") throw new BoardError("invalid", "target is rules or context.", "Pass rules or context.")
  const workflow = target === "rules" ? "rule-scan" : "context-scan"
  if (!board.config.workflows[workflow]) throw new BoardError("no_workflow", `No workflow ${workflow}.`, INSTALL)
  if (openScan(board, workflow)) return { ignored: true }
  const template = board.config.workflows[workflow]?.template ?? ""
  const rules = readRules(boardDir).rules
  const refused = projectSuggestions(board.events).filter((row) => row.status === "refused").map((row) => `${row.id}: ${row.to}`).join("\n")
  const sendBacks = target === "rules" ? recentSendBacks(board) : ""
  const fields: Record<string, unknown> = { hidden: true, scanTarget: target }
  if (target === "context") fields.contextBaseVersion = contextVersion(boardDir).version
  const record = board.file({
    kind: "task",
    title: target === "rules" ? "Suggest rules from the repo" : "Suggest context updates from the repo",
    workflow,
    body: [`Target: ${target}`, template, "Rules:", ...rules.map((rule) => `${rule.id} [${rule.status}] ${rule.text}`), "Refused:", refused || "(none)", ...(target === "rules" ? ["Send-backs:", sendBacks || "(none)"] : [])].join("\n"),
    fields,
  }, "owner")
  return { id: record.id }
}

function cancelScan(board: Board, target: unknown, id: unknown): { id: string; status: "cancelled" } {
  if (target !== "rules" && target !== "context") throw new BoardError("invalid", "target is rules or context.", "Pass rules or context.")
  const workflow = target === "rules" ? "rule-scan" : "context-scan"
  const open = typeof id === "string" ? board.list().find((record) => record.id === id) : openScan(board, workflow)
  if (!open) throw new BoardError("not_found", "No scan is running.", "Start one first.")
  if (open.run.phase !== "done" && open.run.phase !== "cancelled" && open.run.phase !== "failed") board.cancel(open.id, "scan cancelled")
  return { id: open.id, status: "cancelled" }
}

