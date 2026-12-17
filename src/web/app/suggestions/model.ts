export type ThreadEntry = { by: string; at: string; text: string }

export type Sug = {
  id: string
  target: "rule" | "context" | "note"
  kind: string
  ref: string | null
  from: string | null
  to: string
  reason: string
  evidence?: string[]
  role?: string
  task?: string | null
  model?: string
  source?: string
  batch?: string | null
  at?: string
  baseVersion?: number
  status?: string
  revises?: string | null
  thread?: ThreadEntry[]
  flags?: string[]
  title?: string
  field?: string | null
  decided?: { note?: string; at?: string }
}

export type ScanView = {
  state?: "idle" | "queued" | "running" | "finished" | "nothing_new" | "error" | "cancelled" | "cancelling"
  role?: string | null
  model?: string | null
  startedAt?: string | null
  taskId?: string
  count?: number
  reason?: string
  finishedAt?: string | null
}

export const FIELD_LABEL: Record<string, string> = {
  pitch: "Pitch",
  stage: "Stage",
  focus: "Current focus",
  guidance: "Agent guidance",
  note: "Agent note",
}

export const FIELD_MAX: Record<string, number> = { pitch: 150, focus: 140, guidance: 4000, stage: 40, note: 2000, rule: 200 }

export function clock(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  const hh = String(date.getHours()).padStart(2, "0")
  const mm = String(date.getMinutes()).padStart(2, "0")
  if (date.toDateString() === now.toDateString()) return `${hh}:${mm}`
  return `${date.getDate()} ${date.toLocaleString("en", { month: "short" })}`
}

export function elapsed(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ""
  const start = Date.parse(iso)
  if (!Number.isFinite(start)) return ""
  const sec = Math.max(0, Math.floor((now - start) / 1000))
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`
}

export function fieldOf(row: Sug): string {
  return row.field || row.ref || ""
}

export function titleOf(row: Sug, nextRuleId?: string): string {
  if (row.target === "rule") {
    if (row.kind === "add") return nextRuleId || "New rule"
    return row.ref || "Rule"
  }
  return FIELD_LABEL[fieldOf(row)] ?? "Suggestion"
}

export function kindPill(row: Sug): string {
  if (row.target === "rule" && row.kind === "add") return "New rule"
  if (row.target === "rule" && row.kind === "change") return "Change"
  if (row.target === "rule" && row.kind === "decline") return "Decline"
  return "Suggested"
}

export function stale(row: Sug, version: number): boolean {
  return typeof row.baseVersion === "number" && row.baseVersion !== version
}

export function editLabel(row: Sug): string {
  if (row.target === "rule") return "Rule text"
  return FIELD_LABEL[fieldOf(row)] ?? "Text"
}

export function maxOf(row: Sug): number {
  if (row.target === "rule") return FIELD_MAX.rule!
  return FIELD_MAX[fieldOf(row)] ?? 2000
}

export function expectTarget(row: Sug): "rule" | "context" | "note" {
  return row.target
}
