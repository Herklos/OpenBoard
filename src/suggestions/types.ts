export type SuggestionTarget = "rule" | "context" | "note"
export type SuggestionKind = "add" | "change" | "decline" | "set" | "replace_note"
export type SuggestionStatus = "pending" | "revising" | "approved" | "refused" | "superseded"
export type SuggestionFlag = "sent_back_citing_ref"
export type SuggestionSource = "session" | "scan" | "revise"

export type ThreadEntry = { by: "owner" | "agent"; at: string; text: string }
export type DecidedInfo = { by: "owner"; at: string; note?: string; finalText?: string; newId?: string }

export type SuggestionRecord = {
  id: string
  target: SuggestionTarget
  kind: SuggestionKind
  ref: string | null
  from: string | null
  to: string
  reason: string
  evidence: string[]
  role: string
  task: string | null
  session: string
  model: string
  source: SuggestionSource
  batch: string | null
  at: string
  baseVersion: number
  status: SuggestionStatus
  revises: string | null
  supersededBy: string | null
  thread: ThreadEntry[]
  decided?: DecidedInfo
  flags: SuggestionFlag[]
  reviseTask?: string
}

export type SuggestionSummary = { count: number; refs: string[]; oldest: string | null }

export type ToolMiss = {
  ok: false
  code: "duplicate" | "refused_before" | "limit" | "full" | "busy" | "unknown_rule" | "not_allowed" | "invalid"
  detail: string
  match?: { kind: "rule" | "suggestion" | "refused"; ref: string; text: string; reason?: string }
}
