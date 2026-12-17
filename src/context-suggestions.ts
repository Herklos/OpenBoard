import { randomBytes } from "node:crypto"
import type { BoardEvent } from "./events.ts"
import { LIMITS, STAGES, addAgentNote, applyContextSave, contextFieldValue, contextVersion, deleteAgentNote, readNotes } from "./context.ts"
import { Board, BoardError, type Actor } from "./store.ts"

export const CONTEXT_FIELDS = ["pitch", "stage", "focus", "guidance"] as const
export type ContextField = (typeof CONTEXT_FIELDS)[number]
export type SuggestionField = ContextField | "note"
const SUGGESTION_ID = /^sg-[0-9a-f]{8}$/
const OUTCOMES = new Set(["approved", "dismissed", "superseded"])

export type SuggestionTask = { id: string; title: string }
export type ContextSuggestion = {
  id: string
  field: SuggestionField
  from: string
  to: string
  reason: string
  task?: SuggestionTask
  role: string
  at: string
  baseVersion: number
  title?: string
}

function fieldOf(value: unknown): ContextField | undefined {
  return CONTEXT_FIELDS.find((field) => field === value)
}

function suggestionField(value: unknown): SuggestionField | undefined {
  if (value === "note") return "note"
  return fieldOf(value)
}

function taskOf(value: unknown): SuggestionTask | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const row = value as Record<string, unknown>
  if (typeof row.id !== "string" || typeof row.title !== "string") return
  return { id: row.id, title: row.title }
}

function parseSuggested(event: Pick<BoardEvent, "data" | "ts">): ContextSuggestion | undefined {
  const data = event.data
  const field = suggestionField(data.field)
  if (!field || typeof data.id !== "string" || !SUGGESTION_ID.test(data.id)) return
  if (typeof data.from !== "string" || typeof data.to !== "string" || typeof data.reason !== "string" || typeof data.role !== "string") return
  if (typeof data.baseVersion !== "number" || !Number.isInteger(data.baseVersion)) return
  if (data.task !== undefined && !taskOf(data.task)) return
  if (data.title !== undefined && typeof data.title !== "string") return
  return {
    id: data.id, field, from: data.from, to: data.to, reason: data.reason, role: data.role, at: event.ts, baseVersion: data.baseVersion,
    ...(taskOf(data.task) ? { task: taskOf(data.task) } : {}),
    ...(typeof data.title === "string" ? { title: data.title } : {}),
  }
}

type SuggestionSlot = { row: ContextSuggestion; state: "pending" | "refused" | "closed" }

export function pendingSuggestions(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[]): ContextSuggestion[] {
  const slots = new Map<string, SuggestionSlot>()
  const order: string[] = []
  const remember = (row: ContextSuggestion) => {
    if (!slots.has(row.id)) order.push(row.id)
    for (const slot of slots.values()) {
      if (slot.state === "pending" && slot.row.field === row.field && slot.row.id !== row.id) slot.state = "closed"
    }
    slots.set(row.id, { row, state: "pending" })
  }
  for (const event of events) {
    if (event.type === "context_suggested") {
      const row = parseSuggested(event)
      if (row) remember(row)
      continue
    }
    const id = event.data.id
    if (typeof id !== "string") continue
    const slot = slots.get(id)
    if (!slot) continue
    if (event.type === "context_suggestion_resolved") {
      const outcome = event.data.outcome
      if (typeof outcome !== "string" || !OUTCOMES.has(outcome)) continue
      slot.state = outcome === "dismissed" ? "refused" : "closed"
    } else if (event.type === "suggestion.refused") {
      slot.state = "refused"
    } else if (event.type === "suggestion.approved" || event.type === "suggestion.superseded") {
      slot.state = "closed"
    } else if (event.type === "suggestion.restored" && slot.state === "refused") {
      for (const other of slots.values()) {
        if (other.state === "pending" && other.row.field === slot.row.field && other.row.id !== slot.row.id) other.state = "closed"
      }
      slot.state = "pending"
    }
  }
  return order.flatMap((id) => {
    const slot = slots.get(id)
    return slot?.state === "pending" ? [slot.row] : []
  })
}

export function checkSuggested(field: ContextField, value: string): void {
  if (field === "stage") {
    if (value !== "" && !(STAGES as readonly string[]).includes(value)) throw new BoardError("invalid", "invalid stage", "Use Idea, MVP, Live or Maintenance.")
    return
  }
  if (value.length > LIMITS[field]) throw new BoardError("too_large", `too_large ${field}`, "Shorten it.")
}

export function taskFrom(board: Board, who: Pick<Actor, "session" | "card">): SuggestionTask | undefined {
  const id = who.card || board.heldBy(who.session)
  if (!id) return
  try {
    const record = board.get(id)
    return { id: record.id, title: record.title }
  } catch { return }
}

function currentOf(boardDir: string, field: SuggestionField): string {
  if (field === "note") return readNotes(boardDir)[0]?.text ?? ""
  return contextFieldValue(boardDir, field)
}

export function suggestContext(board: Board, boardDir: string, role: string, input: { field?: unknown; value?: unknown; reason?: unknown; evidence?: unknown; revises?: unknown; source?: unknown; batch?: unknown; session?: unknown; model?: unknown; thread?: unknown }, who: Pick<Actor, "session" | "card"> = { session: "" }): { id: string; field: ContextField; state: "pending" } {
  const field = fieldOf(input.field)
  if (!field) throw new BoardError("invalid", "invalid field", "Use pitch, stage, focus or guidance.")
  if (typeof input.value !== "string") throw new BoardError("invalid", "invalid value", "Send a string.")
  checkSuggested(field, input.value)
  if (typeof input.reason !== "string" || input.reason.trim().length < 1 || input.reason.trim().length > 300)
    throw new BoardError("invalid", "A reason is 1 to 300 characters.", "Shorten the reason.")
  const reason = input.reason.trim()
  const current = contextFieldValue(boardDir, field)
  if (input.value === current) throw new BoardError("no_change", "That is already the current value.", "Suggest a different value.")
  const task = taskFrom(board, who)
  const id = writeSuggestion(board, boardDir, {
    field, from: current, to: input.value, reason, role, ...(task ? { task } : {}),
    ...(Array.isArray(input.evidence) ? { evidence: input.evidence } : {}),
    ...(typeof input.revises === "string" ? { revises: input.revises } : {}),
    ...(input.source === "scan" || input.source === "revise" || input.source === "session" ? { source: input.source } : {}),
    ...(input.batch === null || typeof input.batch === "string" ? { batch: input.batch } : {}),
    ...(typeof input.session === "string" ? { session: input.session } : {}),
    ...(typeof input.model === "string" ? { model: input.model } : {}),
    ...(Array.isArray(input.thread) ? { thread: input.thread } : {}),
  })
  return { id, field, state: "pending" }
}

export function suggestNote(board: Board, boardDir: string, role: string, title: string, text: string, who: Pick<Actor, "session" | "card"> = { session: "" }): { id: string; field: "note"; state: "pending" } {
  const notes = readNotes(boardDir)
  const oldest = notes[0]
  if (!oldest) throw new BoardError("invalid", "There is no note to replace.", "Add a note.")
  const task = taskFrom(board, who)
  const id = writeSuggestion(board, boardDir, {
    field: "note", from: oldest.text, to: text, reason: "The board already has 5 notes.", role, title,
    ...(task ? { task } : {}),
  })
  return { id, field: "note", state: "pending" }
}

function writeSuggestion(board: Board, boardDir: string, row: { field: SuggestionField; from: string; to: string; reason: string; role: string; title?: string; task?: SuggestionTask; evidence?: unknown; revises?: string; source?: string; batch?: string | null; session?: string; model?: string; thread?: unknown }): string {
  const pending = pendingSuggestions(board.events)
  const older = pending.find((item) => item.field === row.field)
  const id = `sg-${randomBytes(4).toString("hex")}`
  if (older) board.note("context_suggestion_resolved", { id: older.id, outcome: "superseded" })
  board.note("context_suggested", {
    id, field: row.field, from: row.from, to: row.to, reason: row.reason, role: row.role, baseVersion: contextVersion(boardDir).version,
    ...(row.task ? { task: row.task } : {}),
    ...(row.title ? { title: row.title } : {}),
    ...(row.evidence ? { evidence: row.evidence } : {}),
    ...(row.revises ? { revises: row.revises } : {}),
    ...(row.source ? { source: row.source } : {}),
    ...(row.batch !== undefined ? { batch: row.batch } : {}),
    ...(row.session ? { session: row.session } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.thread ? { thread: row.thread } : {}),
  })
  return id
}

export function approveSuggestion(board: Board, boardDir: string, id: string, finalText?: string): { id: string; field: SuggestionField; outcome: "approved" } {
  const pending = pendingSuggestions(board.events).find((item) => item.id === id)
  if (!pending) throw new BoardError("unknown_suggestion", "That suggestion is not pending.", "Reload the list.")
  const next = finalText ?? pending.to
  if (pending.field === "note") {
    const oldest = readNotes(boardDir)[0]
    if (oldest) deleteAgentNote(boardDir, oldest.id)
    addAgentNote(boardDir, pending.role, pending.title || "Note", next)
    applyContextSave(boardDir, {}, `suggestion ${id}`)
  } else {
    checkSuggested(pending.field, next)
    applyContextSave(boardDir, { [pending.field]: next }, `suggestion ${id}`)
  }
  board.note("context_suggestion_resolved", { id, outcome: "approved" })
  return { id, field: pending.field, outcome: "approved" }
}

export function dismissSuggestion(board: Board, id: string): { id: string; outcome: "dismissed" } {
  const pending = pendingSuggestions(board.events).find((item) => item.id === id)
  if (!pending) throw new BoardError("unknown_suggestion", "That suggestion is not pending.", "Reload the list.")
  board.note("context_suggestion_resolved", { id, outcome: "dismissed" })
  return { id, outcome: "dismissed" }
}

export function suggestionRows(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[], boardDir?: string) {
  return pendingSuggestions(events).map((item) => ({
    id: item.id,
    field: item.field,
    from: boardDir ? currentOf(boardDir, item.field) : item.from,
    to: item.to,
    reason: item.reason,
    task: item.task ?? null,
    role: item.role,
    at: item.at,
    baseVersion: item.baseVersion,
  }))
}
