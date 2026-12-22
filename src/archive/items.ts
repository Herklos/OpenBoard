import type { BoardEvent } from "../events.ts"
import { Board, BoardError } from "../store.ts"
import type { BoardRecord, State } from "../store/types.ts"

function cleanNote(raw: unknown): string | undefined | null {
  if (raw === undefined) return undefined
  if (typeof raw !== "string") return null
  const value = raw.replace(/\p{Cc}+/gu, " ").trim()
  return value || undefined
}

function cleanId(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const value = raw.trim()
  if (!value || /\p{Cc}/u.test(value)) return null
  return value
}

export function archiveActionFrom(action: string, raw: Record<string, unknown>): { action: string; args: Record<string, unknown> } | { error: string; message?: string; field?: string } | null {
  if (action !== "archive_card" && action !== "unarchive_card" && action !== "delete_card") return null
  const id = cleanId(raw.id)
  if (!id) return { error: "invalid", field: "id" }
  const note = cleanNote(raw.note)
  if (note === null) return { error: "invalid", field: "note" }
  if (note && note.length > Board.DECISION_NOTE_MAX)
    return { error: "too_large", message: `A note is at most ${Board.DECISION_NOTE_MAX} characters.` }
  if (action === "delete_card" && raw.confirm !== true)
    return { error: "confirm_required", message: "Permanent deletion requires explicit confirmation." }
  const args: Record<string, unknown> = { id }
  if (note) args.note = note
  if (action === "delete_card") args.confirm = true
  return { action, args }
}

export function applyArchiveAction(board: Board, action: string, args: Record<string, unknown>): Record<string, unknown> {
  const id = args.id
  if (typeof id !== "string" || !id) throw new BoardError("schema_invalid", "An id is required.", "Pass the record id.")
  const note = typeof args.note === "string" ? args.note : undefined
  if (action === "archive_card") {
    const rec = board.archive(id, note)
    return { id: rec.id, archivedAt: rec.archivedAt }
  }
  if (action === "unarchive_card") {
    const rec = board.unarchive(id, note)
    return { id: rec.id, archivedAt: null }
  }
  if (args.confirm !== true) throw new BoardError("confirm_required", "Permanent deletion requires explicit confirmation.")
  board.deleteRecord(id, note)
  return { id, deleted: true }
}

export function applyArchiveEvent(s: State, e: BoardEvent): boolean {
  const d = e.data as { id?: string }
  const id = d.id
  if (!id) return false
  if (e.type === "archived") {
    const r = s.records.get(id)
    if (!r) return true
    if (r.run.lease) s.sessions.delete(r.run.lease.session)
    r.run.lease = undefined
    r.archivedAt = e.ts
    return true
  }
  if (e.type === "unarchived") {
    const r = s.records.get(id)
    if (r) delete r.archivedAt
    return true
  }
  if (e.type === "deleted") {
    const r = s.records.get(id)
    if (r?.run.lease) s.sessions.delete(r.run.lease.session)
    for (const [sess, cardId] of [...s.sessions.entries()]) if (cardId === id) s.sessions.delete(sess)
    s.records.delete(id)
    s.history.delete(id)
    s.logged.delete(id)
    if (s.runner.resume) delete s.runner.resume[id]
    if (s.runner.worktrees) delete s.runner.worktrees[id]
    for (const other of s.records.values()) {
      if (other.links.some((l) => l.target === id)) other.links = other.links.filter((l) => l.target !== id)
      if (other.cites.includes(id)) other.cites = other.cites.filter((c) => c !== id)
      if (other.refs?.includes(id)) other.refs = other.refs.filter((ref) => ref !== id)
    }
    return true
  }
  return false
}

export function archivedCardSummary(record: BoardRecord, type: string) {
  return {
    id: record.id,
    type,
    title: record.title,
    stage: "archived",
    archivedAt: record.archivedAt,
    status: record.status,
    phase: record.run.phase,
    cost: null,
  }
}
