import type { ActivityDay, ActivityFilter, ActivityRange, ActivityRow, SessionLogLine } from "@openboard/api"

export const ACTIVITY_RANGES = [
  { id: "24h", label: "24 h" },
  { id: "7d", label: "7 d" },
  { id: "30d", label: "30 d" },
] as const satisfies readonly { id: ActivityRange; label: string }[]

export const ACTIVITY_FILTERS = [
  { id: "all", label: "All" },
  { id: "you", label: "You" },
  { id: "agents", label: "Agents" },
  { id: "problems", label: "Problems" },
] as const satisfies readonly { id: ActivityFilter; label: string }[]

export type ActivityQueryState = { range: ActivityRange; filter: ActivityFilter; q: string }

export type ActivityLoadState = { generation: number; loadingMore: boolean; moreToken: number | null }

export function createActivityLoadState(): ActivityLoadState {
  return { generation: 0, loadingMore: false, moreToken: null }
}

export function beginLoad(state: ActivityLoadState): ActivityLoadState {
  return { generation: state.generation + 1, loadingMore: false, moreToken: null }
}

export function beginLoadMore(state: ActivityLoadState): ActivityLoadState | null {
  if (state.loadingMore) return null
  return { generation: state.generation, loadingMore: true, moreToken: state.generation }
}

export function finishLoadMore(state: ActivityLoadState, token: number): ActivityLoadState {
  if (state.moreToken !== null && state.moreToken !== token) return state
  return { ...state, loadingMore: false, moreToken: state.moreToken === token ? null : state.moreToken }
}

export type ActivityDayGroup = { day: string; items: number; costUsd: number; rows: ActivityRow[] }

export type HourBar = { minutes: number; height: number; stub: boolean }

export function hourChart(hours: { minutes: number }[]): { bars: HourBar[]; empty: boolean } {
  const peak = Math.max(0, ...hours.map((hour) => hour.minutes))
  if (peak <= 0) return { bars: hours.map((hour) => ({ minutes: hour.minutes, height: 0, stub: true })), empty: true }
  return {
    empty: false,
    bars: hours.map((hour) => ({
      minutes: hour.minutes,
      stub: hour.minutes <= 0,
      height: hour.minutes <= 0 ? 0 : Math.round(hour.minutes / peak * 100),
    })),
  }
}

export function activityHourBars(summary: { hours?: { count: number; minutes: number }[]; perHour?: number[] } | null | undefined): HourBar[] {
  const hours = summary?.hours ?? (summary?.perHour ?? []).map((count) => ({ count, minutes: count }))
  const padded = Array.from({ length: 24 }, (_, index) => hours[index] ?? { minutes: 0 })
  return hourChart(padded).bars
}

export type SessionLogEntry =
  | { kind: "text"; id: string; text: string }
  | { kind: "reasoning"; id: string; text: string; ms?: number }
  | { kind: "tool"; id: string; tool: string; status: string; target?: string; ms?: number; exit?: number; err?: string; input?: string; output?: string; diff?: string }
  | { kind: "step"; id: string; n: number; tokens?: { input?: number; output?: number }; cost?: number }
  | { kind: "cap"; id: string }

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ""
  return value ?? ""
}

function rangeOf(value: string): ActivityRange {
  return value === "7d" || value === "30d" ? value : "24h"
}

function filterOf(value: string): ActivityFilter {
  return value === "you" || value === "agents" || value === "problems" ? value : "all"
}

export function parseActivityQuery(input?: Record<string, string | string[] | undefined>): ActivityQueryState {
  const source = input ?? {}
  return { range: rangeOf(first(source.range)), filter: filterOf(first(source.filter)), q: first(source.q) }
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

export type ActivityRouteState = { query: ActivityQueryState; session: string | null; card: string | null }

export const DEFAULT_ACTIVITY_ROUTE: ActivityRouteState = { query: { range: "24h", filter: "all", q: "" }, session: null, card: null }

export function reconcileActivityRoute(prev: ActivityRouteState, incoming: ActivityRouteState, draftText: string): { queryChanged: boolean; qChanged: boolean; text: string } {
  const qChanged = prev.query.q !== incoming.query.q
  const queryChanged = prev.query.range !== incoming.query.range || prev.query.filter !== incoming.query.filter || qChanged
  return { queryChanged, qChanged, text: qChanged ? incoming.query.q : draftText }
}

export function nextActivitySyncAction(
  prevIncoming: ActivityRouteState,
  incoming: ActivityRouteState,
  local: ActivityRouteState,
  draftText = local.query.q,
  pendingWrite: ActivityRouteState | null = null,
): { action: "apply-incoming"; queryChanged: boolean; qChanged: boolean; text: string } | { action: "ack-local" } | { action: "set-params"; params: Record<string, string> } | { action: "noop" } {
  const incomingKey = JSON.stringify(incoming)
  if (pendingWrite && JSON.stringify(pendingWrite) === incomingKey) return { action: "ack-local" }
  const prevKey = JSON.stringify(prevIncoming)
  if (prevKey !== incomingKey) {
    const rec = reconcileActivityRoute(prevIncoming, incoming, draftText)
    return { action: "apply-incoming", queryChanged: rec.queryChanged, qChanged: rec.qChanged, text: rec.text }
  }
  const next = activityRouteParams(local.query, local.session, local.card)
  const current = activityRouteParams(incoming.query, incoming.session, incoming.card)
  if (next.range === current.range && next.filter === current.filter && next.q === current.q && next.session === current.session && next.card === current.card) {
    return { action: "noop" }
  }
  return { action: "set-params", params: next }
}

export function readActivityRoute(input?: Record<string, string | string[] | undefined>): ActivityRouteState {
  const source = input ?? {}
  const session = first(source.session)
  const card = first(source.card)
  return { query: parseActivityQuery(source), session: session || null, card: card || null }
}

export function activityRouteParams(query: ActivityQueryState, session: string | null, card: string | null): Record<string, string> {
  const next = serializeActivityParams(query, session, card)
  return { range: next.range ?? "", filter: next.filter ?? "", q: next.q ?? "", session: next.session ?? "", card: next.card ?? "" }
}

function toolOnly(row: ActivityRow): boolean {
  return row.kind === "tool" || /used a tool/i.test(row.summary)
}

export function groupActivityByDay(rows: ActivityRow[], days: ActivityDay[]): ActivityDayGroup[] {
  const known = new Set(days.map((day) => day.day))
  const groups: ActivityDayGroup[] = []
  for (const row of rows) {
    if (toolOnly(row)) continue
    const last = groups.at(-1)
    if (!last || last.day !== row.day) {
      const match = days.find((day) => day.day === row.day)
      groups.push({
        day: row.day,
        items: match?.items ?? 1,
        costUsd: match?.costUsd ?? row.costUsd ?? 0,
        rows: [row],
      })
      continue
    }
    last.rows.push(row)
    if (!known.has(row.day)) {
      last.items += 1
      if (row.costUsd) last.costUsd += row.costUsd
    }
  }
  return groups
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

export function formatActivitySentence(row: ActivityRow): string {
  const name = row.who?.name || row.actor || "Someone"
  if (row.signal && row.card) return `${name} created ${row.card} from signal ${row.signal}`
  if (row.kind === "runner" && row.eventCount > 1) return `${row.summary} ×${row.eventCount}`
  if (row.card) return `${name} ${activityVerb(row.verb)} ${row.title ? `${row.card} ${row.title}` : row.card}`
  const summary = row.summary || "updated the board"
  return summary.startsWith(name) ? summary : `${name} ${summary}`
}

export function formatCostUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0.00"
  return `$${value.toFixed(2)}`
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ""
  if (ms < 1000) return `${Math.round(ms)} ms`
  const seconds = ms / 1000
  const body = seconds >= 10 ? String(Math.round(seconds)) : seconds.toFixed(1).replace(/\.0$/, "")
  return `${body} s`
}

export function formatDayHeading(day: string, today: string): string {
  if (day === today) return "Today"
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  if (day === yesterday) return "Yesterday"
  return day
}

export type FetchedSessionLog = { next: number; lines: SessionLogLine[]; reset?: boolean; gen?: string; legacy?: boolean }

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
  at: number,
  prior: SessionLogLine[],
  from: number,
  page: FetchedSessionLog,
  replace: boolean,
  priorGen = "",
): { cursor: number; lines: SessionLogLine[]; retryMore: boolean } {
  if (page.legacy) return { cursor: 0, lines: replace ? page.lines.slice() : mergeSessionLogLines(prior, page.lines, false), retryMore: false }
  const genChanged = Boolean(priorGen && page.gen && page.gen !== priorGen)
  if (replace || page.reset || genChanged) return { cursor: page.next, lines: page.lines.slice(), retryMore: false }
  const behind = at > from || page.next < at || (page.next === at && !page.lines.length)
  if (behind) return { cursor: at, lines: updateRunningTools(prior, page.lines), retryMore: at > from && page.next > at }
  return { cursor: Math.max(at, page.next), lines: mergeSessionLogLines(prior, page.lines, false), retryMore: false }
}

export function mergeSessionLogLines(prior: SessionLogLine[], incoming: SessionLogLine[], reset: boolean): SessionLogLine[] {
  if (reset) return incoming.slice()
  const out = prior.slice()
  for (const line of incoming) {
    if (line.type === "tool") {
      const index = out.findIndex((row) => row.id === line.id && row.type === "tool")
      if (index >= 0) {
        const prev = out[index]
        if (prev && prev.type === "tool") out[index] = { ...prev, ...line }
        continue
      }
    }
    out.push(line)
  }
  return out
}

function defined<T extends Record<string, unknown>>(value: T): Partial<T> {
  const out: Partial<T> = {}
  for (const key of Object.keys(value) as (keyof T)[]) {
    if (value[key] !== undefined) out[key] = value[key]
  }
  return out
}

export function parseSessionLogEntries(lines: SessionLogLine[]): SessionLogEntry[] {
  const entries: SessionLogEntry[] = []
  const index = new Map<string, number>()
  for (const line of lines) {
    const key = `${line.type}:${line.id}`
    if (line.type === "text" || line.type === "reasoning") {
      const at = index.get(key)
      if (at === undefined) {
        index.set(key, entries.length)
        entries.push(line.type === "text"
          ? { kind: "text", id: line.id, text: line.add ?? "" }
          : { kind: "reasoning", id: line.id, text: line.add ?? "", ...(typeof line.ms === "number" ? { ms: line.ms } : {}) })
        continue
      }
      const prev = entries[at]
      if (prev && (prev.kind === "text" || prev.kind === "reasoning")) {
        prev.text += line.add ?? ""
        if (prev.kind === "reasoning" && line.type === "reasoning" && typeof line.ms === "number") prev.ms = line.ms
      }
      continue
    }
    if (line.type === "tool") {
      const next: SessionLogEntry = {
        kind: "tool",
        id: line.id,
        tool: line.tool,
        status: line.status,
        ...defined({ target: line.target, ms: line.ms, exit: line.exit, err: line.err, input: line.input, output: line.output, diff: line.diff }),
      }
      const at = index.get(key)
      if (at === undefined) {
        index.set(key, entries.length)
        entries.push(next)
      } else {
        const prev = entries[at]
        if (prev?.kind === "tool") entries[at] = { ...prev, ...defined(next as unknown as Record<string, unknown>) } as SessionLogEntry
      }
      continue
    }
    if (line.type === "step") {
      entries.push({ kind: "step", id: line.id, n: line.n, ...(line.tokens ? { tokens: line.tokens } : {}), ...(typeof line.cost === "number" ? { cost: line.cost } : {}) })
      continue
    }
    if (line.type === "cap") entries.push({ kind: "cap", id: line.id })
  }
  return entries
}
