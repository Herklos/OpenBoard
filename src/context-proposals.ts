import { randomBytes } from "node:crypto"
import type { BoardEvent } from "./events.ts"
import { LIMITS, STAGES, applyContextSave, contextFieldValue } from "./context.ts"
import { Board, BoardError } from "./store.ts"

export const CONTEXT_FIELDS = ["pitch", "stage", "focus", "guidance"] as const
export type ContextField = (typeof CONTEXT_FIELDS)[number]
export const PROPOSAL_CAP = 5
const PROPOSAL_ID = /^cp-[0-9a-f]{8}$/
const OUTCOMES = new Set(["accepted", "dismissed", "superseded"])

export type ContextProposal = {
  id: string
  field: ContextField
  current: string
  proposed: string
  reason: string
  task?: string
  by: string
  at: string
}

function fieldOf(value: unknown): ContextField | undefined {
  return CONTEXT_FIELDS.find((field) => field === value)
}

export function pendingProposals(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[]): ContextProposal[] {
  const pending: ContextProposal[] = []
  for (const event of events) {
    if (event.type === "context_proposed") {
      const data = event.data
      const field = fieldOf(data.field)
      if (!field || typeof data.id !== "string" || !PROPOSAL_ID.test(data.id)) continue
      if (typeof data.current !== "string" || typeof data.proposed !== "string" || typeof data.reason !== "string" || typeof data.by !== "string") continue
      if (data.task !== undefined && typeof data.task !== "string") continue
      const row: ContextProposal = {
        id: data.id, field, current: data.current, proposed: data.proposed, reason: data.reason, by: data.by, at: event.ts,
        ...(typeof data.task === "string" ? { task: data.task } : {}),
      }
      const rest = pending.filter((item) => item.field !== field)
      rest.push(row)
      pending.length = 0
      pending.push(...rest)
    } else if (event.type === "context_proposal_resolved") {
      const id = event.data.id
      const outcome = event.data.outcome
      if (typeof id !== "string" || typeof outcome !== "string" || !OUTCOMES.has(outcome)) continue
      const at = pending.findIndex((item) => item.id === id)
      if (at >= 0) pending.splice(at, 1)
    }
  }
  return pending
}

export function refuseIfTooMany(count: number): void {
  if (count > PROPOSAL_CAP) throw new BoardError("too_many_proposals", "This board already has more than 5 pending context proposals.", "Ask the owner to accept or dismiss one.")
}

export function checkProposed(field: ContextField, value: string): void {
  if (field === "stage") {
    if (value !== "" && !(STAGES as readonly string[]).includes(value)) throw new BoardError("invalid", "invalid stage", "Use Idea, MVP, Live or Maintenance.")
    return
  }
  if (value.length > LIMITS[field]) throw new BoardError("too_large", `too_large ${field}`, "Shorten it.")
}

export function proposeContext(board: Board, boardDir: string, by: string, input: { field?: unknown; proposed?: unknown; reason?: unknown; task?: unknown }): { id: string; field: ContextField; state: "pending" } {
  const field = fieldOf(input.field)
  if (!field) throw new BoardError("invalid", "invalid field", "Use pitch, stage, focus or guidance.")
  if (typeof input.proposed !== "string") throw new BoardError("invalid", "invalid proposed", "Send a string.")
  checkProposed(field, input.proposed)
  if (typeof input.reason !== "string" || input.reason.trim().length < 1 || input.reason.trim().length > 300)
    throw new BoardError("invalid", "A reason is 1 to 300 characters.", "Shorten the reason.")
  const reason = input.reason.trim()
  let task: string | undefined
  if (input.task !== undefined) {
    if (typeof input.task !== "string" || !board.records().some((record) => record.id === input.task))
      throw new BoardError("unknown_task", "That task does not exist.", "Pass an existing record id.")
    task = input.task
  }
  const current = contextFieldValue(boardDir, field)
  if (input.proposed === current) throw new BoardError("no_change", "That is already the current value.", "Propose a different value.")
  const pending = pendingProposals(board.events)
  const replacing = pending.some((item) => item.field === field)
  refuseIfTooMany(pending.length + (replacing ? 0 : 1))
  const older = pending.find((item) => item.field === field)
  const id = `cp-${randomBytes(4).toString("hex")}`
  if (older) board.note("context_proposal_resolved", { id: older.id, outcome: "superseded" })
  board.note("context_proposed", { id, field, current, proposed: input.proposed, reason, ...(task ? { task } : {}), by })
  return { id, field, state: "pending" }
}

export function acceptProposal(board: Board, boardDir: string, id: string, value?: string): { id: string; field: ContextField; outcome: "accepted" } {
  const pending = pendingProposals(board.events).find((item) => item.id === id)
  if (!pending) throw new BoardError("not_found", "not_found", "That proposal is not pending.")
  const next = value === undefined ? pending.proposed : value
  if (typeof next !== "string") throw new BoardError("invalid", "invalid value", "Send a string.")
  checkProposed(pending.field, next)
  applyContextSave(boardDir, { [pending.field]: next })
  board.note("context_proposal_resolved", { id, outcome: "accepted", ...(value !== undefined ? { value } : {}) })
  return { id, field: pending.field, outcome: "accepted" }
}

export function dismissProposal(board: Board, id: string): { id: string; outcome: "dismissed" } {
  const pending = pendingProposals(board.events).find((item) => item.id === id)
  if (!pending) throw new BoardError("not_found", "not_found", "That proposal is not pending.")
  board.note("context_proposal_resolved", { id, outcome: "dismissed" })
  return { id, outcome: "dismissed" }
}

export function proposalRows(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[]) {
  return pendingProposals(events).map((item) => ({
    id: item.id,
    field: item.field,
    current: item.current,
    proposed: item.proposed,
    reason: item.reason,
    task: item.task ?? null,
    by: item.by,
    at: item.at,
  }))
}
