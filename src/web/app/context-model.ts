export const STAGES = ["Idea", "MVP", "Live", "Maintenance"] as const
export const LIMITS = { pitch: 150, focus: 140, guidance: 4000 } as const
export { readOnlyReason as READ_ONLY_REASON } from "../text.ts"

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function grouped(n: number): string {
  return n.toLocaleString("en-US")
}

export function countLabel(n: number, limit: number): string {
  return `${grouped(n)} / ${grouped(limit)}`
}

export function overLimitMessage(n: number, limit: number): string {
  return `${grouped(n)} of ${grouped(limit)} characters. Remove ${grouped(n - limit)} to save.`
}

export function contextEditPayload(baseVersion: number, fields: { pitch: string; stage: string; focus: string; guidance: string }) {
  return { action: "context_edit" as const, baseVersion, fields }
}

export const DRAFT_FIELDS = ["pitch", "stage", "focus", "guidance"] as const

export const DRAFT_LABELS: Record<(typeof DRAFT_FIELDS)[number], string> = {
  pitch: "Pitch",
  stage: "Stage",
  focus: "Current focus",
  guidance: "Agent guidance",
}

export function contextSaveFromDraft(draftId: string, baseVersion: number, fields: readonly string[], checked: ReadonlySet<string>) {
  const body: Record<string, { decision: "accepted" | "rejected" }> = {}
  for (const field of fields) body[field] = { decision: checked.has(field) ? "accepted" : "rejected" }
  return { action: "context_save" as const, draftId, baseVersion, fields: body }
}

export function saveFieldsLabel(n: number): string {
  return n === 1 ? "Save 1 field" : `Save ${n} fields`
}

export function contextProblemsOf(fields: { pitch: string; stage: string; focus: string; guidance: string }): string[] {
  const out: string[] = []
  if (fields.pitch.length > LIMITS.pitch) out.push("pitch")
  if (fields.stage && !(STAGES as readonly string[]).includes(fields.stage)) out.push("stage")
  if (fields.focus.length > LIMITS.focus) out.push("focus")
  if (fields.guidance.length > LIMITS.guidance) out.push("guidance")
  return out
}

export function savedLabel(iso: string | null, now: number): string {
  if (!iso) return "Saved"
  const ms = now - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 60_000) return "Saved just now"
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `Saved ${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Saved ${hours} h ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? "Saved 1 day ago" : `Saved ${days} days ago`
}

export function contextFooter(input: { problems: number; saving: boolean; empty: boolean; savedAt: string | null; now: number }): string {
  if (input.problems > 0) return `Fix ${input.problems} field${input.problems === 1 ? "" : "s"} to save`
  if (input.saving) return "Saving…"
  if (input.empty) return "Not saved yet"
  return savedLabel(input.savedAt, input.now)
}

export function noteDateLabel(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!match) return iso
  const month = MONTHS[Number(match[2]) - 1]
  if (!month) return iso
  return `${Number(match[3])} ${month}`
}

export function noteDeleteCopy(note: { title: string; author: string; date: string }): string {
  return `“${note.title}” by ${note.author}, ${noteDateLabel(note.date)}. Agents will no longer read it. This cannot be undone.`
}
