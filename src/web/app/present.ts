import { countPhrase, formatCost, formatTokenCount } from "../../text.ts"
import { duration } from "../text.ts"
import { eventSentence } from "../event-label.ts"
import type { TodayFacts } from "../live.ts"
import { homePill, humanDuration } from "./model.ts"

export type LiveEvent = { seq?: number; t: string; verb: string; target?: string; session?: string; reason?: string }
export type LiveAgent = {
  role: string
  state?: string
  why?: string
  card?: { id?: string; title?: string }
  model?: string
  provider?: string
  startedAt?: string
  lastEventAt?: string
  lease?: { expiresAt?: string }
  recentEvents?: LiveEvent[]
  session?: string
  reason?: string
}

export function metricText(value: number | "n/a" | "partial"): string {
  return value === "n/a" || value === "partial" ? value : String(value)
}

export function spendText(facts: TodayFacts): { value: string; sub: string } {
  const tokens = facts.tokens === "n/a" || facts.tokens === "partial" ? facts.tokens : `${formatTokenCount(facts.tokens)} tokens`
  const tokenSub = facts.tokens === "n/a" || facts.tokens === "partial" ? (facts.tokensReason || facts.tokens) : tokens
  if (typeof facts.spend === "number") return { value: formatCost(facts.spend), sub: tokenSub }
  return { value: facts.spend, sub: facts.spendReason || tokenSub }
}

export function formatElapsed(ms: number): string {
  return humanDuration(ms)
}

export function pageDate(now: Date): string {
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
  return `${days[now.getDay()]} ${now.getDate()} ${months[now.getMonth()]}`
}

export function leaseView(startedAt: string | undefined, expiresAt: string | undefined, now: number): { left: string; ratio: number; warn: boolean } {
  if (!expiresAt) return { left: "no lease", ratio: 0, warn: false }
  const end = Date.parse(expiresAt)
  const start = startedAt ? Date.parse(startedAt) : NaN
  if (!Number.isFinite(end)) return { left: "no lease", ratio: 0, warn: false }
  const leftMs = end - now
  const total = Number.isFinite(start) && end > start ? end - start : leftMs > 0 ? leftMs : 1
  const ratio = leftMs <= 0 ? 0 : Math.max(0, Math.min(1, leftMs / total))
  const left = leftMs <= 0 ? "expired" : `${formatElapsed(leftMs)} left`
  return { left, ratio, warn: ratio < 0.25 }
}

export function isActive(agent: { state?: string; why?: string }): boolean {
  return agent.state === "running" || (agent.why ?? "").startsWith("Waiting for you")
}

export function pushLiveEvent<T extends { session?: string; recentEvents?: LiveEvent[] }>(agents: T[], event: LiveEvent): T[] {
  if (!event.session) return agents
  let hit = false
  const next = agents.map((agent) => {
    if (agent.session !== event.session) return agent
    hit = true
    const prev = agent.recentEvents ?? []
    if (event.seq !== undefined && prev.some((row) => row.seq === event.seq)) return agent
    return { ...agent, recentEvents: [...prev, event].slice(-4) }
  })
  return hit ? next : agents
}

export function eventOffset(event: LiveEvent, startedAt: string | undefined): string {
  const start = startedAt ? Date.parse(startedAt) : NaN
  const at = Date.parse(event.t)
  if (!Number.isFinite(start) || !Number.isFinite(at)) return event.t.slice(11, 16)
  const seconds = Math.max(0, Math.floor((at - start) / 1000))
  const minutes = Math.floor(seconds / 60)
  return `+${minutes}:${String(seconds % 60).padStart(2, "0")}`
}

const HANDOFF_KEY = "openboard-handoff-seen"

export function handoffFresh(id: string, at: string): boolean {
  try { return localStorage.getItem(HANDOFF_KEY) !== `${id}@${at}` } catch { return true }
}

export function rememberHandoff(id: string, at: string): void {
  try { localStorage.setItem(HANDOFF_KEY, `${id}@${at}`) } catch { /* private mode */ }
}

export type BoardItem = {
  id: string
  title?: string
  kind?: string
  status?: string
  column?: string
  ageSeconds?: number
  role?: string
  owner_role?: string
  epic?: string
  blocked?: string | null
  waitingReason?: { kind?: string; text?: string }
  fields?: { acceptance?: number }
  gate?: boolean
  requeueable?: boolean
  seen?: { phase?: string } | null
}

export const BOARD_COLUMNS = [
  { id: "draft", label: "Draft" },
  { id: "ready", label: "Ready" },
  { id: "running", label: "Running" },
  { id: "needs_you", label: "Needs you" },
  { id: "done", label: "Done" },
] as const

const KIND_WORD: Record<string, string> = {
  task: "Tasks",
  spec_row: "Specs",
  spec: "Specs",
  epic: "Epics",
  decision: "Decisions",
}

export function placeColumn(item: { column?: string; status?: string; waitingReason?: { kind?: string } }): string {
  const column = item.column
  if (column === "done") return "done"
  if (column === "in_progress" || column === "in_review") return "running"
  if (column === "needs_you" || column === "held" || column === "failed") return "needs_you"
  if (item.waitingReason?.kind === "guard") return "needs_you"
  if (column === "queued" && item.status === "open") return "draft"
  if (column === "queued") return "ready"
  if (item.status === "done" || item.status === "cancelled") return "done"
  if (item.status === "open") return "draft"
  return "ready"
}

export function kindChips(items: { kind?: string }[]): { id: string; label: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const kind = item.kind || "task"
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const rows = [...counts.entries()].filter(([, count]) => count > 0).sort((a, b) => a[0] < b[0] ? -1 : 1)
  if (!rows.length) return []
  const all = rows.reduce((sum, [, count]) => sum + count, 0)
  return [
    { id: "all", label: `All ${all}`, count: all },
    ...rows.map(([id, count]) => ({ id, label: `${KIND_WORD[id] ?? id} ${count}`, count })),
  ]
}

export function reviewRows<T extends { column?: string; ageSeconds?: number }>(items: T[]): T[] {
  return items.filter((item) => item.column === "in_review").sort((a, b) => (b.ageSeconds ?? 0) - (a.ageSeconds ?? 0))
}

export function epicGroups<T extends { epic?: string; status?: string; column?: string }>(items: T[], titles: Map<string, string>): { id: string; title: string; done: number; total: number; items: T[] }[] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = item.epic ?? ""
    const list = groups.get(id) ?? []
    list.push(item)
    groups.set(id, list)
  }
  const ids = [...groups.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a < b ? -1 : 1))
  return ids.map((id) => {
    const rows = groups.get(id) ?? []
    const done = rows.filter((row) => row.status === "done" || row.column === "done").length
    return { id, title: id ? (titles.get(id) ?? id) : "No epic", done, total: rows.length, items: rows }
  })
}

export function progressBar(done: number, total: number): {
  role: "progressbar"
  "aria-label": string
  "aria-valuenow": number
  "aria-valuemin": number
  "aria-valuemax": number
} {
  return {
    role: "progressbar",
    "aria-label": `${done} of ${total}`,
    "aria-valuenow": done,
    "aria-valuemin": 0,
    "aria-valuemax": total,
  }
}

export function problemsLabel(problems: number | undefined): string {
  if (!problems) return "Problems"
  return `Problems ${formatTokenCount(problems)}`
}

export function eventLabel(count: number): string {
  return countPhrase(count, "event")
}

export type HourBar = { minutes: number; height: number; stub: boolean }

export function hourChart(hours: { minutes: number }[]): { bars: HourBar[]; empty: boolean; peak: string } {
  const peak = Math.max(0, ...hours.map((hour) => hour.minutes))
  if (peak <= 0) return { bars: hours.map((hour) => ({ minutes: hour.minutes, height: 0, stub: true })), empty: true, peak: "" }
  return {
    empty: false,
    peak: humanDuration(peak * 60_000),
    bars: hours.map((hour) => ({
      minutes: hour.minutes,
      stub: hour.minutes <= 0,
      height: hour.minutes <= 0 ? 0 : Math.round(hour.minutes / peak * 100),
    })),
  }
}

export function hourBars(counts: number[]): { count: number; height: number }[] | null {
  if (counts.filter((count) => count > 0).length < 2) return null
  const peak = Math.max(...counts)
  return counts.map((count) => ({ count, height: Math.round(count / peak * 100) }))
}

export function hourAxis(count: number, now = new Date()): string[] {
  if (count === 24) {
    const marks = [0, 6, 12, 18, 23]
    return marks.map((index, place) => {
      if (place === marks.length - 1) return "Now"
      const at = new Date(now.getTime() - (count - 1 - index) * 3_600_000)
      return `${String(at.getUTCHours()).padStart(2, "0")}:00`
    })
  }
  return count > 1 ? ["", "Now"] : ["Now"]
}

export function toolFold(tools: { total: number; byName: Record<string, number> }): string {
  const parts = Object.entries(tools.byName).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  const names = parts.map(([name, count]) => `${name} ${count}`).join(" · ")
  return names ? `${countPhrase(tools.total, "tool call")} · ${names}` : countPhrase(tools.total, "tool call")
}

function prettyDay(iso: string): string {
  const at = new Date(iso)
  if (!Number.isFinite(at.getTime())) return ""
  return at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(/,/g, "")
}

export function dayHeading(day: string, now = new Date()): string {
  const pretty = prettyDay(`${day}T12:00:00Z`) || day
  const today = now.toISOString().slice(0, 10)
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)
  if (day === today) return `Today · ${pretty}`
  if (day === yesterday) return `Yesterday · ${pretty}`
  return pretty
}

export function lastActivityCopy(iso: string | undefined, range: string): { title: string; body: string } {
  const window = range === "7d" ? "7 days" : range === "30d" ? "30 days" : "24 hours"
  const title = `Nothing in the last ${window}`
  const idle = "Agents are idle and no one changed a card."
  if (!iso) return { title, body: idle }
  const date = prettyDay(iso)
  if (!date) return { title, body: idle }
  return { title, body: `${idle} The last item was ${date} at ${new Date(iso).toISOString().slice(11, 16)}.` }
}

export function sessionsCaption(summary: { sessions: number; mostlyRole?: string | null; mostActiveRole: string | null; peak?: { minutes: number }; lastActivityAt?: string }): string {
  if (summary.sessions === 0 && summary.lastActivityAt) {
    const pretty = prettyDay(summary.lastActivityAt)
    return pretty ? `Last one ${pretty}` : ""
  }
  const role = summary.mostlyRole && summary.mostlyRole !== "owner" ? summary.mostlyRole : ""
  if (!role) return ""
  if (summary.sessions === 1 && (summary.peak?.minutes ?? 0) > 0) return `${role} · ${humanDuration(summary.peak!.minutes * 60_000)}`
  return `Mostly ${role}`
}

const ACTIVITY_VERB: Record<string, string> = {
  worked: "worked on",
  approved: "approved",
  created: "created",
  held: "asked about",
  edited: "edited",
  handed: "left a handoff on",
}

export function activityVerb(verb: string | undefined): string {
  if (!verb) return "updated"
  return ACTIVITY_VERB[verb] ?? verb
}

export function usageName(name: string): { model: string; provider: string } {
  const raw = name.trim()
  const missing = !raw || /not reported/i.test(raw) || /^n\/a\b/i.test(raw)
  if (missing) return { model: "not reported", provider: "not reported" }
  if (!raw.includes("/")) return { model: raw, provider: "not reported" }
  const slash = raw.indexOf("/")
  const provider = raw.slice(0, slash).trim()
  const model = raw.slice(slash + 1).trim()
  const bad = (part: string) => !part || /^n\/a\b/i.test(part) || /not reported/i.test(part)
  return {
    model: bad(model) ? "not reported" : model,
    provider: bad(provider) ? "not reported" : provider,
  }
}

export function tokenHeadline(usage: unknown): { text: string; reason?: string; exact?: number } {
  if (!usage || typeof usage !== "object") return shownStat(usage)
  const rows = Object.values((usage as { byModel?: Record<string, { total?: unknown }> }).byModel ?? {})
  const totals = rows.map((row) => row.total).filter((value): value is number => typeof value === "number" && Number.isFinite(value))
  if (!totals.length) return { text: "n/a" }
  const exact = totals.reduce((sum, value) => sum + value, 0)
  return { text: formatTokenCount(exact), exact }
}

export function medianMs(values: unknown[]): number | undefined {
  const nums = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0).sort((a, b) => a - b)
  if (!nums.length) return
  const mid = Math.floor(nums.length / 2)
  return nums.length % 2 ? nums[mid] : (nums[mid - 1]! + nums[mid]!) / 2
}

export function timeEmpty(parts: number[]): boolean {
  return parts.every((part) => part < 1000)
}

export function shownStat(value: unknown): { text: string; reason?: string } {
  if (typeof value === "number" && Number.isFinite(value)) return { text: formatTokenCount(value) }
  if (typeof value === "string") {
    const hit = /^n\/a(?:\s*\((.*)\))?$/.exec(value.trim())
    if (hit) return { text: "n/a", ...(hit[1] ? { reason: hit[1] } : {}) }
    if (value.trim()) return { text: value }
  }
  return { text: "n/a" }
}

export function usagePartial(row: Record<string, unknown> | undefined): boolean {
  if (!row) return false
  const values = Object.values(row)
  return values.some((value) => typeof value === "string" && value.startsWith("n/a"))
}

export function windowRange(count: number, scrollTop: number, height: number, row: number): { start: number; end: number } {
  const start = Math.max(0, Math.floor(scrollTop / Math.max(1, row)))
  const visible = Math.ceil(height / Math.max(1, row))
  return { start, end: Math.min(count, start + visible + 10) }
}

export function moveRow(index: number, count: number, key: string): number {
  if (count <= 0) return 0
  if (key === "j") return Math.min(count - 1, index + 1)
  if (key === "k") return Math.max(0, index - 1)
  return index
}

export function ageText(seconds: number | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return ""
  if (seconds < 60) return `${Math.floor(seconds)} s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`
  if (seconds < 172800) return "yesterday"
  return `${Math.floor(seconds / 86400)} d`
}

const WAITING_COLUMNS = new Set(["queued", "held", "failed", "needs_you"])

export function timelineLine(row: { sentence?: string; verb?: string; record?: string | null; actor?: string; reason?: string }): string {
  const sentence = (row.sentence ?? "").trim()
  const actor = (row.actor ?? "").trim()
  const verb = (row.verb ?? "").trim()
  const target = typeof row.record === "string" ? row.record.trim() : ""
  const raw = sentence && sentence !== actor ? sentence : [verb, target].filter(Boolean).join(" ")
  if (!raw) return ""
  return eventSentence({ verb, sentence: raw, record: row.record, reason: row.reason })
}

export function runningEmpty(agents: { state?: string; why?: string }[]): string {
  const why = agents.filter((agent) => agent.state !== "running" && agent.why?.includes("can't start")).map((agent) => agent.why)
  return why.length ? `No agent is running. ${why.join(" ")}` : "No agent is running."
}

export function metaLine(item: BoardItem): string {
  const waiting = item.waitingReason?.text?.trim()
  if (waiting && WAITING_COLUMNS.has(item.column ?? "")) return waiting
  if (item.blocked) return item.blocked
  return [item.owner_role || item.role, ageText(item.ageSeconds)].filter(Boolean).join(" · ")
}

function partialNote(missing: unknown): string | undefined {
  if (typeof missing !== "number" || missing <= 0) return
  const sessions = missing === 1 ? "1 session" : `${missing} sessions`
  return `partial: ${sessions} without usage`
}

export function statsTiles(view: {
  finished?: { count?: number; medianMs?: unknown; byKind?: Record<string, number> }
  usage?: { total?: { total?: unknown; cost?: unknown; missingTokens?: unknown; missingCost?: unknown } } | string
}): { cards: string; kinds: string; cycle: string; cycleNote?: string; tokens: string; tokenNote?: string; spend: string; spendNote?: string } {
  const finished = view.finished
  const cards = String(finished?.count ?? 0)
  const kinds = Object.entries(finished?.byKind ?? {}).map(([kind, n]) => `${n} ${kind}`).join(", ")
  const cycleRaw = finished?.medianMs
  const cycle = typeof cycleRaw === "number" ? duration(cycleRaw) : "n/a"
  const cycleNote = typeof cycleRaw === "number" ? undefined : shownStat(cycleRaw).reason
  const usage = view.usage && typeof view.usage === "object" ? view.usage : undefined
  const total = usage?.total
  const tokens = !usage ? shownStat(view.usage) : typeof total?.total === "number" ? { text: formatTokenCount(total.total) } : shownStat(total?.total)
  const spend = !usage ? shownStat(view.usage) : typeof total?.cost === "number" ? { text: formatCost(total.cost) } : shownStat(total?.cost)
  const tokenNote = partialNote(total?.missingTokens)
  const spendNote = partialNote(total?.missingCost)
  return {
    cards,
    kinds,
    cycle,
    ...(cycleNote ? { cycleNote } : {}),
    tokens: tokens.text,
    ...(tokenNote ? { tokenNote } : {}),
    spend: spend.text,
    ...(spendNote ? { spendNote } : {}),
  }
}

export function recordsQuery(kinds: string[], statuses: string[] = []): string {
  const q = new URLSearchParams()
  if (kinds.length) q.set("kind", kinds.join(","))
  if (statuses.length) q.set("status", statuses.join(","))
  const text = q.toString()
  return `/api/view/records${text ? `?${text}` : ""}`
}

export function pillKind(item: BoardItem): string {
  if (item.waitingReason?.kind === "guard") return "blocked"
  if (item.column === "in_review") return "review"
  if (item.column === "held" || item.column === "failed") return "blocked"
  if (item.column === "needs_you") return homePill(item)
  if (item.column === "in_progress") return "running"
  if (item.column === "done" || item.status === "done") return "done"
  if (item.status === "approved") return "approved"
  if (placeColumn(item) === "draft") return "draft"
  return "waiting"
}

export function criteriaCount(item: BoardItem): number | undefined {
  const value = item.fields?.acceptance
  return typeof value === "number" ? value : undefined
}
