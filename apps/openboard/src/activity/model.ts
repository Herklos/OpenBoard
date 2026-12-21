import type { ActivityDay, ActivityFilter, ActivityRange, ActivityRow, SessionLogLine } from "@openboard/api"

export const ACTIVITY_RANGES = [
  { id: "24h", label: "24 h" }, { id: "7d", label: "7 d" }, { id: "30d", label: "30 d" },
] as const satisfies readonly { id: ActivityRange; label: string }[]

export const ACTIVITY_FILTERS = [
  { id: "all", label: "All" }, { id: "you", label: "You" }, { id: "agents", label: "Agents" }, { id: "problems", label: "Problems" },
] as const satisfies readonly { id: ActivityFilter; label: string }[]

export type ActivityQueryState = { range: ActivityRange; filter: ActivityFilter; q: string }
export type ActivityLoadState = { generation: number; loadingMore: boolean; moreToken: number | null }
export type ActivityDayGroup = { day: string; items: number; costUsd: number; rows: ActivityRow[] }
export type HourBar = { minutes: number; height: number; stub: boolean }
export type ActivityRouteState = { query: ActivityQueryState; session: string | null; card: string | null }
export type FetchedSessionLog = { next: number; lines: SessionLogLine[]; reset?: boolean; gen?: string; legacy?: boolean }
export type SessionLogEntry =
  | { kind: "text"; id: string; text: string }
  | { kind: "reasoning"; id: string; text: string; ms?: number }
  | { kind: "tool"; id: string; tool: string; status: string; target?: string; ms?: number; exit?: number; err?: string; input?: string; output?: string; diff?: string; cmd?: string }
  | { kind: "step"; id: string; n: number; tokens?: { input?: number; output?: number }; cost?: number }
  | { kind: "cap"; id: string }

export const createActivityLoadState = (): ActivityLoadState => ({ generation: 0, loadingMore: false, moreToken: null })
export const beginLoad = (state: ActivityLoadState): ActivityLoadState => ({ generation: state.generation + 1, loadingMore: false, moreToken: null })
export const beginLoadMore = (state: ActivityLoadState): ActivityLoadState | null =>
  state.loadingMore ? null : { generation: state.generation, loadingMore: true, moreToken: state.generation }
export const finishLoadMore = (state: ActivityLoadState, token: number): ActivityLoadState =>
  state.moreToken !== null && state.moreToken !== token ? state : { ...state, loadingMore: false, moreToken: state.moreToken === token ? null : state.moreToken }

export function hourChart(hours: { minutes: number }[]): { bars: HourBar[]; empty: boolean } {
  const peak = Math.max(0, ...hours.map((h) => h.minutes)), empty = peak <= 0
  return { empty, bars: hours.map((h) => ({ minutes: h.minutes, height: !empty && h.minutes > 0 ? Math.round(h.minutes / peak * 100) : 0, stub: empty || h.minutes <= 0 })) }
}
export function activityHourBars(summary: { hours?: { count: number; minutes: number }[]; perHour?: number[] } | null | undefined): HourBar[] {
  const hours = summary?.hours ?? (summary?.perHour ?? []).map((count) => ({ count, minutes: count }))
  return hourChart(Array.from({ length: 24 }, (_, i) => hours[i] ?? { minutes: 0 })).bars
}

const first = (v: string | string[] | undefined) => Array.isArray(v) ? v[0] ?? "" : v ?? ""
const rangeOf = (v: string): ActivityRange => v === "7d" || v === "30d" ? v : "24h"
const filterOf = (v: string): ActivityFilter => v === "you" || v === "agents" || v === "problems" ? v : "all"
const jeq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function parseActivityQuery(input?: Record<string, string | string[] | undefined>): ActivityQueryState {
  const s = input ?? {}
  return { range: rangeOf(first(s.range)), filter: filterOf(first(s.filter)), q: first(s.q) }
}
export function serializeActivityParams(query: ActivityQueryState, session: string | null, card: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (query.range !== "24h") out.range = query.range
  if (query.filter !== "all") out.filter = query.filter
  if (query.q) out.q = query.q
  if (session) out.session = session
  if (card) out.card = card
  return out
}
export const DEFAULT_ACTIVITY_ROUTE: ActivityRouteState = { query: { range: "24h", filter: "all", q: "" }, session: null, card: null }
export function reconcileActivityRoute(prev: ActivityRouteState, incoming: ActivityRouteState, draftText: string) {
  const qChanged = prev.query.q !== incoming.query.q
  return { queryChanged: prev.query.range !== incoming.query.range || prev.query.filter !== incoming.query.filter || qChanged, qChanged, text: qChanged ? incoming.query.q : draftText }
}
export function nextActivitySyncAction(
  prevIncoming: ActivityRouteState, incoming: ActivityRouteState, local: ActivityRouteState,
  draftText = local.query.q, pendingWrite: ActivityRouteState | null = null,
): { action: "apply-incoming"; queryChanged: boolean; qChanged: boolean; text: string } | { action: "ack-local" } | { action: "set-params"; params: Record<string, string> } | { action: "push-params"; params: Record<string, string> } | { action: "noop" } {
  if (pendingWrite && jeq(pendingWrite, incoming)) return { action: "ack-local" }
  if (!jeq(prevIncoming, incoming)) {
    const rec = reconcileActivityRoute(prevIncoming, incoming, draftText)
    return { action: "apply-incoming", queryChanged: rec.queryChanged, qChanged: rec.qChanged, text: rec.text }
  }
  const next = activityRouteParams(local.query, local.session, local.card)
  const cur = activityRouteParams(incoming.query, incoming.session, incoming.card)
  if (jeq(next, cur)) return { action: "noop" }
  if (next.card && next.card !== cur.card) return { action: "push-params", params: next }
  return { action: "set-params", params: next }
}
export function readActivityRoute(input?: Record<string, string | string[] | undefined>): ActivityRouteState {
  const s = input ?? {}, session = first(s.session), card = first(s.card)
  return { query: parseActivityQuery(s), session: session || null, card: card || null }
}
export function activityRouteParams(query: ActivityQueryState, session: string | null, card: string | null): Record<string, string> {
  const n = serializeActivityParams(query, session, card)
  return { range: n.range ?? "", filter: n.filter ?? "", q: n.q ?? "", session: n.session ?? "", card: n.card ?? "" }
}

const toolOnly = (row: ActivityRow) => row.kind === "tool" || /used a tool/i.test(row.summary)
export function groupActivityByDay(rows: ActivityRow[], days: ActivityDay[]): ActivityDayGroup[] {
  const known = new Set(days.map((d) => d.day)), groups: ActivityDayGroup[] = []
  for (const row of rows) {
    if (toolOnly(row)) continue
    const last = groups.at(-1)
    if (!last || last.day !== row.day) {
      const match = days.find((d) => d.day === row.day)
      groups.push({ day: row.day, items: match?.items ?? 1, costUsd: match?.costUsd ?? row.costUsd ?? 0, rows: [row] })
      continue
    }
    last.rows.push(row)
    if (!known.has(row.day)) { last.items += 1; if (row.costUsd) last.costUsd += row.costUsd }
  }
  return groups
}

const ACTIVITY_VERB: Record<string, string> = { worked: "worked on", held: "asked about", handed: "left a handoff on" }
export const activityVerb = (verb: string | undefined) => !verb ? "updated" : ACTIVITY_VERB[verb] ?? verb
export function formatActivitySentence(row: ActivityRow): string {
  const name = row.who?.name || row.actor || "Someone"
  if (row.signal && row.card) return `${name} created ${row.card} from signal ${row.signal}`
  if (row.kind === "runner" && row.eventCount > 1) return `${row.summary} ×${row.eventCount}`
  if (row.card) return `${name} ${activityVerb(row.verb)} ${row.title ? `${row.card} ${row.title}` : row.card}`
  const summary = row.summary || "updated the board"
  return summary.startsWith(name) ? summary : `${name} ${summary}`
}
export const formatCostUsd = (value: number) => !Number.isFinite(value) ? "$0.00" : `$${value.toFixed(2)}`
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ""
  if (ms < 1000) return `${Math.round(ms)} ms`
  const s = ms / 1000
  return `${s >= 10 ? Math.round(s) : s.toFixed(1).replace(/\.0$/, "")} s`
}
export function formatDayHeading(day: string, today: string): string {
  if (day === today) return "Today"
  return day === new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) ? "Yesterday" : day
}
export const LEGACY_SESSION_NOTICE = "Older session — showing recorded tool calls only."
export function sessionGateNotice(gates: { text: boolean; reasoning: boolean; output: boolean }): string {
  const hidden = [gates.text ? "" : "agent messages", gates.reasoning ? "" : "thinking", gates.output ? "" : "tool output"].filter(Boolean)
  return hidden.length ? `Hidden: ${hidden.join(", ")}. Add them to observability.show in .board/config.yaml.` : ""
}

function updateRunningTools(prior: SessionLogLine[], page: SessionLogLine[]): SessionLogLine[] {
  const upd = new Map<string, SessionLogLine>()
  for (const line of page) if (line.type === "tool") upd.set(line.id, line)
  if (!upd.size) return prior
  let hit = false
  const rows = prior.map((line) => {
    if (line.type !== "tool" || line.status !== "running") return line
    const next = upd.get(line.id)
    if (!next || next.type !== "tool") return line
    hit = true
    return { ...line, ...next }
  })
  return hit ? rows : prior
}
export function mergeFetchedSessionLog(
  at: number, prior: SessionLogLine[], from: number, page: FetchedSessionLog, replace: boolean, priorGen = "",
): { cursor: number; lines: SessionLogLine[]; retryMore: boolean } {
  if (page.legacy) return { cursor: 0, lines: replace ? page.lines.slice() : mergeSessionLogLines(prior, page.lines, false), retryMore: false }
  if (replace || page.reset || Boolean(priorGen && page.gen && page.gen !== priorGen)) return { cursor: page.next, lines: page.lines.slice(), retryMore: false }
  if (at > from || page.next < at || (page.next === at && !page.lines.length)) {
    return { cursor: at, lines: updateRunningTools(prior, page.lines), retryMore: at > from && page.next > at }
  }
  return { cursor: Math.max(at, page.next), lines: mergeSessionLogLines(prior, page.lines, false), retryMore: false }
}
export function mergeSessionLogLines(prior: SessionLogLine[], incoming: SessionLogLine[], reset: boolean): SessionLogLine[] {
  if (reset) return incoming.slice()
  const out = prior.slice()
  for (const line of incoming) {
    if (line.type === "tool") {
      const i = out.findIndex((row) => row.id === line.id && row.type === "tool")
      if (i >= 0) { out[i] = { ...out[i], ...line } as SessionLogLine; continue }
    }
    out.push(line)
  }
  return out
}

function defined<T extends Record<string, unknown>>(value: T): Partial<T> {
  const out: Partial<T> = {}
  for (const key of Object.keys(value) as (keyof T)[]) if (value[key] !== undefined) out[key] = value[key]
  return out
}
export function parseSessionLogEntries(lines: SessionLogLine[]): SessionLogEntry[] {
  const entries: SessionLogEntry[] = [], index = new Map<string, number>()
  for (const line of lines) {
    const key = `${line.type}:${line.id}`, at = index.get(key)
    if (line.type === "text" || line.type === "reasoning") {
      if (at === undefined) {
        index.set(key, entries.length)
        entries.push(line.type === "text"
          ? { kind: "text", id: line.id, text: line.add ?? "" }
          : { kind: "reasoning", id: line.id, text: line.add ?? "", ...(typeof line.ms === "number" ? { ms: line.ms } : {}) })
      } else {
        const prev = entries[at]
        if (prev && (prev.kind === "text" || prev.kind === "reasoning")) {
          prev.text += line.add ?? ""
          if (prev.kind === "reasoning" && line.type === "reasoning" && typeof line.ms === "number") prev.ms = line.ms
        }
      }
      continue
    }
    if (line.type === "tool") {
      const next = { kind: "tool" as const, id: line.id, tool: line.tool, status: line.status, ...defined({ target: line.target, ms: line.ms, exit: line.exit, err: line.err, input: line.input, output: line.output, diff: line.diff, cmd: line.cmd }) }
      if (at === undefined) { index.set(key, entries.length); entries.push(next) }
      else if (entries[at]?.kind === "tool") entries[at] = { ...entries[at], ...next } as SessionLogEntry
      continue
    }
    if (line.type === "step") entries.push({ kind: "step", id: line.id, n: line.n, ...(line.tokens ? { tokens: line.tokens } : {}), ...(typeof line.cost === "number" ? { cost: line.cost } : {}) })
    else if (line.type === "cap") entries.push({ kind: "cap", id: line.id })
  }
  return entries
}
