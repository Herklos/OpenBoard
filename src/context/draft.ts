import { randomBytes } from "node:crypto"
import type { BoardEvent } from "../events.ts"
import { contextFieldValue, contextVersion, readContext } from "../context.ts"
import { checkSuggested, CONTEXT_FIELDS, taskFrom, type ContextField } from "../context-suggestions.ts"
import { recordUsage } from "../stats.ts"
import { Board, BoardError, type Actor, type BoardRecord } from "../store.ts"

export const SCAN_WORKFLOW = "context-scan"
export const SCAN_TITLE = "Draft the product context from the repo"
export const INSTALL_NEXT = "openboard domain install engineering --force"
const DRAFT_ID = /^dr-[0-9a-f]{8}$/
const OUTCOMES = new Set(["saved", "discarded", "superseded"])

export type DraftEvidence = { label: string; ref: string }
export type DraftField = { value: string; evidence: DraftEvidence[] }
export type ContextDraft = {
  id: string
  task: string
  baseVersion: number
  at: string
  fields: Partial<Record<ContextField, DraftField>>
}

export type DraftDecision = { decision: "accepted" | "rejected" | "edited"; value?: string }

function evidenceOf(value: unknown): DraftEvidence[] | undefined {
  if (!Array.isArray(value)) return
  const evidence: DraftEvidence[] = []
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return
    const row = item as Record<string, unknown>
    if (typeof row.label !== "string" || typeof row.ref !== "string") return
    const label = row.label.trim()
    const ref = row.ref.trim()
    if (!label || label.length > 200 || !ref || ref.length > 200) return
    evidence.push({ label, ref })
  }
  return evidence
}

function fieldOf(value: unknown): DraftField | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const row = value as Record<string, unknown>
  if (typeof row.value !== "string") return
  const evidence = evidenceOf(row.evidence)
  if (!evidence) return
  return { value: row.value, evidence }
}

function parseDraft(event: Pick<BoardEvent, "type" | "data" | "ts">): ContextDraft | undefined {
  const data = event.data
  if (typeof data.id !== "string" || !DRAFT_ID.test(data.id)) return
  if (typeof data.task !== "string" || !data.task) return
  if (typeof data.baseVersion !== "number" || !Number.isInteger(data.baseVersion) || data.baseVersion < 0) return
  if (!data.fields || typeof data.fields !== "object" || Array.isArray(data.fields)) return
  const source = data.fields as Record<string, unknown>
  const fields: ContextDraft["fields"] = {}
  for (const key of Object.keys(source)) {
    if (!CONTEXT_FIELDS.includes(key as ContextField)) return
    const parsed = fieldOf(source[key])
    if (!parsed) return
    fields[key as ContextField] = parsed
  }
  return { id: data.id, task: data.task, baseVersion: data.baseVersion, at: event.ts, fields }
}

export function pendingDraft(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[]): ContextDraft | undefined {
  let current: ContextDraft | undefined
  for (const event of events) {
    if (event.type === "context_drafted") {
      const parsed = parseDraft(event)
      if (parsed) current = parsed
    } else if (event.type === "context_draft_resolved") {
      const id = event.data.id
      const outcome = event.data.outcome
      if (current && id === current.id && typeof outcome === "string" && OUTCOMES.has(outcome)) current = undefined
    }
  }
  return current
}

export function contextEmpty(boardDir: string): boolean {
  const context = readContext(boardDir)
  return !context.pitch && !context.stage && !context.focus && !context.guidance
}

export function openScan(board: Board): BoardRecord | undefined {
  return board.list().find((record) => record.workflow === SCAN_WORKFLOW && record.run.phase !== "done" && record.run.phase !== "failed" && record.run.phase !== "cancelled")
}

export function refuseGenerate(board: Board, boardDir: string, mode: "fill" | "update", waiting: { id: string; action: string }[], exceptId?: string): void {
  if (!board.config.workflows[SCAN_WORKFLOW])
    throw new BoardError("no_workflow", "No workflow context-scan.", INSTALL_NEXT)
  if (mode === "fill" && !contextEmpty(boardDir))
    throw new BoardError("context_filled", "The context already has fields.", "use update")
  const open = openScan(board)
  if (open) throw new BoardError("scan_open", `Context scan ${open.id} is already open.`, "Wait for that task to finish.")
  const queued = waiting.find((item) => item.action === "context_generate" && item.id !== exceptId)
  if (queued) throw new BoardError("scan_open", `Context scan ${queued.id} is already queued.`, "Wait for that request.")
}

export function fileContextScan(board: Board, boardDir: string, mode: "fill" | "update", waiting: { id: string; action: string }[], exceptId?: string): BoardRecord {
  refuseGenerate(board, boardDir, mode, waiting, exceptId)
  const version = contextVersion(boardDir).version
  const template = board.config.workflows[SCAN_WORKFLOW]?.template ?? ""
  return board.file({
    kind: "task",
    title: SCAN_TITLE,
    workflow: SCAN_WORKFLOW,
    body: `Mode: ${mode}\nBase version: ${version}\n\n${template}`.trim(),
    fields: { contextMode: mode, contextBaseVersion: version },
  }, "owner")
}

export function draftContext(board: Board, boardDir: string, input: { fields?: unknown }, who: Pick<Actor, "session" | "card">): { id: string } {
  const held = taskFrom(board, who)
  if (!held) throw new BoardError("not_context_scan", "board_context_draft only runs inside a context-scan task.", "Claim the context-scan task first.")
  const record = board.get(held.id)
  if (record.workflow !== SCAN_WORKFLOW)
    throw new BoardError("not_context_scan", "board_context_draft only runs inside a context-scan task.", "Use it on the task filed by context generate.")
  if (!input.fields || typeof input.fields !== "object" || Array.isArray(input.fields))
    throw new BoardError("invalid", "fields is required.", "Send one object of field proposals.")
  const mode = record.fields.contextMode === "fill" ? "fill" : "update"
  const recorded = record.fields.contextBaseVersion
  const baseVersion = typeof recorded === "number" && Number.isInteger(recorded) && recorded >= 0 ? recorded : contextVersion(boardDir).version
  const source = input.fields as Record<string, unknown>
  const fields: ContextDraft["fields"] = {}
  for (const key of Object.keys(source)) {
    if (!CONTEXT_FIELDS.includes(key as ContextField)) throw new BoardError("invalid", "invalid field", "Use pitch, stage, focus or guidance.")
    const parsed = fieldOf(source[key])
    if (!parsed) throw new BoardError("invalid", `invalid ${key}`, "Send {value, evidence:[{label, ref}]}.")
    const field = key as ContextField
    checkSuggested(field, parsed.value)
    const current = contextFieldValue(boardDir, field)
    if (parsed.value === current) continue
    if (mode === "fill" && current !== "") continue
    fields[field] = parsed
  }
  const pending = pendingDraft(board.events)
  if (pending) board.note("context_draft_resolved", { id: pending.id, outcome: "superseded" })
  const id = `dr-${randomBytes(4).toString("hex")}`
  board.note("context_drafted", { id, task: record.id, baseVersion, fields })
  return { id }
}

export function saveContextDraft(board: Board, boardDir: string, args: { draftId?: unknown; baseVersion?: unknown; fields?: unknown }, apply: (fields: Record<string, string>, savedBy: string) => void): { saved: true; id?: string } {
  const base = args.baseVersion
  if (typeof base !== "number" || !Number.isInteger(base)) throw new BoardError("invalid", "baseVersion is required.", "Reload and send the current version.")
  if (contextVersion(boardDir).version !== base) throw new BoardError("context_stale", "Context changed since you loaded it.", "reload")
  const draftId = typeof args.draftId === "string" ? args.draftId : undefined
  const pending = draftId ? pendingDraft(board.events) : undefined
  if (draftId && (!pending || pending.id !== draftId)) throw new BoardError("unknown_draft", "That draft is not pending.", "Reload the draft.")
  if (!args.fields || typeof args.fields !== "object" || Array.isArray(args.fields))
    throw new BoardError("invalid", "fields is required.", "Send a decision for each field.")
  const source = args.fields as Record<string, unknown>
  const write: Record<string, string> = {}
  for (const key of Object.keys(source)) {
    if (!CONTEXT_FIELDS.includes(key as ContextField)) throw new BoardError("invalid", "invalid field", "Use pitch, stage, focus or guidance.")
    const row = source[key]
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new BoardError("invalid", `invalid ${key}`, "Send a decision.")
    const decision = (row as { decision?: unknown }).decision
    const value = (row as { value?: unknown }).value
    const field = key as ContextField
    if (decision === "rejected") continue
    if (decision === "accepted") {
      const drafted = pending?.fields[field]?.value
      if (typeof drafted === "string") write[field] = drafted
      else if (!draftId && typeof value === "string") {
        checkSuggested(field, value)
        write[field] = value
      } else throw new BoardError("invalid", `accepted ${key} needs a draft value.`, "Accept a field that is in the draft.")
      continue
    }
    if (decision === "edited") {
      if (typeof value !== "string") throw new BoardError("invalid", `edited ${key} needs a value.`, "Send the edited value.")
      checkSuggested(field, value)
      write[field] = value
      continue
    }
    throw new BoardError("invalid", `invalid decision for ${key}`, "Use accepted, rejected or edited.")
  }
  if (!Object.keys(write).length) throw new BoardError("nothing_to_save", "Nothing was accepted.", "Accept or edit at least one field.")
  apply(write, draftId ? `draft ${draftId}` : "you")
  if (draftId) board.note("context_draft_resolved", { id: draftId, outcome: "saved" })
  return { saved: true, ...(draftId ? { id: draftId } : {}) }
}

export function discardContextDraft(board: Board, id: string): { id: string; outcome: "discarded" } {
  const pending = pendingDraft(board.events)
  if (!pending || pending.id !== id) throw new BoardError("unknown_draft", "That draft is not pending.", "Reload the draft.")
  board.note("context_draft_resolved", { id, outcome: "discarded" })
  return { id, outcome: "discarded" }
}

type RunView = { agent: string | null; model: string | null; startedAt: string | null; costUsd: number | null; sources: string[] }

function runOf(board: Board, taskId: string, sources: string[]): RunView {
  let agent: string | null = null
  let model: string | null = null
  let startedAt: string | null = null
  for (const event of board.events) {
    if (event.type !== "claimed" || event.data.id !== taskId) continue
    if (!startedAt) startedAt = event.ts
    const lease = event.data.lease
    if (lease && typeof lease === "object" && !Array.isArray(lease)) {
      const row = lease as Record<string, unknown>
      if (typeof row.agent === "string") agent = row.agent
      else if (typeof row.role === "string") agent = row.role
      if (typeof row.model === "string") model = row.model
    }
  }
  const cost = recordUsage(board.events).get(taskId)?.cost_usd
  return { agent, model, startedAt, costUsd: typeof cost === "number" ? cost : null, sources }
}

function sourcesOf(fields: ContextDraft["fields"]): string[] {
  const labels: string[] = []
  for (const field of CONTEXT_FIELDS) {
    for (const item of fields[field]?.evidence ?? []) {
      if (!labels.includes(item.label)) labels.push(item.label)
    }
  }
  return labels
}

export function contextDraftView(board: Board, boardDir: string): null | {
  id: string
  status: "generating" | "ready"
  baseVersion: number
  stale: boolean
  run: RunView
  fields: Partial<Record<ContextField, { value: string; current: string; evidence: DraftEvidence[] }>>
} {
  const version = contextVersion(boardDir).version
  const pending = pendingDraft(board.events)
  if (!pending) {
    const open = openScan(board)
    if (!open) return null
    const recorded = open.fields.contextBaseVersion
    const baseVersion = typeof recorded === "number" && Number.isInteger(recorded) && recorded >= 0 ? recorded : version
    return {
      id: open.id,
      status: "generating",
      baseVersion,
      stale: version !== baseVersion,
      run: runOf(board, open.id, []),
      fields: {},
    }
  }
  const fields: Partial<Record<ContextField, { value: string; current: string; evidence: DraftEvidence[] }>> = {}
  for (const field of CONTEXT_FIELDS) {
    const row = pending.fields[field]
    if (!row) continue
    fields[field] = { value: row.value, current: contextFieldValue(boardDir, field), evidence: row.evidence }
  }
  return {
    id: pending.id,
    status: "ready",
    baseVersion: pending.baseVersion,
    stale: version !== pending.baseVersion,
    run: runOf(board, pending.task, sourcesOf(pending.fields)),
    fields,
  }
}

export function contextDraftNeed(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[]): { id: string; count: number } | undefined {
  const pending = pendingDraft(events)
  if (!pending) return
  return { id: pending.id, count: CONTEXT_FIELDS.filter((field) => pending.fields[field]).length }
}
