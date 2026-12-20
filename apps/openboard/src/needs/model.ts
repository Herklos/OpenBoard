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

export type RefusedItem = {
  id: string
  action: string
  target: string
  message: string
  next: string
  code: string
  path: string
  ageMs: number
}

const SECTION_LABEL: Record<NeedSection, string> = {
  stuck: "Stuck now",
  approval: "Approvals",
  blocked: "Blocked",
  question: "Questions",
}

const SECTION_ORDER: NeedSection[] = ["stuck", "approval", "blocked", "question"]

const PROVIDERS: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic", google: "Google", xai: "xAI" }

export function classifyNeedSection(item: NeedItem): NeedSection {
  const parked = item.parked
  const id = String(item.id ?? "")
  if (/^(runner|provider|login|breaker):/.test(id) || (parked && typeof parked === "object" && parked.reason === "loop_guard")) return "stuck"
  if (item.gate === true) return "approval"
  if (item.seen && item.seen.phase !== "held" && item.requeueable === true) return "question"
  if (item.requeueable === true || typeof item.blocked === "string") return "blocked"
  if (item.seen) return "approval"
  return "question"
}

export function extractNeedsView(snapshot: Snapshot): NeedsView {
  const raw = snapshot.views?.needs
  if (!raw || typeof raw !== "object") return {}
  return raw as NeedsView
}

export function extractQueuedItems(inbox: Inbox): InboxItem[] {
  return inbox.items.filter((item) => item.state === "queued" && item.requestId)
}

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

export function activeNeedsCount(view: NeedsView): number {
  return view.items?.length ?? 0
}

export function buildNeedFilters(items: NeedItem[], settledCount: number): NeedFilter[] {
  const counts: Record<NeedSection, number> = { stuck: 0, approval: 0, blocked: 0, question: 0 }
  for (const item of items) counts[classifyNeedSection(item)] += 1
  const kinds = SECTION_ORDER.filter((id) => counts[id] > 0).map((id) => ({ id, label: SECTION_LABEL[id], count: counts[id] }))
  const settled = settledCount > 0 ? [{ id: "settled", label: "Handled without you", count: settledCount }] : []
  const body = [...kinds, ...settled]
  if (body.length <= 1) return body
  return [{ id: "all", label: "All", count: items.length + settledCount }, ...body]
}

function validSeen(seen: NeedItem["seen"]): NonNullable<NeedItem["seen"]> | null {
  if (!seen || typeof seen.phase !== "string" || typeof seen.step !== "string" || typeof seen.pendingHash !== "string" || !seen.pendingHash) return null
  return seen
}

function loopGuard(item: NeedItem): boolean {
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
  if (loopGuard(item)) {
    return [
      { verb: "requeue", label: "Re-queue", needsNote: false, optionalNote: true },
      { verb: "cancel", label: "Archive", needsNote: true },
    ]
  }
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
      verb: "choose",
      label: option.label || option.id,
      option: option.id,
      needsNote: option.needs_note === true || option.id === "reject",
    }))
  }
  const out: NeedAction[] = []
  if (item.gate === true && validSeen(item.seen) !== null) {
    out.push({ verb: "approve", label: "Approve", needsNote: false })
    out.push({ verb: "reject", label: "Reject", needsNote: true })
  }
  if (item.requeueable === true && out.length < 3) out.push({ verb: "requeue", label: "Requeue", needsNote: false, optionalNote: true })
  return out
}

export function isBulkApprovable(item: NeedItem): boolean {
  return item.gate === true && validSeen(item.seen) !== null
}

function seenBody(item: NeedItem): Record<string, unknown> {
  return {
    ...(item.seen ? { seen: item.seen } : {}),
    ...(typeof item.version === "number" ? { baseVersion: item.version } : {}),
  }
}

export function buildApprovePayload(item: NeedItem): Record<string, unknown> {
  return { action: "approve", id: item.id, ...seenBody(item) }
}

export function buildRejectPayload(item: NeedItem, note: string): Record<string, unknown> | null {
  const text = note.trim()
  if (!text) return null
  return { action: "reject", id: item.id, note: text, ...seenBody(item) }
}

export function buildChoosePayload(item: NeedItem, option: NeedOption, note: string): Record<string, unknown> | null {
  const trimmed = note.trim()
  const needsNote = option.needs_note === true || option.id === "reject"
  const hash = item.sameAsHash ?? validSeen(item.seen)?.pendingHash
  if (!hash || !item.id || (needsNote && !trimmed)) return null
  return {
    action: "choose",
    id: item.id,
    option: option.id,
    hash,
    ...(trimmed ? { note: trimmed } : {}),
  }
}

export async function runBulkApprove(
  ids: string[],
  items: NeedItem[],
  runOne: (item: NeedItem) => Promise<boolean>,
): Promise<{ failed: string[] }> {
  const byId = new Map(items.map((item) => [item.id, item]))
  const failed: string[] = []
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
  if (!trimmed) return null
  return { action: "cancel", id: item.id, note: trimmed }
}

export function needActionKey(verb: string, id: string, option?: string): string {
  return option ? `${verb}:${id}:${option}` : `${verb}:${id}`
}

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
  if (!answer || typeof item.question?.ref !== "number") return null
  return { action: "answer", id: item.id, ref: item.question.ref, text: answer }
}

export function buildSettledAckPayload(seq: number): Record<string, unknown> {
  return { action: "settled_ack", seq }
}

export function buildOverrulePayload(row: SettledRow, text: string, sendBack: boolean): Record<string, unknown> | null {
  const answer = text.trim()
  if (!answer) return null
  return {
    action: "overrule",
    seq: row.seq,
    id: row.id,
    ...(typeof row.ref === "number" ? { ref: row.ref } : {}),
    text: answer,
    ...(sendBack ? { sendBack: true } : {}),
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
  if (title && title !== id) return title
  return title || id
}

export function needMeta(item: NeedItem): string {
  const acceptance = item.acceptance?.length ?? 0
  const blockers = item.blockers?.length ?? 0
  return [
    item.domain,
    item.owner_role ?? item.role,
    acceptance ? `${acceptance} criteria` : "",
    blockers ? `${blockers} blockers` : "",
  ].filter(Boolean).join(" · ")
}

export function sectionLabel(id: NeedSection): string {
  return SECTION_LABEL[id]
}

export function oldestAgeSeconds(items: NeedItem[]): number | null {
  let max = -1
  for (const item of items) if (typeof item.ageSeconds === "number" && item.ageSeconds > max) max = item.ageSeconds
  return max >= 0 ? max : null
}
