export const STAGES = ["Idea", "MVP", "Live", "Maintenance"] as const
export const LIMITS = { pitch: 150, focus: 140, guidance: 4000 } as const
export const DRAFT_FIELDS = ["pitch", "stage", "focus", "guidance"] as const
export const DRAFT_LABELS: Record<(typeof DRAFT_FIELDS)[number], string> = {
  pitch: "Pitch",
  stage: "Stage",
  focus: "Current focus",
  guidance: "Agent guidance",
}

export type ContextFields = { pitch: string; stage: string; focus: string; guidance: string }
export type ContextDraftField = { value: string; current: string; evidence: { label: string; ref: string }[] }
export type ContextDraft = {
  id: string
  status: "generating" | "ready"
  baseVersion: number
  stale: boolean
  run: { agent: string | null; model: string | null; startedAt: string | null; costUsd: number | null; sources: string[] }
  fields: Partial<Record<(typeof DRAFT_FIELDS)[number], ContextDraftField>>
}
export type ContextStale = null | { reason: string }
export type ContextScan = { state?: string; role?: string | null; model?: string | null; startedAt?: string | null; finishedAt?: string | null; count?: number; reason?: string; taskId?: string | null }
export type ContextExtra = {
  draft?: ContextDraft | null
  stale?: ContextStale
  scan?: ContextScan
  otherScanBusy?: boolean
  updatedAt?: string | null
}

function grouped(n: number): string {
  return n.toLocaleString("en-US")
}

export function countLabel(n: number, limit: number): string {
  return `${grouped(n)} / ${grouped(limit)}`
}

export function overLimitMessage(n: number, limit: number): string {
  return `${grouped(n)} of ${grouped(limit)} characters. Remove ${grouped(n - limit)} to save.`
}

export function contextProblemsOf(fields: ContextFields): string[] {
  const out: string[] = []
  if (fields.pitch.length > LIMITS.pitch) out.push("pitch")
  if (fields.stage && !(STAGES as readonly string[]).includes(fields.stage)) out.push("stage")
  if (fields.focus.length > LIMITS.focus) out.push("focus")
  if (fields.guidance.length > LIMITS.guidance) out.push("guidance")
  return out
}

export function contextFooter(input: { problems: number; saving: boolean; empty: boolean; savedAt: string | null; now: number }): string {
  if (input.problems > 0) return `Fix ${input.problems} field${input.problems === 1 ? "" : "s"} to save`
  if (input.saving) return "Saving…"
  if (input.empty) return "Not saved yet"
  return savedLabel(input.savedAt, input.now)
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

export function saveFieldsLabel(n: number): string {
  return n === 1 ? "Save 1 field" : `Save ${n} fields`
}

export function contextSaveFromDraft(draftId: string, baseVersion: number, fields: readonly string[], checked: ReadonlySet<string>) {
  const body: Record<string, { decision: "accepted" | "rejected" }> = {}
  for (const field of fields) body[field] = { decision: checked.has(field) ? "accepted" : "rejected" }
  return { action: "context_save" as const, draftId, baseVersion, fields: body }
}

export function contextEditPayload(baseVersion: number, fields: ContextFields) {
  return { action: "context_edit" as const, baseVersion, fields }
}

export function textOf(value: string | null | undefined): string {
  return typeof value === "string" ? value : ""
}

export function fieldsMatch(body: { pitch?: string | null; stage?: string | null; focus?: string | null; guidance?: string | null }, sent: ContextFields): boolean {
  return textOf(body.pitch) === sent.pitch && textOf(body.stage) === sent.stage && textOf(body.focus) === sent.focus && textOf(body.guidance) === sent.guidance
}

const TERMINAL_SCAN = new Set(["finished", "nothing_new", "error", "cancelled"])

/** While a new scan was asked for, treat idle/terminal server state as queued so the UI disables immediately. */
export function effectiveScanOf(scan: ContextScan | undefined, asked: boolean): ContextScan {
  const state = scan?.state || "idle"
  if (asked && (state === "idle" || !scan?.state || TERMINAL_SCAN.has(state))) {
    return { ...(scan ?? {}), state: "queued" }
  }
  return scan ?? { state: "idle" }
}

export function scanStatusLine(scan: ContextScan, now: number): string {
  const state = scan.state || "idle"
  if (state === "queued") return "Waiting for a free agent"
  if (state === "running") {
    const run = [scan.role, scan.model].filter(Boolean).join(" · ")
    return run ? `Reading the repo · ${run}` : "Reading the repo"
  }
  if (state === "error") return `Couldn't generate: ${scan.reason || "the agent stopped before finishing"}.`
  return ""
}

function clockish(iso: string | null | undefined): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

export function ruleScanStatus(scan: ContextScan, otherBusy: boolean): { text: string; tone?: string } {
  return scanStatusOf("rules", scan, otherBusy)
}

export function contextScanStatus(scan: ContextScan, otherBusy: boolean): { text: string; tone?: string } {
  return scanStatusOf("context", scan, otherBusy)
}

function scanStatusOf(target: "rules" | "context", scan: ContextScan, otherBusy: boolean): { text: string; tone?: string } {
  const state = scan.state || "idle"
  if (otherBusy && (state === "idle" || !scan.state)) {
    return { text: target === "rules" ? "Waiting for the context scan to finish" : "Waiting for the rules scan to finish" }
  }
  if (state === "queued") return { text: "Waiting for a free agent" }
  if (state === "cancelling") return { text: "Cancelling the scan" }
  if (state === "running") {
    const run = [scan.role, scan.model].filter(Boolean).join(" · ")
    const line = target === "rules" ? "Reading the repo and recent send-backs" : "Reading the repo"
    return { text: run ? `${line} · ${run}` : line, tone: "live" }
  }
  const when = clockish(scan.finishedAt || scan.startedAt)
  if (state === "finished") {
    const n = scan.count ?? 0
    const place = target === "rules" ? "below" : "above"
    return { text: n === 1 ? `1 new suggestion ${place} · ${when}` : `${n} new suggestions ${place} · ${when}`, tone: "accent" }
  }
  if (state === "nothing_new") {
    return { text: target === "rules" ? `No new rules to suggest · ${when}` : `Context matches the repo · ${when}`, tone: "ok" }
  }
  if (state === "error") return { text: `Couldn't generate: ${scan.reason || "the agent stopped before finishing"}.`, tone: "danger" }
  if (state === "cancelled") return { text: `Cancelled · ${when}` }
  return { text: "" }
}
