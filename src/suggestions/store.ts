import type { BoardEvent } from "../events.ts"
import type { Board } from "../store.ts"
import type { SuggestionKind, SuggestionRecord, SuggestionSource, SuggestionStatus, SuggestionSummary, SuggestionTarget, ThreadEntry } from "./types.ts"

const DAY = 24 * 60 * 60 * 1000
const RULE_ID = /^[A-Z][A-Z0-9]{0,15}$/

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function targetOf(value: unknown): SuggestionTarget | undefined {
  return value === "rule" || value === "context" || value === "note" ? value : undefined
}

function kindOf(value: unknown): SuggestionKind | undefined {
  return value === "add" || value === "change" || value === "decline" || value === "set" || value === "replace_note" ? value : undefined
}

function sourceOf(value: unknown): SuggestionSource {
  return value === "scan" || value === "revise" ? value : "session"
}

function blank(id: string, at: string): SuggestionRecord {
  return {
    id, target: "rule", kind: "add", ref: null, from: null, to: "", reason: "", evidence: [], role: "", task: null,
    session: "", model: "", source: "session", batch: null, at, baseVersion: 0, status: "pending", revises: null,
    supersededBy: null, thread: [], flags: [],
  }
}

function fill(row: SuggestionRecord, data: Record<string, unknown>, at: string): void {
  const target = targetOf(data.target)
  const kind = kindOf(data.kind)
  if (target) row.target = target
  if (kind) row.kind = kind
  if (data.ref === null || typeof data.ref === "string") row.ref = data.ref
  if (data.from === null || typeof data.from === "string") row.from = data.from
  if (typeof data.to === "string") row.to = data.to
  if (typeof data.reason === "string") row.reason = data.reason
  if (Array.isArray(data.evidence)) row.evidence = data.evidence.filter((item): item is string => typeof item === "string").slice(0, 3)
  if (typeof data.role === "string") row.role = data.role
  if (typeof data.task === "string") row.task = data.task
  if (typeof data.session === "string") row.session = data.session
  if (typeof data.model === "string") row.model = data.model
  if (data.source !== undefined) row.source = sourceOf(data.source)
  if (data.batch === null || typeof data.batch === "string") row.batch = data.batch
  if (typeof data.baseVersion === "number") row.baseVersion = data.baseVersion
  if (data.revises === null || typeof data.revises === "string") row.revises = data.revises
  if (Array.isArray(data.thread)) {
    row.thread = data.thread.flatMap((item) => {
      if (!item || typeof item !== "object") return []
      const entry = item as Record<string, unknown>
      if ((entry.by !== "owner" && entry.by !== "agent") || typeof entry.at !== "string" || typeof entry.text !== "string") return []
      return [{ by: entry.by, at: entry.at, text: entry.text }]
    })
  }
  row.at = at
}

function legacyField(data: Record<string, unknown>): { target: SuggestionTarget; kind: SuggestionKind; ref: string } | undefined {
  const field = data.field
  if (field === "note") return { target: "note", kind: "replace_note", ref: "note" }
  if (field === "pitch" || field === "stage" || field === "focus" || field === "guidance") return { target: "context", kind: "set", ref: field }
}

function cites(events: readonly Pick<BoardEvent, "type" | "data">[], card: string | null, ref: string | null): boolean {
  if (!card || !ref || !RULE_ID.test(ref)) return false
  const word = new RegExp(`\\b${ref}\\b`)
  return events.some((event) => {
    if (event.data.id !== card) return false
    if (event.type === "requeued" && typeof event.data.note === "string" && word.test(event.data.note)) return true
    return (event.type === "held" || event.type === "advanced") && event.data.rule === ref
  })
}

function failRevise(row: SuggestionRecord, at: string): void {
  row.status = "pending"
  row.thread = [...row.thread, { by: "agent", at, text: "Couldn't revise this suggestion." }]
  row.reviseTask = undefined
}

export function projectSuggestions(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[], board?: Board): SuggestionRecord[] {
  const rows = new Map<string, SuggestionRecord>()
  const touch = (id: string, at: string) => {
    const row = rows.get(id) ?? blank(id, at)
    rows.set(id, row)
    return row
  }
  for (const event of events) {
    const data = event.data
    const id = text(data.id)
    if (event.type === "context_suggested") {
      const legacy = legacyField(data)
      if (!id || !legacy || typeof data.to !== "string" || typeof data.reason !== "string") continue
      const row = touch(id, event.ts)
      fill(row, {
        target: legacy.target, kind: legacy.kind, ref: legacy.ref, from: typeof data.from === "string" ? data.from : "",
        to: data.to, reason: data.reason, role: data.role, baseVersion: data.baseVersion, evidence: data.evidence,
        source: data.source, batch: data.batch, revises: data.revises, session: data.session, model: data.model,
        task: data.task && typeof data.task === "object" ? (data.task as { id?: unknown }).id : data.task,
        ...(Array.isArray(data.thread) ? { thread: data.thread } : {}),
      }, event.ts)
      row.status = "pending"
      continue
    }
    if (event.type === "context_suggestion_resolved" && id) {
      const row = rows.get(id)
      if (!row) continue
      if (data.outcome === "approved") row.status = "approved"
      else if (data.outcome === "dismissed") row.status = "refused"
      else if (data.outcome === "superseded") row.status = "superseded"
      continue
    }
    if (!id) continue
    if (event.type === "suggestion.created") {
      const row = touch(id, event.ts)
      fill(row, data, event.ts)
      row.status = "pending"
    } else if (event.type === "suggestion.noted") {
      const row = rows.get(id)
      if (!row) continue
      const note = text(data.text) ?? ""
      row.thread = [...row.thread, { by: "owner", at: event.ts, text: note }]
      row.status = "revising"
      if (typeof data.task === "string") row.reviseTask = data.task
    } else if (event.type === "suggestion.revise_cancelled") {
      const row = rows.get(id)
      if (!row) continue
      row.status = "pending"
      row.reviseTask = undefined
    } else if (event.type === "suggestion.superseded") {
      const row = rows.get(id)
      if (!row) continue
      row.status = "superseded"
      if (typeof data.by === "string") row.supersededBy = data.by
    } else if (event.type === "suggestion.approved") {
      const row = touch(id, event.ts)
      fill(row, data, row.at)
      row.status = "approved"
      row.decided = { by: "owner", at: event.ts, ...(text(data.note) ? { note: text(data.note) } : {}), ...(text(data.finalText) ? { finalText: text(data.finalText) } : {}), ...(text(data.newId) ? { newId: text(data.newId) } : {}) }
    } else if (event.type === "suggestion.refused") {
      const row = touch(id, event.ts)
      fill(row, data, row.at)
      row.status = "refused"
      row.decided = { by: "owner", at: event.ts, ...(text(data.note) ? { note: text(data.note) } : {}) }
    } else if (event.type === "suggestion.restored") {
      const row = rows.get(id)
      if (!row) continue
      row.status = "pending"
      row.decided = undefined
    }
  }
  const list = [...rows.values()]
  if (board) {
    for (const row of list) {
      if (row.status !== "revising" || !row.reviseTask) continue
      let phase = ""
      try { phase = board.get(row.reviseTask).run.phase } catch { phase = "" }
      const followed = list.some((other) => other.revises === row.id && other.at >= row.at)
      if (!followed && (phase === "failed" || phase === "cancelled" || phase === "done")) failRevise(row, row.at)
    }
  }
  for (const row of list) {
    row.flags = row.target === "rule" && row.kind === "change" && cites(events, row.task, row.ref) ? ["sent_back_citing_ref"] : []
  }
  return list
}

export function activeSuggestions(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[], board?: Board): SuggestionRecord[] {
  return projectSuggestions(events, board).filter((row) => row.status === "pending" || row.status === "revising")
}

export function suggestionSummary(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[]): SuggestionSummary {
  const pending = projectSuggestions(events).filter((row) => row.status === "pending" || row.status === "revising")
  const refs = pending.map((row) => row.ref).filter((ref): ref is string => !!ref)
  const oldest = pending.reduce<string | null>((at, row) => at === null || row.at < at ? row.at : at, null)
  return { count: pending.length, refs, oldest }
}

export function recentRefusals(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[], now = Date.now()): SuggestionRecord[] {
  return projectSuggestions(events).filter((row) => row.status === "refused" && row.decided && Date.parse(row.decided.at) >= now - 90 * DAY)
}

export function nextSuggestionId(events: readonly Pick<BoardEvent, "type" | "data">[]): string {
  let next = 1
  for (const event of events) {
    const id = event.data.id
    const match = typeof id === "string" ? /^S-(\d+)$/.exec(id) : undefined
    if (match) next = Math.max(next, Number(match[1]) + 1)
  }
  return `S-${String(next).padStart(4, "0")}`
}

export type { ThreadEntry, SuggestionStatus }
