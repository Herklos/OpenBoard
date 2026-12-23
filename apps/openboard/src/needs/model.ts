import { ApiError, type Inbox, type InboxItem, type NeedItem, type NeedOption, type NeedsView, type SettledRow, type Snapshot } from "@openboard/api"

export type NeedSection = "stuck" | "approval" | "blocked" | "question"
export type ActionBody = Record<string, unknown>
export type NeedAction = {
  verb: "approve" | "reject" | "choose" | "requeue" | "resume" | "cancel" | "navigate"
  label: string
  needsNote: boolean
  optionalNote?: boolean
  option?: string
  channel?: "pause"
  route?: string
}
export type NeedFilter = { id: string; label: string; count: number }
export type RefusedItem = { id: string; action: string; target: string; message: string; next: string; code: string; path: string; ageMs: number }

const SECTION_LABEL: Record<NeedSection, string> = { stuck: "Stuck now", approval: "Approvals", blocked: "Blocked", question: "Questions" }
const SECTION_ORDER: NeedSection[] = ["stuck", "approval", "blocked", "question"]
const PROVIDERS: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic", google: "Google", xai: "xAI" }

export function classifyNeedSection(item: NeedItem): NeedSection {
  const parked = item.parked, id = String(item.id ?? "")
  if (/^(runner|provider|login|breaker):/.test(id) || (parked && typeof parked === "object" && parked.reason === "loop_guard")) return "stuck"
  if (item.gate === true) return "approval"
  if (item.seen && item.seen.phase !== "held" && item.requeueable === true) return "question"
  if (item.requeueable === true || typeof item.blocked === "string") return "blocked"
  return item.seen ? "approval" : "question"
}

export const extractNeedsView = (snapshot: Snapshot): NeedsView => {
  const raw = snapshot.views?.needs
  return !raw || typeof raw !== "object" ? {} : raw as NeedsView
}
export const extractQueuedItems = (inbox: Inbox): InboxItem[] => inbox.items.filter((item) => item.state === "queued" && item.requestId)
export function extractRefusedItems(inbox: Inbox): RefusedItem[] {
  return inbox.items.filter((item) => item.state === "refused" && item.requestId).map((item) => ({
    id: String(item.requestId),
    action: item.action ?? "",
    target: item.targetId ?? "",
    message: item.error?.message ?? "",
    next: item.error?.next ?? "",
    code: item.error?.code ?? "",
    path: item.path ?? (item.file ? `.board/inbox/rejected/${item.file}` : ""),
    ageMs: item.ageMs ?? 0,
  }))
}
export const activeNeedsCount = (view: NeedsView) => view.items?.length ?? 0

export function buildNeedFilters(items: NeedItem[], settledCount: number): NeedFilter[] {
  const counts: Record<NeedSection, number> = { stuck: 0, approval: 0, blocked: 0, question: 0 }
  for (const item of items) counts[classifyNeedSection(item)] += 1
  const kinds = SECTION_ORDER.filter((id) => counts[id] > 0).map((id) => ({ id, label: SECTION_LABEL[id], count: counts[id] }))
  const settled = settledCount > 0 ? [{ id: "settled", label: "Handled without you", count: settledCount }] : []
  const body = [...kinds, ...settled]
  return body.length <= 1 ? body : [{ id: "all", label: "All", count: items.length + settledCount }, ...body]
}

const validSeen = (seen: NeedItem["seen"]): NonNullable<NeedItem["seen"]> | null =>
  !seen || typeof seen.phase !== "string" || typeof seen.step !== "string" || typeof seen.pendingHash !== "string" || !seen.pendingHash ? null : seen
const loopGuard = (item: NeedItem) => {
  const parked = item.parked
  return Boolean(parked && typeof parked === "object" && parked.reason === "loop_guard")
}

export function buildRunnerResumePayload(item: NeedItem): ActionBody | null {
  const id = String(item.id ?? "")
  if (id === "runner:paused") return { paused: false }
  if (id === "runner:usage") return { action: "runner_resume", role: "usage" }
  const prefix = id.startsWith("runner:") ? "runner:" : id.startsWith("breaker:") ? "breaker:" : ""
  if (!prefix || id === "runner:daily_limit") return null
  const role = id.slice(prefix.length)
  return role ? { action: "runner_resume", role } : null
}

export function resolveNeedActions(item: NeedItem): NeedAction[] {
  if (item.id === "runner:daily_limit") return [{ verb: "navigate", label: "Raise limit", route: "/settings?focus=daily-limit", needsNote: false }]
  if (loopGuard(item)) return [
    { verb: "requeue", label: "Re-queue", needsNote: false, optionalNote: true },
    { verb: "cancel", label: "Archive", needsNote: true },
  ]
  const resume = buildRunnerResumePayload(item)
  if (resume) {
    if ("paused" in resume) return [{ verb: "resume", label: "Resume runner", needsNote: false, channel: "pause" }]
    const role = String(resume.role ?? "")
    return [{ verb: "resume", label: role === "usage" ? "Resume until reset" : `Resume ${role}`, needsNote: false }]
  }
  const options = item.options ?? []
  if (options.length) {
    const hash = item.sameAsHash ?? validSeen(item.seen)?.pendingHash
    if (!hash) return []
    return options.slice(0, 3).map((option) => ({
      verb: "choose" as const,
      label: option.label || option.id,
      option: option.id,
      needsNote: option.needs_note === true || option.id === "reject",
    }))
  }
  const out: NeedAction[] = []
  if (item.gate === true && validSeen(item.seen) !== null) {
    out.push({ verb: "approve", label: "Approve", needsNote: false }, { verb: "reject", label: "Reject", needsNote: true })
  }
  if (item.requeueable === true && out.length < 3) out.push({ verb: "requeue", label: "Requeue", needsNote: false, optionalNote: true })
  return out
}

export const isBulkApprovable = (item: NeedItem) => item.gate === true && validSeen(item.seen) !== null
export const bulkSelectionKey = (instanceId: string, item: NeedItem): string => {
  const seen = validSeen(item.seen)
  return `${instanceId}:${item.id}:${seen?.pendingHash ?? ""}:${typeof item.version === "number" ? item.version : ""}`
}
const seenBody = (item: NeedItem): Record<string, unknown> => ({
  ...(item.seen ? { seen: item.seen } : {}),
  ...(typeof item.version === "number" ? { baseVersion: item.version } : {}),
})
export const buildApprovePayload = (item: NeedItem) => ({ action: "approve", id: item.id, ...seenBody(item) })
export function buildRejectPayload(item: NeedItem, note: string): Record<string, unknown> | null {
  const text = note.trim()
  return text ? { action: "reject", id: item.id, note: text, ...seenBody(item) } : null
}
export function buildChoosePayload(item: NeedItem, option: NeedOption, note: string): Record<string, unknown> | null {
  const trimmed = note.trim(), needsNote = option.needs_note === true || option.id === "reject"
  const hash = item.sameAsHash ?? validSeen(item.seen)?.pendingHash
  if (!hash || !item.id || (needsNote && !trimmed)) return null
  return { action: "choose", id: item.id, option: option.id, hash, ...(trimmed ? { note: trimmed } : {}) }
}
export async function runBulkApprove(ids: string[], items: NeedItem[], runOne: (item: NeedItem) => Promise<boolean>): Promise<{ failed: string[] }> {
  const byId = new Map(items.map((item) => [item.id, item])), failed: string[] = []
  for (const id of ids) {
    const item = byId.get(id)
    if (!item || !(await runOne(item))) failed.push(id)
  }
  return { failed }
}
export function buildRequeuePayload(item: NeedItem, note?: string): ActionBody {
  const trimmed = note?.trim() ?? ""
  return { action: "requeue", id: item.id, ...(trimmed ? { note: trimmed } : {}) }
}
export function buildCancelPayload(item: NeedItem, note?: string): ActionBody | null {
  const trimmed = note?.trim() ?? ""
  return trimmed ? { action: "cancel", id: item.id, note: trimmed } : null
}
export const needActionKey = (verb: string, id: string, option?: string) => option ? `${verb}:${id}:${option}` : `${verb}:${id}`
export function shouldKeepClickId(errorOrStatus: unknown): boolean {
  if (typeof errorOrStatus === "number") return false
  if (errorOrStatus instanceof ApiError) return typeof errorOrStatus.status !== "number"
  if (errorOrStatus && typeof errorOrStatus === "object" && "status" in errorOrStatus) {
    return typeof (errorOrStatus as { status?: unknown }).status !== "number"
  }
  return true
}
export function buildAnswerPayload(item: NeedItem, text: string): Record<string, unknown> | null {
  const answer = text.trim()
  return !answer || typeof item.question?.ref !== "number" ? null : { action: "answer", id: item.id, ref: item.question.ref, text: answer }
}
export const buildSettledAckPayload = (seq: number) => ({ action: "settled_ack", seq })
export function buildOverrulePayload(row: SettledRow, text: string, sendBack: boolean): Record<string, unknown> | null {
  const answer = text.trim()
  return !answer ? null : {
    action: "overrule", seq: row.seq, id: row.id,
    ...(typeof row.ref === "number" ? { ref: row.ref } : {}),
    text: answer, ...(sendBack ? { sendBack: true } : {}),
  }
}
export function formatAge(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds))
  if (value < 60) return "<1m"
  if (value < 3600) return `${Math.floor(value / 60)}m`
  if (value < 86400) return `${Math.floor(value / 3600)}h`
  return `${Math.floor(value / 86400)}d`
}
export function needTitle(item: NeedItem): string {
  const id = item.id
  if (id.startsWith("provider:")) {
    const key = id.slice("provider:".length).toLowerCase()
    const name = PROVIDERS[key] ?? (key ? key.charAt(0).toUpperCase() + key.slice(1) : "Provider")
    return `${name} requests are failing`
  }
  const title = item.title?.trim() ?? ""
  return title && title !== id ? title : title || id
}
export function needMeta(item: NeedItem): string {
  const acceptance = item.acceptance?.length ?? 0, blockers = item.blockers?.length ?? 0
  return [item.domain, item.owner_role ?? item.role, acceptance ? `${acceptance} criteria` : "", blockers ? `${blockers} blockers` : ""].filter(Boolean).join(" · ")
}
export const sectionLabel = (id: NeedSection) => SECTION_LABEL[id]
export function oldestAgeSeconds(items: NeedItem[]): number | null {
  let max = -1
  for (const item of items) if (typeof item.ageSeconds === "number" && item.ageSeconds > max) max = item.ageSeconds
  return max >= 0 ? max : null
}

export const isActionAllowed = (kind: "local" | "remote", action: string) =>
  kind === "local" || action === "approve" || action === "reject"

export function visibleNeedWrites(actions: NeedAction[], writeMode: boolean, decideMode: boolean): NeedAction[] {
  return actions.filter((a) => a.verb !== "navigate" && (writeMode || (decideMode && isActionAllowed("remote", a.verb))))
}
export function needDetailLines(item: NeedItem): string[] {
  const seen = new Set([needTitle(item).trim().toLowerCase()])
  const out: string[] = []
  for (const raw of (item.summary ?? "").split("\n")) {
    const line = raw.trim(), key = line.toLowerCase()
    if (!line || seen.has(key)) continue
    seen.add(key)
    out.push(line)
  }
  return out
}
export function needsViewState({ loading, error, hasContent }: { loading: boolean; error: string | null; hasContent: boolean }): "loading" | "error" | "empty" | "content" {
  if (hasContent) return "content"
  if (loading) return "loading"
  return error ? "error" : "empty"
}
