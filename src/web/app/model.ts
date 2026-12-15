import { ago, composerKindLabel, needsApplies, noteRequired, searchLoadedLabel } from "../text.ts"

export type NeedRow = Record<string, unknown>
export type SectionId = "approval" | "blocked" | "question"
export type ActionSpec = { id: string; label: string; filled: boolean; needsNote: boolean }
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
}
export type SessionBlock = { session: string; verb: string; open: boolean; events: TimelineEvent[] }
export type CommitChip = { tone: "info" | "ok" | "danger"; text: string; copy?: string }
export type SearchHit = { group: "cards" | "agents" | "events"; id: string; title: string; record?: string }
export type Seen = { phase: string; step: string; pendingHash: string }

const PROVIDERS: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic", google: "Google", xai: "xAI" }

export function needSection(item: NeedRow): SectionId {
  if (item.gate === true) return "approval"
  if (item.seen && (item.seen as { phase?: unknown }).phase !== "held" && item.requeueable === true) return "question"
  if (item.requeueable === true || typeof item.blocked === "string") return "blocked"
  if (item.seen) return "approval"
  return "question"
}

const SECTION_LABEL: Record<SectionId, string> = { approval: "Approvals", blocked: "Blocked", question: "Questions" }

export function kindFilters(items: NeedRow[]): { id: string; label: string; count: number }[] {
  const counts: Record<SectionId, number> = { approval: 0, blocked: 0, question: 0 }
  for (const item of items) counts[needSection(item)]++
  const kinds: { id: string; label: string; count: number }[] = (["approval", "blocked", "question"] as const).filter((id) => counts[id] > 0)
    .map((id) => ({ id, label: SECTION_LABEL[id], count: counts[id] }))
  if (kinds.length > 1) kinds.unshift({ id: "all", label: "All", count: items.length })
  return kinds
}

export function homePill(item: NeedRow): string {
  if (String(item.kind ?? "") === "decision") return "decision"
  const section = needSection(item)
  if (section === "question") return "waiting"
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
    if (part.value === undefined || part.value === null || part.value === "") return []
    return [part.label ? `${part.value} ${part.label}` : String(part.value)]
  }).join(" · ")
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
  return `+${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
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

export function readOnlyCommands(item: NeedRow): string[] {
  if (Array.isArray(item.commands) && item.commands.length && item.commands.every((part) => typeof part === "string")) return item.commands as string[]
  if (typeof item.reply === "string" && item.reply) return [item.reply]
  return []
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

export function eventLine(event: TimelineEvent): string {
  const target = event.target ? ` ${event.target}` : ""
  const times = event.count && event.count > 1 ? ` ×${event.count}` : ""
  return `${event.verb}${target}${times}`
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

function asHit(group: SearchHit["group"], row: { id: string; title: string; record?: string }): SearchHit {
  return { group, id: row.id, title: row.title, ...(row.record ? { record: row.record } : {}) }
}

export function searchHits(
  q: string,
  cards: { id: string; title: string; record?: string }[],
  agents: { id: string; title: string; record?: string }[],
  events: { id: string; title: string; group?: "events"; record?: string }[],
): { hits: SearchHit[]; create?: string } {
  const query = q.trim().toLowerCase()
  const token = cardIdQuery(q)
  if (token) {
    const id = matchCardId(cards, token)
    if (id) {
      const card = cards.find((row) => row.id === id)!
      return { hits: [asHit("cards", card)] }
    }
  }
  if (!query) {
    return {
      hits: [
        ...cards.slice(0, 8).map((row) => asHit("cards", row)),
        ...agents.slice(0, 8).map((row) => asHit("agents", row)),
        ...events.slice(0, 8).map((row) => asHit("events", row)),
      ],
    }
  }
  const has = (id: string, title: string) => `${id} ${title}`.toLowerCase().includes(query)
  const hits: SearchHit[] = [
    ...cards.filter((row) => has(row.id, row.title)).map((row) => asHit("cards", row)),
    ...agents.filter((row) => has(row.id, row.title)).map((row) => asHit("agents", row)),
    ...events.filter((row) => has(row.id, row.title)).map((row) => asHit("events", row)),
  ]
  if (!hits.length) return { hits, create: `Create task “${q.trim()}”` }
  return { hits }
}

export function searchingLabel(n: number): string {
  return searchLoadedLabel(n)
}

export function afterFile(body: { warning?: unknown }, notify: (text: string) => void): void {
  if (typeof body.warning === "string" && body.warning) notify(body.warning)
}

export function fileKindLabel(kind: string): string {
  return `File ${composerKindLabel(kind).toLowerCase()}`
}

export function decidePayload(action: "approve" | "reject" | "requeue", id: string, seen: Seen, note?: string): Record<string, unknown> {
  return { action, id, seen, ...(note ? { note } : {}) }
}

export function choosePayload(id: string, option: string, hash: string, note?: string): Record<string, unknown> {
  return { action: "choose", id, option, hash, ...(note ? { note } : {}) }
}

export function filePayload(input: { kind: string; title: string; body: string; domain?: string; parent?: string }): Record<string, unknown> {
  return {
    action: "file", kind: input.kind, title: input.title, body: input.body,
    ...(input.domain ? { domain: input.domain } : {}),
    ...(input.parent ? { parent: input.parent } : {}),
  }
}

export function rejectError(note: string): string | null {
  return note.trim() ? null : noteRequired
}

export const SEARCH_GROUPS = ["cards", "agents", "events"] as const
