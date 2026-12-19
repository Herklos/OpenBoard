import { countPhrase, formatCost, formatTokenCount, stepPhrase } from "../../text.ts"
import { ago, composerKindLabel, needsApplies, noteRequired, searchLoadedLabel } from "../text.ts"
export type NeedRow = Record<string, unknown>
export type SectionId = "stuck" | "approval" | "blocked" | "question"
export type ActionSpec = { id: string; label: string; filled: boolean; needsNote: boolean; detail?: string }
export type TimelineEvent = {
  seq: number
  t: string
  session?: string
  verb: string
  target?: string
  durationMs?: number
  kind?: string
  count?: number
  reason?: string
  ok?: boolean
  role?: string
  via?: string
  outcome?: string
}
export type TimelineGroup = {
  key: string
  label: string
  time: string
  steps: string
  outcome: string
  open: boolean
  single: boolean
  events: TimelineEvent[]
}
export type SessionBlock = { session: string; verb: string; open: boolean; events: TimelineEvent[] }
export type CommitChip = { tone: "info" | "ok" | "danger"; text: string; copy?: string }
export type SearchHit = {
  group: "cards" | "agents" | "events" | "notes"
  id: string
  title: string
  record?: string
  meta?: string
  text?: string
  kind?: "card" | "agent" | "event" | "handoff" | "note"
}
export type SearchNote = { id: string; title: string; author: string; date: string; text: string }
export type SearchHandoff = { id: string; role?: string; at?: string; text?: string }
export type Seen = { phase: string; step: string; pendingHash: string }

const PROVIDERS: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic", google: "Google", xai: "xAI" }
export function needSection(item: NeedRow): SectionId {
  const parked = item.parked
  const id = String(item.id ?? "")
  if (id.startsWith("runner:") || (parked && typeof parked === "object" && (parked as { reason?: unknown }).reason === "loop_guard")) return "stuck"
  if (item.gate === true) return "approval"
  if (item.seen && (item.seen as { phase?: unknown }).phase !== "held" && item.requeueable === true) return "question"
  if (item.requeueable === true || typeof item.blocked === "string") return "blocked"
  if (item.seen) return "approval"
  return "question"
}

const SECTION_LABEL: Record<SectionId, string> = { stuck: "Stuck now", approval: "Approvals", blocked: "Blocked", question: "Questions" }

export function kindFilters(items: NeedRow[]): { id: string; label: string; count: number }[] {
  const counts: Record<SectionId, number> = { stuck: 0, approval: 0, blocked: 0, question: 0 }
  for (const item of items) counts[needSection(item)]++
  const kinds: { id: string; label: string; count: number }[] = (["stuck", "approval", "blocked", "question"] as const).filter((id) => counts[id] > 0)
    .map((id) => ({ id, label: SECTION_LABEL[id], count: counts[id] }))
  if (kinds.length > 1) kinds.unshift({ id: "all", label: "All", count: items.length })
  return kinds
}

export function homePill(item: NeedRow): string {
  if (String(item.kind ?? "") === "decision") return "decision"
  const section = needSection(item)
  if (section === "question") return "waiting"
  if (section === "stuck") return "blocked"
  return section
}

export function sectionLabel(id: SectionId): string {
  return SECTION_LABEL[id]
}

export function cardTitle(item: NeedRow): string {
  const id = String(item.id ?? "")
  if (id.startsWith("provider:")) {
    const key = id.slice("provider:".length).toLowerCase()
    const name = PROVIDERS[key] ?? (key ? key.charAt(0).toUpperCase() + key.slice(1) : "Provider")
    return `${name} requests are failing`
  }
  const title = typeof item.title === "string" ? item.title.trim() : ""
  if (!title || title === id) return ""
  return title
}

export function needSentences(item: NeedRow): string[] {
  const title = typeof item.title === "string" ? item.title.trim() : ""
  const head = cardTitle(item) || title
  const summary = typeof item.summary === "string" ? item.summary.trim() : ""
  const decision = typeof item.decision === "string" ? item.decision.trim() : ""
  const status = whyText(item).trim()
  const extra = (summary || decision)
  const lines = [head]
  if (status && status !== head) lines.push(status)
  if (extra && extra !== head && extra !== status) lines.push(extra)
  return lines
}

export function whyText(item: NeedRow): string {
  const waiting = item.waitingReason
  if (waiting && typeof waiting === "object" && typeof (waiting as { text?: unknown }).text === "string") return (waiting as { text: string }).text
  if (typeof item.decision === "string") return item.decision
  if (typeof item.summary === "string") return item.summary
  return ""
}

export function cardActions(item: NeedRow): ActionSpec[] {
  const options = Array.isArray(item.options) ? item.options.slice(0, 3) : []
  if (options.length) {
    const objects = options.filter((row) => row && typeof row === "object") as { id?: unknown; label?: unknown; recommended?: unknown; needs_note?: unknown }[]
    const filled = Math.max(0, objects.findIndex((row) => row.recommended === true))
    return objects.map((row, index) => ({
      id: String(row.id ?? ""),
      label: String(row.label ?? row.id ?? ""),
      filled: index === filled,
      needsNote: row.needs_note === true || row.id === "reject",
    }))
  }
  const out: ActionSpec[] = []
  if (item.gate === true && item.seen) {
    out.push({ id: "approve", label: "Approve", filled: true, needsNote: false })
    out.push({ id: "reject", label: "Reject", filled: false, needsNote: true })
  }
  if (item.requeueable === true && out.length < 3) out.push({ id: "requeue", label: "Requeue", filled: out.length === 0, needsNote: true })
  return out.slice(0, 3)
}

function gestureLabel(id: string, label: string): { label: string; filled: boolean } | undefined {
  const blob = `${id} ${label}`.toLowerCase()
  if (/send[\s_-]*back/.test(blob)) return { label: "Send back", filled: false }
  if (/(^|[^a-z])reject([^a-z]|$)/.test(blob)) return { label: "Reject", filled: false }
  if (/(^|[^a-z])approve([^a-z]|$)/.test(blob)) return { label: "Approve", filled: true }
}

export function drawerFooterActions(item: NeedRow): ActionSpec[] {
  const actions = cardActions(item).map((row) => {
    const gesture = gestureLabel(row.id, row.label)
    if (!gesture || gesture.label === row.label) return row
    return { ...row, label: gesture.label, filled: gesture.filled, detail: row.label }
  })
  if (Array.isArray(item.options) && item.options.length) return actions
  const face = drawerFace(item)
  const secondary = actions.filter((row) => row.id === "requeue").map((row) => ({ ...row, label: "Re-queue", filled: false }))
  if (face.badge === "Needs review" || item.gate === true) return actions.filter((row) => row.id === "approve" || row.id === "reject")
  if (face.badge === "Blocked") return secondary
  if (face.badge === "Running") return []
  if (face.badge === "Done") return secondary
  return actions.filter((row) => row.id !== "requeue").concat(secondary).slice(0, 3)
}

export function groupTag(item: NeedRow): string {
  return Array.isArray(item.sameAs) && item.sameAs.length ? `same cause as ${item.id}` : ""
}

export function groupApplies(item: NeedRow): string {
  if (!Array.isArray(item.sameAs) || !item.sameAs.length) return ""
  return `Applies to ${needsApplies([String(item.id), ...item.sameAs.map(String)]).replace(/^Applies to /, "")}`
}

export function metaValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "n/a"
  return String(value)
}

export function drawerMeta(parts: { value: unknown; label?: string }[]): string {
  return parts.flatMap((part) => {
    if (part.value === undefined || part.value === null || part.value === "" || part.value === 0) return []
    return [part.label ? `${part.value} ${part.label}` : String(part.value)]
  }).join(" · ")
}

export function humanDuration(ms: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return ""
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h`
  const days = Math.floor(hours / 24)
  return days === 1 ? "1 day" : `${days} days`
}

export function humanSpan(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  if (total < 60) return `${total} s`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const remMin = minutes % 60
  if (hours < 24) {
    if (hours > 10 || remMin === 0) return `${hours} h`
    return `${hours} h ${remMin} min`
  }
  const days = Math.floor(hours / 24)
  const remH = hours % 24
  return remH ? `${days} d ${remH} h` : `${days} d`
}

export function ageLabel(seconds: unknown): string {
  return typeof seconds === "number" ? ago(seconds) : ""
}

export function blockerAge(since: unknown, cardSeconds: unknown, now = Date.now()): string {
  const stamp = typeof since === "string" ? Date.parse(since) : NaN
  const seconds = Number.isFinite(stamp) ? Math.max(0, (now - stamp) / 1000) : cardSeconds
  return ageLabel(seconds)
}

export function oldestLine(items: NeedRow[]): string {
  let max = -1
  for (const item of items) if (typeof item.ageSeconds === "number" && item.ageSeconds > max) max = item.ageSeconds
  return max >= 0 ? `Oldest waiting · ${ago(max)}` : ""
}

export function specTarget(item: NeedRow): string {
  if (item.kind === "spec" || item.kind === "spec_row") return String(item.id ?? "")
  const cites = Array.isArray(item.cites) ? item.cites : []
  const hit = cites.find((id) => typeof id === "string" && /^S-/.test(id))
  return typeof hit === "string" ? hit : ""
}

export function collapseRepeats(events: TimelineEvent[]): TimelineEvent[] {
  const out: TimelineEvent[] = []
  for (const event of events) {
    const prev = out[out.length - 1]
    if (prev && prev.verb === event.verb && prev.target === event.target && prev.session === event.session) {
      prev.count = (prev.count ?? 1) + 1
      continue
    }
    out.push({ ...event, count: 1 })
  }
  return out
}

export function offsetLabel(origin: string, at: string): string {
  const ms = Date.parse(at) - Date.parse(origin)
  const seconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0
  const minutes = Math.floor(seconds / 60)
  return `+${minutes}:${String(seconds % 60).padStart(2, "0")}`
}

export function childTime(origin: string, at: string): string {
  if (!Number.isFinite(Date.parse(origin))) return clock(at)
  return offsetLabel(origin, at)
}

export function durationLabel(ms: unknown): string {
  return typeof ms === "number" && ms >= 1000 ? humanSpan(Math.floor(ms / 1000)) : ""
}

export function elapsedClock(seconds: unknown): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return ""
  return humanSpan(seconds)
}

export type HistoryMilestone = { ts?: string; milestone?: string; event?: string; reason?: string; changes?: { field?: unknown; from?: unknown; to?: unknown }[] }

export function historyLayout(entries: HistoryMilestone[], events: TimelineEvent[]): { label: string; reason: string; changes: { field?: unknown; from?: unknown; to?: unknown }[]; sessions: SessionBlock[] }[] {
  const ordered = [...entries].reverse()
  return ordered.map((entry, index) => {
    const start = Date.parse(entry.ts ?? "")
    const newer = ordered[index - 1]
    const end = newer ? Date.parse(newer.ts ?? "") : Number.POSITIVE_INFINITY
    const nested = events.filter((event) => {
      const at = Date.parse(event.t)
      return Number.isFinite(at) && Number.isFinite(start) && at >= start && at < end
    })
    return {
      label: String(entry.milestone ?? entry.event ?? ""),
      reason: typeof entry.reason === "string" ? entry.reason : "",
      changes: Array.isArray(entry.changes) ? entry.changes : [],
      sessions: sessionBlocks(nested),
    }
  })
}

export function hitRecordId(hit: { group: string; id: string; record?: string }): string {
  if (hit.group === "cards") return hit.id
  return hit.record ?? ""
}

const STAGES = ["Draft", "Ready", "Running", "Review", "Done"] as const
const STATE_EVENTS = new Set(["filed", "claimed", "released", "advanced", "held", "approved", "accepted", "rejected", "done", "failed", "submitted"])

export type DrawerTone = "danger" | "accent" | "warn" | "ok" | "neutral"
export type DrawerFace = {
  badge: string
  tone: DrawerTone
  stage: (typeof STAGES)[number]
  stepN: number
  stepTotal: number
  callout: "" | "blocked" | "running" | "review" | "done" | "wait"
}

function stepParts(step: unknown): { n: number; total: number } | null {
  if (typeof step !== "string") return null
  const match = /^(\d+)\/(\d+)$/.exec(step)
  if (!match) return null
  const total = Number(match[2])
  if (!total) return null
  return { n: Number(match[1]), total }
}

export function drawerFace(record: NeedRow): DrawerFace {
  const phase = String(record.phase ?? "")
  const column = String(record.column ?? "")
  const status = String(record.status ?? record.state ?? "")
  const waiting = record.waitingReason
  const guard = Boolean(waiting && typeof waiting === "object" && (waiting as { kind?: unknown }).kind === "guard")
  let stage: DrawerFace["stage"] = "Draft"
  let badge = "Draft"
  let tone: DrawerTone = "neutral"
  let callout: DrawerFace["callout"] = ""
  if (guard || status === "blocked") {
    badge = "Blocked"
    tone = "danger"
    callout = "blocked"
    stage = "Ready"
  } else if (phase.startsWith("leased") || column === "in_progress" || column === "in_review" || status === "running") {
    badge = "Running"
    tone = "accent"
    callout = "running"
    stage = "Running"
  } else if (phase === "awaiting_approval" || column === "needs_you" || status === "review") {
    badge = "Needs review"
    tone = "warn"
    callout = "review"
    stage = "Review"
  } else if (phase === "done" || column === "done" || status === "done" || record.step === "done") {
    badge = "Done"
    tone = "ok"
    callout = "done"
    stage = "Done"
  } else if (phase === "held" || column === "held" || column === "failed") {
    badge = "Blocked"
    tone = "danger"
    callout = waiting ? "blocked" : ""
    stage = "Ready"
  } else if (status === "ready" || record.state === "ready" || (column === "queued" && status !== "open")) {
    badge = "Ready"
    tone = "neutral"
    stage = "Ready"
    callout = guard ? "wait" : ""
  } else {
    callout = guard ? "wait" : ""
  }
  return {
    badge,
    tone,
    stage,
    stepN: STAGES.indexOf(stage),
    stepTotal: 4,
    callout,
  }
}

export function claimLine(record: NeedRow): string {
  const lease = record.lease && typeof record.lease === "object" ? record.lease as { role?: unknown; model?: unknown; provider?: unknown } : null
  const last = record.last && typeof record.last === "object" ? record.last as { role?: unknown; model?: unknown; provider?: unknown } : null
  const text = (value: unknown) => typeof value === "string" ? value.trim() : ""
  const role = text(lease?.role) || text(last?.role)
  let model = text(lease?.model) || text(last?.model)
  let provider = text(lease?.provider) || text(last?.provider)
  if (model.includes("/")) {
    const [head, rest] = model.split("/", 2)
    if (!provider && head) provider = head
    model = rest || ""
  }
  if (!role && !model) return ""
  const modelText = model ? (provider ? `${model} (${provider})` : model) : ""
  return [role, modelText].filter(Boolean).join(" · ")
}

export function stateDwell(record: NeedRow, now = Date.now()): string {
  const face = drawerFace(record)
  const history = Array.isArray(record.history) ? record.history as { ts?: unknown; event?: unknown }[] : []
  let ms: number | null = null
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]
    if (!entry || !STATE_EVENTS.has(String(entry.event ?? ""))) continue
    const at = Date.parse(String(entry.ts ?? ""))
    if (Number.isFinite(at)) { ms = Math.max(0, now - at); break }
  }
  if (ms == null && typeof record.ageSeconds === "number" && Number.isFinite(record.ageSeconds)) ms = record.ageSeconds * 1000
  if (ms == null) return ""
  const dur = humanDuration(ms)
  if (!dur) return ""
  return face.badge === "Done" ? `Done ${dur} ago` : `${dur} in ${face.stage}`
}

export function unblockActions(record: NeedRow): { id: string; label: string }[] {
  const waiting = record.waitingReason
  if (!waiting || typeof waiting !== "object" || (waiting as { kind?: unknown }).kind !== "guard") return []
  const text = String((waiting as { text?: unknown }).text ?? "")
  const out: { id: string; label: string }[] = []
  const cite = /\b(S-\d+)\b/.exec(text)
  if (cite?.[1]) out.push({ id: `open:${cite[1]}`, label: `Cite ${cite[1]}` })
  if (/file (it )?as a spec/i.test(text)) out.push({ id: "file-spec", label: "File as spec" })
  return out.slice(0, 2)
}

export function blockCopy(record: NeedRow): { title: string; detail: string } {
  const waiting = record.waitingReason
  const raw = waiting && typeof waiting === "object" && typeof (waiting as { text?: unknown }).text === "string" ? (waiting as { text: string }).text : ""
  const id = String(record.id ?? "")
  const plain = raw.replace(new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+can't start:\\s*`, "i"), "").replace(/^blocked:\s*/i, "")
  const title = (plain.split(/\s+\(/)[0] ?? plain).replace(/\.$/, "")
  const rawDetail = plain.includes("(") ? plain.slice(plain.indexOf("(") + 1).replace(/\)\s*$/, "") : ""
  const detail = rawDetail ? rawDetail.charAt(0).toUpperCase() + rawDetail.slice(1) : ""
  return { title: title || "a guard is holding this card", detail }
}

export function runningCopy(record: NeedRow, events: { t?: string }[], now = Date.now()): { work: string; extra: string; leaseLeft: boolean } {
  const face = drawerFace(record)
  const fraction = stepParts(record.step)
  const last = [...events].reverse().find((event) => event.t && Number.isFinite(Date.parse(event.t)))
  const parts: string[] = []
  if (last?.t) {
    const age = humanDuration(Math.max(0, now - Date.parse(last.t)))
    if (age) parts.push(`Last event ${age} ago`)
  }
  const lease = record.lease && typeof record.lease === "object" ? record.lease as { expiresAt?: unknown } : null
  const end = typeof lease?.expiresAt === "string" ? Date.parse(lease.expiresAt) : NaN
  let leaseLeft = false
  if (Number.isFinite(end)) {
    const left = humanDuration(Math.max(0, end - now))
    if (left && end > now) { parts.push(`lease ${left} left`); leaseLeft = true }
  }
  const stepN = fraction?.n ?? face.stepN
  const stepTotal = fraction?.total ?? face.stepTotal
  const fromFraction = fraction ? `Working: step ${fraction.n} of ${fraction.total}` : ""
  const fromFace = Number.isFinite(stepN) && Number.isFinite(stepTotal) ? `Working: step ${stepN} of ${stepTotal}` : ""
  return { work: fromFraction || fromFace || "Working", extra: parts.join(" · "), leaseLeft }
}

function nextStepName(record: NeedRow): string {
  const flow = Array.isArray(record.flow) ? record.flow : []
  const parts = typeof record.step === "string" ? /^(\d+)\/(\d+)$/.exec(record.step) : null
  if (!parts || !flow.length) return ""
  if (parts && flow.length) {
    const next = flow[Number(parts[1])]
    if (next && typeof next === "object") {
      const step = (next as { step?: unknown }).step
      if (typeof step === "string" && step) return step
    }
  }
  if (record.workflow === "spec-change" && (!parts || parts[1] === "3")) return "planner.split_tasks"
  return ""
}

export function reviewCopy(record: NeedRow): { title: string; sentence: string } {
  const title = "Your approval is needed"
  const verdict = record.lastVerdict && typeof record.lastVerdict === "object" ? record.lastVerdict as { verdict?: unknown; reason?: unknown } : null
  const evidence = record.evidence && typeof record.evidence === "object" ? (record.evidence as { verdict?: { result?: unknown; minors?: unknown; reason?: unknown } }).verdict : undefined
  const result = typeof verdict?.verdict === "string" ? verdict.verdict : typeof evidence?.result === "string" ? evidence.result : ""
  if (result !== "accept" && result !== "approved") return { title, sentence: "Waiting for your approval." }
  const reason = typeof verdict?.reason === "string" && verdict.reason.trim() ? verdict.reason.trim() : typeof evidence?.reason === "string" && evidence.reason.trim() ? evidence.reason.trim() : ""
  const minors = typeof evidence?.minors === "number" && evidence.minors > 0 ? evidence.minors : reason ? 1 : 0
  const head = reason && minors > 0
    ? `Reviewer approved with ${minors === 1 ? "1 minor" : `${minors} minors`}: ${reason}.`
    : "Reviewer approved."
  const effect = nextStepName(record).endsWith("split_tasks") ? " Approve to split it into tasks." : ""
  return { title, sentence: `${head}${effect}` }
}

export function doneCopy(record: NeedRow): { title: string; line: string } {
  const branch = record.branch && typeof record.branch === "object" ? record.branch as { name?: unknown; merged?: unknown; head?: unknown; base?: unknown } : null
  const last = record.last && typeof record.last === "object" ? record.last as { commit?: unknown } : null
  const tests = record.evidence && typeof record.evidence === "object" ? (record.evidence as { tests?: { passed?: unknown; total?: unknown } }).tests : undefined
  const base = typeof branch?.base === "string" ? branch.base : ""
  const title = branch?.merged === true && base ? `Merged into ${base}` : "Done"
  const parts: string[] = []
  if (branch?.merged === true && typeof branch.name === "string" && branch.name) parts.push(`Branch ${branch.name} merged`)
  else if (typeof branch?.name === "string" && branch.name) parts.push(`Branch ${branch.name}`)
  if (tests && typeof tests.passed === "number" && typeof tests.total === "number" && tests.total > 0) parts.push(`${tests.passed}/${tests.total} tests passed`)
  const commit = typeof last?.commit === "string" && last.commit ? last.commit.slice(0, 7) : typeof branch?.head === "string" ? branch.head.slice(0, 7) : ""
  if (commit) parts.push(commit)
  return { title, line: parts.join(" · ") }
}

export function kindDomain(kind: unknown, domain: unknown): string {
  const kindText = typeof kind === "string" && kind ? composerKindLabel(kind) : ""
  const domainText = typeof domain === "string" && domain ? domain.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()) : ""
  return [kindText, domainText].filter(Boolean).join(" · ")
}

export function readOnlyCommands(item: NeedRow): string[] {
  if (Array.isArray(item.commands) && item.commands.length && item.commands.every((part) => typeof part === "string")) return item.commands as string[]
  if (typeof item.reply === "string" && item.reply) return [item.reply]
  return []
}

export function copyCommand(item: NeedRow): string {
  const listed = readOnlyCommands(item)
  if (listed[0]) return listed[0]
  const id = String(item.id ?? "").trim()
  return id ? `openboard show ${id}` : ""
}

export function decisionTag(item: NeedRow): string {
  if (item.kind !== "decision") return ""
  if (typeof item.domainTag === "string" && item.domainTag) return item.domainTag
  if (typeof item.domain === "string" && item.domain) return item.domain
  return ""
}

const OPEN_VERBS = /held|failed|limit/i

export function sessionBlocks(events: TimelineEvent[]): SessionBlock[] {
  const order: string[] = []
  const groups = new Map<string, TimelineEvent[]>()
  for (const event of events) {
    const key = event.session || "board"
    if (!groups.has(key)) { groups.set(key, []); order.push(key) }
    groups.get(key)!.push(event)
  }
  return order.reverse().map((session) => {
    const rows = groups.get(session)!
    const verb = [...rows].reverse().find((row) => row.kind !== "tool")?.verb ?? rows[rows.length - 1]?.verb ?? ""
    return { session, verb, open: rows.some((row) => OPEN_VERBS.test(row.verb)), events: collapseRepeats(rows) }
  })
}

const PHASE_LINE: Record<string, string> = {
  queued: "Moved to Ready",
  leased: "Moved to Running",
  awaiting_approval: "Sent for your approval",
  done: "Moved to Done",
  held: "Moved to Needs you",
  failed: "Marked failed",
  cancelled: "Cancelled",
}

const VERB_LINE: Record<string, string> = {
  advanced: "Moved to the next step",
  filed: "Filed",
  claimed: "Claimed",
  released: "Released",
  lease_expired: "Lease expired",
  lease_released: "Session ended",
  submitted: "Submitted",
  verified: "Verified",
  approved: "Approved",
  accepted: "Approved",
  rejected: "Rejected",
  approval_requested: "Sent for your approval",
  held: "Moved to Needs you",
  requeued: "Requeued",
  cancelled: "Cancelled",
  failed: "Marked failed",
  decided: "Decided",
  started: "Started",
  stopped: "Stopped",
  blocked: "Blocked",
}

function statusLine(verb: string): string | undefined {
  const match = /^Status:\s*([A-Za-z0-9_]+)\s*->\s*([A-Za-z0-9_]+)$/.exec(verb.trim())
  if (!match) return
  const from = match[1] ?? ""
  const to = match[2] ?? ""
  if (from === "leased" && to === "held") return "Session ended, card held"
  return PHASE_LINE[to] ?? "Moved to the next step"
}

function plainTool(event: TimelineEvent): string | undefined {
  const times = event.count && event.count > 1 ? ` ×${event.count}` : ""
  if (event.verb === "Ran" && !event.target?.trim()) return `Ran a command${times}`
  if (event.verb === "Read" && event.target && /[*?{]/.test(event.target)) return `Searched files${times}`
}

export function eventLabel(event: TimelineEvent): string {
  const status = statusLine(event.verb)
  if (status) return status
  const plain = plainTool(event)
  if (plain) {
    const dur = durationLabel(event.durationMs)
    return dur ? `${plain} · ${dur}` : plain
  }
  if (event.verb === "Verified" && event.ok !== false) return event.target ? `Guard check passed: cites ${event.target}` : "Guard check passed"
  const times = event.count && event.count > 1 ? ` ×${event.count}` : ""
  const target = event.target ? ` ${event.target}` : ""
  const mapped = VERB_LINE[event.verb.toLowerCase()]
  const head = mapped ? `${mapped}${times}` : `${event.verb}${target}${times}`
  const dur = durationLabel(event.durationMs)
  return dur ? `${head} · ${dur}` : head
}

function clock(at: string): string {
  const ms = Date.parse(at)
  if (!Number.isFinite(ms)) return ""
  const date = new Date(ms)
  return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`
}

function filingVerb(verb: string): boolean {
  const name = verb.toLowerCase()
  return name === "filed" || name === "record_filed" || name === "created"
}

function groupKind(event: TimelineEvent): "filed" | "guard" | "verdict" | "handoff" | "session" | "single" {
  const verb = event.verb.toLowerCase()
  if (event.kind === "handoff") return "handoff"
  if (filingVerb(verb)) return "filed"
  if (verb === "accepted" || verb === "approved" || verb === "rejected") return "verdict"
  if (verb === "blocked" || verb === "block" || verb.includes("guard") || /no approved spec/i.test(event.reason ?? "")) return "guard"
  if (event.session) return "session"
  return "single"
}

function sessionFailed(row: TimelineEvent): boolean {
  if (/step limit|fail/i.test(row.reason ?? "")) return true
  if (row.verb.toLowerCase() === "failed") return true
  if (/^stopped$/i.test(row.verb)) return row.outcome === "failed" || row.reason === "lease_expired"
  return /fail/i.test(row.verb)
}

function activeLease(lease: unknown, now: number): { role: string; session: string } | null {
  if (!lease || typeof lease !== "object") return null
  const row = lease as { role?: unknown; session?: unknown; expiresAt?: unknown }
  const role = typeof row.role === "string" ? row.role : ""
  const session = typeof row.session === "string" ? row.session : ""
  const end = typeof row.expiresAt === "string" ? Date.parse(row.expiresAt) : NaN
  if (!role || !session || !(end > now)) return null
  return { role, session }
}

export function groupEvents(events: TimelineEvent[], lease?: unknown, now = Date.now()): TimelineGroup[] {
  const live = activeLease(lease, now)
  const bySession = new Map<string, TimelineEvent[]>()
  const rest: TimelineEvent[] = []
  for (const event of events) {
    if (groupKind(event) === "session" && event.session) {
      const list = bySession.get(event.session) ?? []
      list.push(event)
      bySession.set(event.session, list)
    } else rest.push(event)
  }
  const sessionOrder = [...bySession.entries()].sort((a, b) => {
    const at = (rows: TimelineEvent[]) => Math.min(...rows.map((row) => Date.parse(row.t)))
    return at(a[1]) - at(b[1])
  })
  const sessionNum = new Map(sessionOrder.map(([id], index) => [id, index + 1]))
  const groups: (TimelineGroup & { at: number; seq: number })[] = []
  for (const [id, rows] of bySession) {
    const ordered = [...rows].sort((a, b) => a.t.localeCompare(b.t) || a.seq - b.seq)
    const collapsed = collapseRepeats(ordered).reverse()
    const role = ordered.find((row) => row.role)?.role || "session"
    const failed = ordered.some(sessionFailed)
    const blocked = ordered.some((row) => /\bblock/i.test(row.verb))
    const holding = live?.session === id && live.role === role
    const newest = ordered[ordered.length - 1]!
    groups.push({
      key: `session:${id}`,
      label: `${role} · session ${sessionNum.get(id)}`,
      time: clock(newest.t),
      steps: stepPhrase(collapsed.length),
      outcome: holding ? "running" : failed ? "failed" : blocked ? "blocked" : "ended",
      open: holding || failed || blocked,
      single: false,
      events: collapsed,
      at: Date.parse(newest.t),
      seq: newest.seq,
    })
  }
  for (const event of rest) {
    const kind = groupKind(event)
    const who = !event.role || event.role === "owner" ? "You" : event.role
    const number = event.target ? sessionNum.get(event.target) : undefined
    let label = eventLabel(event)
    let outcome = ""
    let single = true
    let open = false
    if (kind === "filed") label = `Filed by ${who}${event.via ? ` (${event.via})` : ""}`
    else if (kind === "handoff") {
      label = number ? `Handoff from session ${number}` : `Handoff from ${event.target || "the previous session"}`
      single = false
    } else if (kind === "guard") {
      label = `Guard check: ${event.reason || event.target || "a check failed"}`
      outcome = "blocked"
      single = false
      open = true
    } else if (kind === "verdict") {
      const result = event.verb.toLowerCase() === "rejected" ? "rejected" : "approved"
      label = `Verdict: ${result}`
      outcome = result
      single = false
    }
    groups.push({
      key: `${kind}:${event.seq}`,
      label,
      time: clock(event.t),
      steps: single ? "" : stepPhrase(1),
      outcome,
      open,
      single,
      events: single ? [] : [event],
      at: Date.parse(event.t),
      seq: event.seq,
    })
  }
  const stamp = (value: number) => Number.isFinite(value) ? value : 0
  const filings = groups.filter((group) => group.key.startsWith("filed:"))
  if (filings.length > 1) {
    const oldest = filings.reduce((best, group) => {
      const earlier = stamp(group.at) < stamp(best.at) || (stamp(group.at) === stamp(best.at) && group.seq < best.seq)
      return earlier ? group : best
    })
    for (const group of filings) {
      if (group === oldest) continue
      group.key = `single:${group.seq}`
      group.label = "Moved to the next step"
      group.single = true
      group.events = []
      group.steps = ""
    }
  }
  groups.sort((a, b) => stamp(b.at) - stamp(a.at) || b.seq - a.seq || b.key.localeCompare(a.key))
  return groups.map(({ at: _at, seq: _seq, ...group }) => group)
}

export function summaryText(goal: unknown, body: unknown): string {
  if (typeof goal === "string" && goal.trim()) return goal.trim()
  if (typeof body !== "string") return ""
  return body.split(/\n\s*\n/).map((part) => part.trim()).find(Boolean) ?? ""
}

export type InlinePart = { kind: "text" | "code" | "strong" | "em"; text: string }

export function inlineParts(text: string): InlinePart[] {
  const out: InlinePart[] = []
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > last) out.push({ kind: "text", text: text.slice(last, index) })
    if (match[1] !== undefined) out.push({ kind: "code", text: match[1] })
    else if (match[2] !== undefined) out.push({ kind: "strong", text: match[2] })
    else if (match[3] !== undefined) out.push({ kind: "em", text: match[3] })
    last = index + match[0].length
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) })
  return out
}

export function acceptanceLine(items: { state?: unknown }[]): string {
  const met = items.filter((item) => item.state === "pass").length
  const failed = items.filter((item) => item.state === "fail").length
  if (met === 0 && failed === 0) return ""
  return `${met} of ${items.length} met`
}

export function usageLine(usage: { tokens?: unknown; cost_usd?: unknown }, files: number): string {
  const parts: string[] = []
  if (typeof usage.tokens === "number") parts.push(`${formatTokenCount(usage.tokens)} tokens`)
  if (typeof usage.cost_usd === "number") parts.push(formatCost(usage.cost_usd))
  if (files > 0) parts.push(countPhrase(files, "file"))
  return parts.join(" · ")
}
type Tok = { input?: number; output?: number }
const pick = (input: string | undefined, key: string) => input?.match(new RegExp(`(?:^|\\n)\\s*${key}\\s*[:=]\\s*(.+)`, "i"))?.[1]?.trim() ?? ""
export function deletedNote(days: number): string {
  return `Logs are kept for ${Number.isInteger(days) && days >= 0 ? days : 14} days (observability.keep_days). The card's timeline still lists this session's tool calls.`
}
export function liveOutcome(role: string, state?: string, card = "", how = ""): string {
  const who = role || "agent"
  if (state === "interrupted" || state === "failed") return `${who} ${state === "failed" ? "stopped" : "interrupted"}.`
  if (state === "idle" || state === "limit") return `${who} stopped: ${state}.`
  const done = state === "advanced" || state === "done"
  const tail = how === "submit" ? `${card} submitted for review.` : how === "verify" ? `${card} verified.` : how === "answer" ? `${card} answered.` : ""
  return done ? `${who} finished.${tail ? ` ${tail}` : ""}` : `${who} ended.`
}
export function elapsedMs(startedAt?: string, endedAt?: string, running?: boolean, now = 0): number | undefined {
  const start = startedAt ? Date.parse(startedAt) : NaN
  if (start !== start) return
  const end = !running && endedAt ? Date.parse(endedAt) : now
  return Math.max(0, (end === end ? end : now) - start)
}
export function usageLabel(head: { tokens?: Tok; cost?: number }, lines: { type?: string; tokens?: Tok; cost?: number }[] = []): string {
  const bag = head.tokens
  let n = bag ? (bag.input ?? 0) + (bag.output ?? 0) : 0, cost = head.cost ?? 0, sawN = !!bag, sawC = typeof head.cost === "number"
  if (!bag || !sawC) for (const line of lines) if (line.type === "step") {
    if (!bag && line.tokens) { sawN = true; n += (line.tokens.input ?? 0) + (line.tokens.output ?? 0) }
    if (typeof head.cost !== "number" && typeof line.cost === "number") { sawC = true; cost += line.cost }
  }
  return [sawN ? `${formatTokenCount(n)} tokens` : "", sawC ? formatCost(cost) : ""].filter(Boolean).join(" · ")
}
export function milestoneText(tool: string, fields: { target?: string; title?: string; input?: string; status?: string; meta?: string }): string {
  if (!tool.startsWith("board_") || fields.status === "error" || fields.status === "running") return ""
  const id = /^[A-Z]+-\d+$/.test(fields.target ?? "") ? fields.target! : "", name = tool.slice(6), title = fields.title || "", one = (key: string) => title || pick(fields.input, key)
  if (name === "claim") { const step = one("step"); return id ? `Claimed ${id}${step ? ` · step ${step}` : ""}` : "" }
  if (name === "submit") return id ? `Submitted ${id} for review` : ""
  if (name === "verify" || name === "answer") return id ? `${name === "verify" ? "Verified" : "Answered"} ${id}` : ""
  if (name === "note") { const text = one("title"); return text ? `Noted: ${text}` : "" }
  if (name === "hold") { const why = one("reason") || pick(fields.input, "handoff"); return id ? `Held ${id}${why ? `: ${why}` : ""}` : "" }
  if (name === "block") {
    if ((fields.meta || pick(fields.input, "kind")) === "question") return id ? `Asked a question on ${id}` : ""
    const cause = one("cause") || pick(fields.input, "reason")
    return id ? `Held ${id}${cause ? `: ${cause}` : ""}` : ""
  }
  const label = title || name.replaceAll("_", " ")
  return id ? `${label} ${id}` : title ? label : ""
}

export function commitChip(file: unknown, pending: boolean): CommitChip | null {
  if (!file || typeof file !== "object") return pending ? { tone: "info", text: "Committing…" } : null
  const row = file as { state?: unknown; commit?: unknown; sha?: unknown; path?: unknown; reason?: unknown; cause?: unknown }
  if (row.state === "failed" || (row.reason && row.state !== "committed")) {
    return { tone: "danger", text: `Commit failed · ${row.reason ?? row.cause ?? ""}`.trim() }
  }
  const sha = String(row.commit ?? row.sha ?? "").slice(0, 7)
  const path = typeof row.path === "string" ? row.path : ""
  return { tone: "ok", text: ["Committed", sha, path].filter(Boolean).join(" · "), ...(path ? { copy: path } : {}) }
}

export function cardIdQuery(q: string): string | null {
  const text = q.trim()
  const hash = /^#(\d+)$/.exec(text)
  if (hash) return hash[1]!
  const full = /^[A-Za-z]+-\d+$/.exec(text)
  return full ? full[0] : null
}

export function matchCardId(cards: { id: string }[], token: string): string | null {
  if (/^\d+$/.test(token)) {
    const hits = cards.filter((card) => card.id === token || card.id.endsWith(`-${token}`))
    return hits.length === 1 ? hits[0]!.id : null
  }
  return cards.find((card) => card.id.toLowerCase() === token.toLowerCase())?.id ?? null
}

function asHit(group: SearchHit["group"], row: { id: string; title: string; record?: string; meta?: string; text?: string; kind?: SearchHit["kind"] }): SearchHit {
  return {
    group, id: row.id, title: row.title, kind: row.kind,
    ...(row.record ? { record: row.record } : {}),
    ...(row.meta ? { meta: row.meta } : {}),
    ...(row.text ? { text: row.text } : {}),
  }
}

function searchClock(at?: string): string {
  if (!at) return ""
  return clock(at)
}

export function searchHits(
  q: string,
  cards: { id: string; title: string; record?: string; state?: string; text?: string }[],
  agents: { id: string; title: string; record?: string; meta?: string }[],
  events: { id: string; title: string; group?: "events"; record?: string; role?: string; at?: string; text?: string }[],
  notes: SearchNote[] = [],
  handoffs: SearchHandoff[] = [],
): { hits: SearchHit[]; create?: string } {
  const cardHit = (row: (typeof cards)[number]): SearchHit => asHit("cards", {
    ...row, kind: "card", meta: row.state ? `Task · ${row.state}` : "Task",
  })
  const agentHit = (row: (typeof agents)[number]): SearchHit => asHit("agents", { ...row, kind: "agent", meta: row.meta || "Agent" })
  const eventHit = (row: (typeof events)[number]): SearchHit => asHit("events", {
    ...row, kind: "event", meta: ["Event", row.role, searchClock(row.at)].filter(Boolean).join(" · "), text: row.text,
  })
  const noteHit = (row: SearchNote): SearchHit => asHit("notes", {
    id: row.id, title: row.title, kind: "note", meta: `Note · ${row.author} · ${row.date}`, text: row.text,
  })
  const handoffHit = (row: SearchHandoff): SearchHit => asHit("events", {
    id: row.id, title: `Handoff on ${row.id}`, record: row.id, kind: "handoff", text: row.text,
    meta: ["Handoff", row.role, searchClock(row.at)].filter(Boolean).join(" · "),
  })
  const query = q.trim().toLowerCase()
  const covered = new Set(handoffs.map((row) => row.id))
  const visibleEvents = events.filter((row) => !(row.record && covered.has(row.record) && /\bhandoff\b/i.test(row.title)))
  const token = cardIdQuery(q)
  if (token) {
    const id = matchCardId(cards, token)
    if (id) {
      const card = cards.find((row) => row.id === id)!
      return { hits: [cardHit(card)] }
    }
  }
  const has = (parts: (string | undefined)[]) => parts.filter(Boolean).join(" ").toLowerCase().includes(query)
  const all = () => [
    ...cards.map(cardHit),
    ...agents.map(agentHit),
    ...visibleEvents.map(eventHit),
    ...handoffs.map(handoffHit),
    ...notes.map(noteHit),
  ]
  if (!query) {
    return {
      hits: [
        ...cards.slice(0, 8).map(cardHit),
        ...agents.slice(0, 8).map(agentHit),
        ...visibleEvents.slice(0, 8).map(eventHit),
        ...handoffs.slice(0, 8).map(handoffHit),
        ...notes.slice(0, 8).map(noteHit),
      ],
    }
  }
  const hits = all().filter((hit) => has([hit.id, hit.title, hit.meta, hit.text, hit.record]))
  if (!hits.length) return { hits, create: `Create task “${q.trim()}”` }
  return { hits }
}

const SEARCH_TAB_ORDER = ["cards", "agents", "events", "notes"] as const

export function searchTabs(hits: SearchHit[]): { id: string; label: string }[] {
  const counts = { cards: 0, agents: 0, events: 0, notes: 0 }
  for (const hit of hits) counts[hit.group] += 1
  if (!hits.length) return []
  const labels: Record<(typeof SEARCH_TAB_ORDER)[number], string> = {
    cards: "Cards", agents: "Agents", events: "Events and handoffs", notes: "Notes",
  }
  return [
    { id: "all", label: "All" },
    ...SEARCH_TAB_ORDER.filter((id) => counts[id] > 0).map((id) => ({ id, label: `${labels[id]} ${counts[id]}` })),
  ]
}

export function cycleSearchGroup(current: string, tabs: { id: string }[], shift: boolean): string {
  if (!tabs.length) return current
  const index = Math.max(0, tabs.findIndex((tab) => tab.id === current))
  const next = (index + (shift ? tabs.length - 1 : 1)) % tabs.length
  return tabs[next]!.id
}

export function snippetParts(text: string, query: string): { text: string; mark: boolean }[] {
  const q = query.trim()
  const source = text.replace(/\s+/g, " ").trim()
  if (!q || !source) return []
  const at = source.toLowerCase().indexOf(q.toLowerCase())
  if (at < 0) return []
  const start = Math.max(0, at - 24)
  const end = Math.min(source.length, at + q.length + 24)
  const parts: { text: string; mark: boolean }[] = []
  const lead = source.slice(start, at)
  if (start > 0) parts.push({ text: `…${lead}`, mark: false })
  else if (lead) parts.push({ text: lead, mark: false })
  parts.push({ text: source.slice(at, at + q.length), mark: true })
  const tail = source.slice(at + q.length, end)
  if (tail) parts.push({ text: `${tail}${end < source.length ? "…" : ""}`, mark: false })
  else if (end < source.length) parts.push({ text: "…", mark: false })
  return parts
}

export function contextHash(rows: { name: string; scope?: string; screens: { id: string; title: string }[] }[]): string {
  const general = rows.find((row) => row.name === "general") ?? rows.find((row) => row.scope === "global")
  if (!general) return "#/"
  const tab = general.screens.find((screen) => screen.id === "context" || screen.title.toLowerCase() === "context")
  return tab ? "#/product/context" : "#/"
}

export function agentSearchMeta(agent: { state?: string; lastEventAt?: string } | undefined, now = Date.now()): string {
  if (!agent) return "Agent"
  const state = agent.state === "running" ? "Running" : "Idle"
  const at = agent.lastEventAt ? Date.parse(agent.lastEventAt) : NaN
  if (!Number.isFinite(at)) return state
  return `${state} · last session ${ago(Math.round((now - at) / 1000))}`
}

export function searchingLabel(n: number): string {
  return searchLoadedLabel(n)
}

export function afterFile(body: { warning?: unknown }, notify: (text: string) => void): void {
  if (typeof body.warning === "string" && body.warning) notify(body.warning)
}

export function decidePayload(action: "approve" | "reject" | "requeue", id: string, seen: Seen, note?: string): Record<string, unknown> {
  return { action, id, seen, ...(note ? { note } : {}) }
}

export function choosePayload(id: string, option: string, hash: string, note?: string): Record<string, unknown> {
  return { action: "choose", id, option, hash, ...(note ? { note } : {}) }
}

export function domainForKind(rows: { name: string; owns?: string[] }[], kind: string): string | undefined {
  return rows.find((row) => row.owns?.includes(kind))?.name
}

export function filePayload(input: { kind: string; title: string; body: string; domain?: string; parent?: string; refs?: string[] }): Record<string, unknown> {
  return {
    action: "file", kind: input.kind, title: input.title, body: input.body,
    ...(input.domain ? { domain: input.domain } : {}),
    ...(input.parent ? { parent: input.parent } : {}),
    ...(input.refs?.length ? { refs: input.refs } : {}),
  }
}

export function rejectError(note: string): string | null {
  return note.trim() ? null : noteRequired
}

export const SEARCH_GROUPS = ["cards", "agents", "events"] as const

export type SetupPayload = { steps?: { id?: string; label?: string; done?: boolean }[]; done?: boolean; dismissed?: boolean }
export type SetupRow = { id: string; label: string; done: boolean; command?: string; link?: "context" | "spec" }
export type SetupCard = { mode: "hidden" | "steps" | "done"; count: number; rows: SetupRow[] }

const SETUP_HOW: { id: string; label: string; command?: string; link?: "context" | "spec" }[] = [
  { id: "domain", label: "Install a domain", command: "openboard domain install engineering" },
  { id: "focus", label: "Set the current focus", link: "context" },
  { id: "opencode", label: "Connect opencode", command: "openboard up" },
  { id: "spec", label: "File the first spec", link: "spec" },
  { id: "runner", label: "Start the runner", command: "openboard up" },
]

export function setupCard(payload: SetupPayload | null | undefined): SetupCard {
  const doneOf = new Map((payload?.steps ?? []).map((step) => [step.id, step.done === true]))
  const rows = SETUP_HOW.map((row) => ({ ...row, done: doneOf.get(row.id) === true }))
  const count = rows.filter((row) => row.done).length
  if (!payload || payload.dismissed) return { mode: "hidden", count, rows }
  if (payload.done || count === rows.length) return { mode: "done", count: rows.length, rows }
  return { mode: "steps", count, rows }
}

export function generalContextHash(_screens: { id: string }[] | undefined): string {
  return "#/product/context"
}
