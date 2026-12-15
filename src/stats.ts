// Journal timings. Pure: no lock, no server, no snapshot write. Missing endpoints are "n/a (<reason>)", never 0.
import type { BoardEvent } from "./events.ts"
import { localDayStart, localTime } from "./clock.ts"
import type { UsageWarn } from "./config.ts"
import type { TokenUse } from "./cause.ts"
import { countPhrase, formatCost, formatTokenCount } from "./text.ts"

export const STATS_KEYS = ["window", "tasksPerHour", "parallelism", "held", "requeued", "tasks", "finished", "chart", "roles", "ownerFiled", "gates", "usage"] as const
export const USAGE_KEYS = ["sessions", "input", "output", "reasoning", "cacheRead", "total", "cost"] as const
export const TASK_KEYS = ["id", "waitMs", "buildMs", "reviewWaitMs", "reviewMs", "totalMs", "humanMs"] as const
export const ROLE_KEYS = ["sessions", "occupied", "idle", "limit", "failures", "rejections", "cycleMs"] as const
export const PARALLEL_KEYS = ["max", "average"] as const

export type StatValue = number | string
export type TaskStats = {
  id: string
  waitMs: StatValue
  buildMs: StatValue
  reviewWaitMs: StatValue
  reviewMs: StatValue
  totalMs: StatValue
  humanMs: StatValue
}
export type RoleStats = {
  sessions: number
  occupied: StatValue
  idle: number
  limit: number
  failures: Record<string, number>
  rejections: number
  cycleMs: StatValue
}
export type Parallel = { max: number; average: number }
type GateStats = { owner: number; policy: number }
export type UsageRow = {
  sessions: number
  input: StatValue
  output: StatValue
  reasoning: StatValue
  cacheRead: StatValue
  total: StatValue
  cost: StatValue
  /** Sessions in the row with no token count. Set only when some other session did report tokens. */
  missingTokens?: number
  /** Sessions in the row with no cost. Set only when some other session did report a cost. */
  missingCost?: number
}
export type UsageStats = { byRole: Record<string, UsageRow>; byModel: Record<string, UsageRow>; byProvider: Record<string, UsageRow>; total: UsageRow }
export type FinishedStats = { count: number; medianMs: StatValue; byKind: Record<string, number> }
export type StatsChart = {
  days: number[]
  timeMs: { working: number; you: number; merge: number; held: number }
  occupancy: number[]
  maxParallel: number
}
export type BoardStats = {
  window: { since: string; until: string } | string
  tasksPerHour: StatValue
  parallelism: Record<string, Parallel | string> | string
  held: StatValue
  requeued: StatValue
  tasks: TaskStats[]
  finished: FinishedStats
  chart: StatsChart
  roles: Record<string, RoleStats> | string
  ownerFiled: Record<string, number>
  gates: Record<string, GateStats>
  usage: UsageStats | string
}

const na = (reason: string): string => `n/a (${reason})`
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const msOf = (ts: unknown): number | undefined => {
  if (typeof ts !== "string") return
  const n = Date.parse(ts)
  return Number.isFinite(n) ? n : undefined
}
const round6 = (n: number) => Math.round(n * 1e6) / 1e6
function bound(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return
  const ms = msOf(value)
  if (ms === undefined) throw new Error(`stats: ${flag} must be an ISO time`)
  return ms
}

function median(values: number[], empty = "no leases"): StatValue {
  if (!values.length) return na(empty)
  values.sort((a, b) => a - b)
  const middle = Math.floor(values.length / 2)
  return values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2
}

const emptyChart = (): StatsChart => ({ days: [], timeMs: { working: 0, you: 0, merge: 0, held: 0 }, occupancy: [], maxParallel: 0 })
const empty = (reason: string): BoardStats => ({
  window: na(reason), tasksPerHour: na(reason), parallelism: na(reason), held: na(reason), requeued: na(reason), tasks: [],
  finished: { count: 0, medianMs: na(reason === "no events" ? "no finished cards" : reason), byKind: {} },
  chart: emptyChart(), roles: na(reason),
  ownerFiled: {}, gates: {}, usage: na(reason),
})

const PHASE_EVENTS = new Set(["advanced", "held", "requeued", "released", "lease_expired", "lease_released"])

type TaskAcc = {
  id: string
  filed?: number
  firstClaim?: number
  submit?: number
  reviewClaim?: number
  reviewEnd?: number
  done?: number
  human: [number, number][]
  humanOpen?: number
}

function overlap(start: number, end: number, intervals: [number, number][]): number {
  let n = 0
  for (const [a, b] of intervals) {
    const s = Math.max(start, a)
    const e = Math.min(end, b)
    if (e > s) n += e - s
  }
  return n
}

function span(start: number | undefined, end: number | undefined, human: [number, number][], missing: string): StatValue {
  if (start === undefined || end === undefined || end < start) return na(missing)
  return end - start - overlap(start, end, human)
}

/** A role is a verifier when the config says so: class validator, or `independent_of` is set. */
export function verifierRoles(roles: Record<string, { class?: string; independent_of?: string }>): Set<string> {
  const names = new Set<string>()
  for (const [name, role] of Object.entries(roles)) {
    if (role.class === "validator" || role.independent_of) names.add(name)
  }
  return names
}

function finishTask(task: TaskAcc): TaskStats {
  const open = task.humanOpen !== undefined
  const humanMs: StatValue = open ? na("awaiting_approval open") : task.human.reduce((sum, [a, b]) => sum + (b - a), 0)
  const human = open ? [] : task.human
  const noClaim = task.firstClaim === undefined
  let waitMs: StatValue
  let buildMs: StatValue
  let reviewWaitMs: StatValue
  let reviewMs: StatValue
  let totalMs: StatValue
  if (noClaim) {
    waitMs = buildMs = reviewWaitMs = reviewMs = totalMs = na("no claim")
  } else {
    waitMs = task.filed === undefined ? na("no filed") : span(task.filed, task.firstClaim, human, "bad timestamp")
    if (task.submit === undefined) {
      buildMs = reviewWaitMs = reviewMs = na("no submission")
    } else {
      buildMs = span(task.firstClaim, task.submit, human, "bad timestamp")
      if (task.reviewClaim === undefined) {
        reviewWaitMs = reviewMs = na("no verifier claim")
      } else {
        reviewWaitMs = span(task.submit, task.reviewClaim, human, "bad timestamp")
        reviewMs = task.reviewEnd === undefined ? na("no verification") : span(task.reviewClaim, task.reviewEnd, human, "bad timestamp")
      }
    }
    if (open) totalMs = na("awaiting_approval open")
    else if (task.filed === undefined || task.done === undefined) totalMs = na("no filed")
    else totalMs = span(task.filed, task.done, human, "bad timestamp")
  }
  return { id: task.id, waitMs, buildMs, reviewWaitMs, reviewMs, totalMs, humanMs }
}

type Session = { role: string; session: string; start: number; end?: number; outcome?: string; cause?: string; stopMs?: number }
type UsageSample = { role: string; model?: string; tokens?: TokenUse; cost?: number; duration?: number }

const TOKEN_FIELDS = ["input", "output", "reasoning", "cache_read", "cache_write"] as const

function tokensOf(raw: Record<string, unknown>): TokenUse | undefined {
  const tokens: TokenUse = {}
  for (const key of TOKEN_FIELDS) if (typeof raw[key] === "number") tokens[key] = raw[key]
  return Object.keys(tokens).length ? tokens : undefined
}

function usageSample(role: string, data: Record<string, unknown>): UsageSample {
  const diag = isObject(data.diag) ? data.diag : undefined
  const named = typeof data.model === "string" && data.model ? data.model : typeof diag?.model === "string" && diag.model ? diag.model : undefined
  const tokens = diag && isObject(diag.tokens) ? tokensOf(diag.tokens) : undefined
  const cost = diag && typeof diag.cost === "number" ? diag.cost : undefined
  return { role, model: named, tokens, cost, duration: typeof diag?.duration_ms === "number" ? diag.duration_ms : undefined }
}

export function partialUsageText(usage: Pick<UsageRow, "total" | "missingTokens">): string | undefined {
  if (typeof usage.total !== "number" || !usage.missingTokens) return
  const sessions = usage.missingTokens === 1 ? "1 session" : `${usage.missingTokens} sessions`
  return `${formatTokenCount(usage.total)} tokens, partial: ${sessions} without usage`
}

function usageRow(samples: UsageSample[]): UsageRow {
  const withTokens = samples.filter((sample) => sample.tokens)
  const withCost = samples.filter((sample) => sample.cost !== undefined)
  const tokensKnown = withTokens.length > 0
  const costKnown = withCost.length > 0
  const sum = (key: keyof TokenUse) => withTokens.reduce((n, sample) => n + (sample.tokens![key] ?? 0), 0)
  const missing = na("not reported")
  const missingTokens = samples.length - withTokens.length
  const missingCost = samples.length - withCost.length
  return {
    sessions: samples.length,
    input: tokensKnown ? sum("input") : missing,
    output: tokensKnown ? sum("output") : missing,
    reasoning: tokensKnown ? sum("reasoning") : missing,
    cacheRead: tokensKnown ? sum("cache_read") : missing,
    total: tokensKnown ? sum("input") + sum("output") + sum("reasoning") + sum("cache_read") + sum("cache_write") : missing,
    cost: costKnown ? withCost.reduce((n, sample) => n + sample.cost!, 0) : missing,
    ...(tokensKnown && missingTokens > 0 ? { missingTokens } : {}),
    ...(costKnown && missingCost > 0 ? { missingCost } : {}),
  }
}

function pushUsage(map: Map<string, UsageSample[]>, key: string, sample: UsageSample) {
  const list = map.get(key)
  if (list) list.push(sample)
  else map.set(key, [sample])
}

type RecordUsage = { tokens?: number; cost_usd?: number; duration_ms?: number; sessions: number }

export function recordUsage(events: readonly Pick<BoardEvent, "type" | "data">[]): Map<string, RecordUsage> {
  const groups = new Map<string, UsageSample[]>()
  for (const { type, data } of events) {
    const diag = isObject(data.diag) ? data.diag : undefined
    const id = typeof data.record === "string" ? data.record : typeof diag?.card === "string" ? diag.card : undefined
    if (type !== "runner_stopped" || !id || typeof data.role !== "string") continue
    pushUsage(groups, id, usageSample(data.role, data))
  }
  const result = new Map<string, RecordUsage>()
  for (const [id, samples] of groups) {
    const { total, cost, sessions } = usageRow(samples)
    result.set(id, {
      sessions,
      ...(samples.every(({ duration }) => duration !== undefined) ? { duration_ms: samples.reduce((sum, { duration }) => sum + duration!, 0) } : {}),
      ...(typeof total === "number" ? { tokens: total } : {}),
      ...(typeof cost === "number" ? { cost_usd: cost } : {}),
    })
  }
  return result
}

export function todayUsage(events: readonly Pick<BoardEvent, "type" | "ts" | "data">[], now: Date): UsageRow {
  const start = localDayStart(now)
  const end = now.getTime()
  const samples: UsageSample[] = []
  for (const event of events) {
    if (event.type !== "runner_stopped") continue
    const { role, session } = event.data
    if (typeof role !== "string" || !role || typeof session !== "string" || !session) continue
    const at = msOf(event.ts)
    if (at !== undefined && at >= start && at <= end) samples.push(usageSample(role, event.data))
  }
  return usageRow(samples)
}

export type UsageStopKey = "tokens" | "cost"
export type UsageStopReport = {
  stopped: boolean
  key?: UsageStopKey
  limit?: number
  used?: number
  since?: string
  unknown?: Partial<Record<UsageStopKey, "n/a">>
  journal: { key: UsageStopKey; limit: number; used: number }[]
}

const USAGE_STOP_KEYS: UsageStopKey[] = ["tokens", "cost"]

function usageAmount(usage: UsageRow, key: UsageStopKey): number | "n/a" {
  const value = key === "tokens" ? usage.total : usage.cost
  return typeof value === "number" ? value : "n/a"
}

/** Today's hard stop. A resume holds until the local day ends unless that key's limit is raised and reached again. n/a never trips or clears a stop. */
export function usageStopReport(events: readonly Pick<BoardEvent, "type" | "ts" | "data">[], limits: UsageWarn | undefined, now: Date): UsageStopReport {
  const empty: UsageStopReport = { stopped: false, journal: [] }
  if (limits?.tokens === undefined && limits?.cost === undefined) return empty
  const start = localDayStart(now)
  const end = now.getTime()
  const inDay = (ts: string) => {
    const at = msOf(ts)
    return at !== undefined && at >= start && at <= end
  }
  const stops: { key: UsageStopKey; limit: number; used: number; since: string }[] = []
  let resumeAfter = false
  for (const event of events) {
    if (!inDay(event.ts)) continue
    if (event.type === "runner_usage_stopped") {
      const key = event.data.key
      const limit = event.data.limit
      const used = event.data.used
      if ((key === "tokens" || key === "cost") && typeof limit === "number" && typeof used === "number") {
        stops.push({ key, limit, used, since: event.ts })
        resumeAfter = false
      }
      continue
    }
    if (event.type === "runner_usage_resumed") resumeAfter = true
  }
  const usage = todayUsage(events, now)
  const unknown: Partial<Record<UsageStopKey, "n/a">> = {}
  const journal: UsageStopReport["journal"] = []
  for (const key of USAGE_STOP_KEYS) {
    const limit = limits?.[key]
    if (limit === undefined) continue
    const used = usageAmount(usage, key)
    if (used === "n/a") {
      unknown[key] = "n/a"
      continue
    }
    const prior = stops.findLast((item) => item.key === key)
    if (prior && limit <= prior.limit) continue
    if (used >= limit) journal.push({ key, limit, used })
  }
  const active = resumeAfter ? [] : stops.filter((item) => {
    const limit = limits?.[item.key]
    return limit !== undefined && limit <= item.limit
  })
  const primary = active[0]
  const pending = journal[0]
  const hit = primary ?? pending
  return {
    stopped: !!hit,
    ...(hit ? { key: hit.key, limit: hit.limit, used: hit.used, ...(primary ? { since: primary.since } : {}) } : {}),
    ...(Object.keys(unknown).length ? { unknown } : {}),
    journal,
  }
}

export function usageWarnings(events: readonly BoardEvent[], warn: UsageWarn | undefined, now: Date) {
  if (warn?.tokens === undefined && warn?.cost === undefined) return []
  const usage = todayUsage(events, now)
  const warnings: { key: keyof UsageWarn; text: string }[] = []
  if (warn.tokens !== undefined && typeof usage.total === "number" && usage.total > warn.tokens)
    warnings.push({ key: "tokens", text: `Usage today: ${formatTokenCount(usage.total)} tokens (warn at ${formatTokenCount(warn.tokens)})` })
  if (warn.cost !== undefined && typeof usage.cost === "number" && usage.cost > warn.cost)
    warnings.push({ key: "cost", text: `Usage today: $${usage.cost.toFixed(2)} (warn at $${warn.cost})` })
  return warnings
}

function usageMap(groups: Map<string, UsageSample[]>): Record<string, UsageRow> {
  return Object.fromEntries([...groups.keys()].sort().map((key) => [key, usageRow(groups.get(key)!)]))
}

/**
 * Timings from journal events, the same events `openboard list` replays.
 * Task durations still use events before the window.
 * Human wait is time in `awaiting_approval`. It is subtracted from machine spans and reported as `humanMs`.
 */
export function boardStats(events: readonly BoardEvent[], opts: { since?: string; until?: string; verifiers: ReadonlySet<string> }): BoardStats {
  const since = bound("--since", opts.since)
  const until = bound("--until", opts.until)
  if (since !== undefined && until !== undefined && until < since) throw new Error("stats: --until must not be before --since")

  const stamps: number[] = []
  for (const event of events) {
    const t = msOf(event.ts)
    if (t !== undefined) stamps.push(t)
  }
  if (!stamps.length) return empty("no events")
  const sinceMs = since ?? Math.min(...stamps)
  const last = until ?? Math.max(...stamps)
  const inWindow = (t: number) => t >= sinceMs && t <= last
  const windowMs = last - sinceMs
  const emptyWindow = windowMs <= 0

  const tasks = new Map<string, TaskAcc>()
  const phase = new Map<string, string>()
  const kinds = new Map<string, string>()
  const filedAt = new Map<string, number>()
  const doneAt = new Map<string, number>()
  const ownerFiled = new Map<string, number>()
  const gates = new Map<string, GateStats>()
  const requeued = new Set<string>()
  const heldOpen = new Map<string, number>()
  let heldMs = 0
  const closeHeld = (id: string, next: string, t: number) => {
    const prev = phase.get(id)
    if (prev === "held" && next !== "held") {
      const start = heldOpen.get(id)
      if (start !== undefined) {
        const s = Math.max(start, sinceMs)
        const e = Math.min(t, last)
        if (e > s) heldMs += e - s
      }
      heldOpen.delete(id)
    }
    if (next === "held" && prev !== "held") heldOpen.set(id, t)
    phase.set(id, next)
  }
  const sessions: Session[] = []
  const usageSamples: UsageSample[] = []
  const openSession = new Map<string, Session>()
  const claims = new Map<string, { role: string; start: number }>()
  const leaseStats = new Map<string, { durations: number[]; rejections: number }>()
  const roleLeases = (role: string) => {
    const stats = leaseStats.get(role) ?? { durations: [], rejections: 0 }
    leaseStats.set(role, stats)
    return stats
  }
  let sawRunner = false

  const leaveApproval = (event: BoardEvent) => {
    if (!PHASE_EVENTS.has(event.type)) return false
    return event.data.phase !== "awaiting_approval"
  }

  for (const event of events) {
    const t = msOf(event.ts)
    if (t === undefined || (t > last && event.type !== "runner_stopped")) continue
    const data = event.data
    const id = typeof data.id === "string" ? data.id : undefined
    if (event.type === "runner_started" || event.type === "runner_stopped") {
      const role = typeof data.role === "string" ? data.role : undefined
      const session = typeof data.session === "string" ? data.session : undefined
      if (role && session) {
        if (t <= last) sawRunner = true
        const key = `${role}\0${session}`
        if (event.type === "runner_started") {
          const prev = openSession.get(key)
          if (prev) sessions.push(prev)
          openSession.set(key, { role, session, start: t })
        } else {
          const prev = openSession.get(key)
          const cause = isObject(data.cause) && typeof data.cause.kind === "string" ? data.cause.kind : undefined
          const outcome = typeof data.outcome === "string" ? data.outcome : undefined
          if (prev) {
            prev.end = t
            prev.outcome = outcome
            prev.cause = cause
            prev.stopMs = t
            sessions.push(prev)
            openSession.delete(key)
          } else if (t <= last) {
            sessions.push({ role, session, start: t, end: t, outcome, cause, stopMs: t })
          }
          if (inWindow(t)) usageSamples.push(usageSample(role, data))
        }
      }
    }
    if (t > last || !id) continue
    if (event.type === "filed" && typeof data.kind === "string") {
      closeHeld(id, "queued", t)
      kinds.set(id, data.kind)
      if (inWindow(t) && isObject(data.by) && data.by.role === "owner") {
        ownerFiled.set(data.kind, (ownerFiled.get(data.kind) ?? 0) + 1)
      }
      if (!filedAt.has(id)) filedAt.set(id, t)
      if (data.kind === "task") tasks.set(id, { id, filed: t, human: [] })
    }
    const task = tasks.get(id)
    if (event.type === "claimed") {
      closeHeld(id, "leased", t)
      const lease = data.lease
      const role = isObject(lease) && typeof lease.role === "string" ? lease.role : undefined
      if (role) {
        claims.set(id, { role, start: t })
        if (inWindow(t)) roleLeases(role)
      }
      if (task && role) {
        if (task.firstClaim === undefined) task.firstClaim = t
        if (task.submit !== undefined && task.reviewClaim === undefined && opts.verifiers.has(role)) task.reviewClaim = t
      }
    } else if (event.type === "requeued") {
      closeHeld(id, "queued", t)
      if (inWindow(t)) requeued.add(id)
    } else if (event.type === "released" || event.type === "lease_expired" || event.type === "lease_released") {
      closeHeld(id, "queued", t)
    } else if (event.type === "advanced" || event.type === "held") {
      if (event.type === "advanced" && phase.get(id) === "awaiting_approval" && leaveApproval(event) && inWindow(t)) {
        const kind = kinds.get(id)
        if (kind !== undefined) {
          const row = gates.get(kind) ?? { owner: 0, policy: 0 }
          row[data.by === "policy" ? "policy" : "owner"]++
          gates.set(kind, row)
        }
      }
      if (typeof data.phase === "string") closeHeld(id, data.phase, t)
      if (task && event.type === "advanced" && isObject(data.last) && task.submit === undefined) task.submit = t
      if (data.phase === "done" || data.status === "done") {
        if (task) task.done = t
        doneAt.set(id, t)
      }
    }
    if (PHASE_EVENTS.has(event.type)) {
      const claim = claims.get(id)
      claims.delete(id)
      if (claim && inWindow(t) && t >= claim.start &&
          (event.type === "released" || event.type === "advanced" || event.type === "held")) {
        const stats = roleLeases(claim.role)
        stats.durations.push(t - claim.start)
        if ((event.type === "advanced" || event.type === "held") && opts.verifiers.has(claim.role) &&
            typeof data.loops === "number" && typeof data.reason === "string") stats.rejections++
      }
    }
    if (task && task.reviewClaim !== undefined && task.reviewEnd === undefined && leaveApproval(event) && t >= task.reviewClaim) task.reviewEnd = t
    if (task && task.humanOpen !== undefined && leaveApproval(event)) {
      task.human.push([task.humanOpen, t])
      task.humanOpen = undefined
    }
    if (task && (event.type === "advanced" || event.type === "held") && data.phase === "awaiting_approval") task.humanOpen = t
  }
  for (const session of openSession.values()) sessions.push(session)
  for (const [id, start] of heldOpen) {
    if (phase.get(id) === "held") {
      const s = Math.max(start, sinceMs)
      if (last > s) heldMs += last - s
    }
  }

  const finishedTasks = [...tasks.values()].filter((task) => task.done !== undefined && inWindow(task.done))
  finishedTasks.sort((a, b) => a.done! - b.done! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  let held = 0
  for (const value of phase.values()) if (value === "held") held++

  const byRole = new Map<string, Session[]>()
  for (const session of sessions) {
    const list = byRole.get(session.role)
    if (list) list.push(session)
    else byRole.set(session.role, [session])
  }
  const roleNames = [...new Set([...byRole.keys(), ...leaseStats.keys()])].sort()
  const roles: Record<string, RoleStats> = {}
  const parallelism: Record<string, Parallel | string> = {}
  for (const role of roleNames) {
    const list = byRole.get(role) ?? []
    let idle = 0
    let limit = 0
    const failures: Record<string, number> = {}
    const intervals: [number, number][] = []
    let open = false
    let counted = 0
    for (const session of list) {
      if (session.stopMs !== undefined && inWindow(session.stopMs)) {
        if (session.outcome === "idle") idle++
        else if (session.outcome === "limit") limit++
        else if (session.outcome === "failed") {
          const key = session.cause ?? "n/a (cause absent)"
          failures[key] = (failures[key] ?? 0) + 1
        }
      }
      if (session.end === undefined) {
        open = true
        if (inWindow(session.start)) counted++
        continue
      }
      const s = Math.max(session.start, sinceMs)
      const e = Math.min(session.end, last)
      if (e > s) {
        intervals.push([s, e])
        counted++
      }
    }
    const sortedFails: Record<string, number> = {}
    for (const key of Object.keys(failures).sort()) sortedFails[key] = failures[key]!
    const hasRunnerStats = counted > 0 || idle > 0 || limit > 0 || Object.keys(sortedFails).length > 0 || open
    const leases = leaseStats.get(role)
    if (!hasRunnerStats && !leases) continue
    const row = { idle, limit, failures: sortedFails, rejections: leases?.rejections ?? 0, cycleMs: median(leases?.durations ?? []) }
    if (emptyWindow || open || !hasRunnerStats) {
      const occupied = na(emptyWindow ? "empty window" : open ? "no runner_stopped" : "no runner_started")
      roles[role] = { sessions: counted, occupied, ...row }
      if (hasRunnerStats) parallelism[role] = occupied
      continue
    }
    const points: { t: number; d: number }[] = []
    for (const [s, e] of intervals) {
      points.push({ t: s, d: 1 }, { t: e, d: -1 })
    }
    points.sort((a, b) => a.t - b.t || a.d - b.d)
    let cur = 0
    let max = 0
    let integral = 0
    let busy = 0
    let prev = sinceMs
    for (const point of points) {
      if (point.t > prev) {
        integral += cur * (point.t - prev)
        if (cur > 0) busy += point.t - prev
        prev = point.t
      }
      cur += point.d
      if (cur > max) max = cur
    }
    if (last > prev) {
      integral += cur * (last - prev)
      if (cur > 0) busy += last - prev
    }
    const share = windowMs > 0 ? round6(busy / windowMs) : 0
    roles[role] = { sessions: counted, occupied: share, ...row }
    parallelism[role] = { max, average: windowMs > 0 ? round6(integral / windowMs) : 0 }
  }

  const usageByRole = new Map<string, UsageSample[]>()
  const usageByModel = new Map<string, UsageSample[]>()
  const usageByProvider = new Map<string, UsageSample[]>()
  for (const sample of usageSamples) {
    pushUsage(usageByRole, sample.role, sample)
    const model = sample.model ?? na("not reported")
    pushUsage(usageByModel, model, sample)
    const slash = sample.model?.indexOf("/") ?? -1
    const provider = sample.model ? (slash > 0 ? sample.model.slice(0, slash) : sample.model) : na("not reported")
    pushUsage(usageByProvider, provider, sample)
  }
  const usage: UsageStats | string = usageSamples.length
    ? { byRole: usageMap(usageByRole), byModel: usageMap(usageByModel), byProvider: usageMap(usageByProvider), total: usageRow(usageSamples) }
    : na(emptyWindow ? "empty window" : "no runner_stopped")
  const byKind: Record<string, number> = {}
  const cycles: number[] = []
  let finishedCount = 0
  const finishedCards = [...doneAt.entries()].filter(([, t]) => inWindow(t)).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  for (const [id, t] of finishedCards) {
    finishedCount++
    const kind = kinds.get(id)
    if (kind) byKind[kind] = (byKind[kind] ?? 0) + 1
    const filed = filedAt.get(id)
    if (filed !== undefined && t >= filed) cycles.push(t - filed)
  }
  const finishedKinds: Record<string, number> = {}
  for (const kind of Object.keys(byKind).sort()) finishedKinds[kind] = byKind[kind]!
  const finished: FinishedStats = { count: finishedCount, medianMs: median(cycles, "no finished cards"), byKind: finishedKinds }

  const window = emptyWindow && !(until !== undefined && windowMs === 0) ? na("empty window") : { since: new Date(sinceMs).toISOString(), until: new Date(last).toISOString() }
  const taskRows = finishedTasks.map(finishTask)
  const num = (value: StatValue) => typeof value === "number" ? value : 0
  let working = 0
  let you = 0
  let merge = 0
  for (const row of taskRows) {
    working += num(row.buildMs) + num(row.reviewMs)
    you += num(row.humanMs)
    merge += num(row.reviewWaitMs)
  }
  const dayStart = new Date(sinceMs)
  dayStart.setHours(0, 0, 0, 0)
  const days: number[] = []
  const mids: number[] = []
  for (let t = dayStart.getTime(); t <= last && days.length < 62;) {
    days.push(0)
    mids.push(t)
    const next = new Date(t)
    next.setDate(next.getDate() + 1)
    next.setHours(0, 0, 0, 0)
    t = next.getTime()
  }
  if (!days.length) { days.push(0); mids.push(dayStart.getTime()) }
  for (const [, done] of finishedCards) {
    let index = 0
    while (index + 1 < mids.length && done >= mids[index + 1]!) index++
    days[index] = (days[index] ?? 0) + 1
  }
  const intervals: [number, number][] = []
  for (const session of sessions) {
    const end = Math.min(session.end ?? last, last)
    const start = Math.max(session.start, sinceMs)
    if (end > start) intervals.push([start, end])
  }
  const hourly = windowMs <= 36 * 3_600_000
  const bucketCount = hourly ? 24 : days.length
  const origin = hourly ? last - 24 * 3_600_000 : mids[0]!
  const peak = (a: number, b: number) => {
    let cur = 0
    const points: { t: number; d: number }[] = []
    for (const [s, e] of intervals) {
      if (e <= a || s >= b) continue
      if (s < a) cur++
      else points.push({ t: s, d: 1 })
      if (e < b) points.push({ t: e, d: -1 })
    }
    let max = cur
    points.sort((x, y) => x.t - y.t || y.d - x.d)
    for (const point of points) {
      cur += point.d
      if (cur > max) max = cur
    }
    return max
  }
  const occupancy: number[] = []
  let maxParallel = 0
  for (let i = 0; i < bucketCount; i++) {
    const a = hourly ? origin + i * 3_600_000 : mids[i]!
    const b = hourly ? a + 3_600_000 : (mids[i + 1] ?? last + 1)
    const n = peak(a, Math.max(b, a + 1))
    occupancy.push(n)
    if (n > maxParallel) maxParallel = n
  }
  const chart: StatsChart = { days, timeMs: { working, you, merge, held: heldMs }, occupancy, maxParallel }
  return {
    window,
    tasksPerHour: emptyWindow ? na("empty window") : round6(finishedTasks.length * 3_600_000 / windowMs),
    parallelism: sawRunner && !emptyWindow ? parallelism : na(emptyWindow ? "empty window" : "no runner_started"),
    held,
    requeued: requeued.size,
    tasks: taskRows,
    finished,
    chart,
    roles: leaseStats.size || (sawRunner && !emptyWindow) ? roles : na(emptyWindow ? "empty window" : "no runner_started"),
    ownerFiled: Object.fromEntries([...ownerFiled.keys()].sort().map((kind) => [kind, ownerFiled.get(kind)!])),
    gates: Object.fromEntries([...gates.keys()].sort().map((kind) => [kind, gates.get(kind)!])),
    usage,
  }
}

function windowLabel(window: BoardStats["window"]): string {
  if (typeof window === "string") return window
  return `since ${localTime(window.since, true)} until ${localTime(window.until, true)}`
}

export function formatStats(stats: BoardStats): string {
  const lines: string[] = []
  lines.push(`window: ${windowLabel(stats.window)}`)
  lines.push(`tasks/h: ${stats.tasksPerHour}`)
  const count = (value: StatValue) => typeof value === "number" ? formatTokenCount(value) : value
  lines.push(`held: ${count(stats.held)}`)
  lines.push(`requeued: ${count(stats.requeued)}`)
  lines.push("parallelism:")
  if (typeof stats.parallelism === "string") lines.push(`  ${stats.parallelism}`)
  else {
    for (const [role, value] of Object.entries(stats.parallelism)) {
      lines.push(typeof value === "string" ? `  ${role}: ${value}` : `  ${role}: max ${formatTokenCount(value.max)}, average ${value.average}`)
    }
  }
  lines.push("tasks:")
  if (!stats.tasks.length) lines.push("  none")
  for (const task of stats.tasks) {
    lines.push(`  ${task.id}: wait ${task.waitMs}, build ${task.buildMs}, review_wait ${task.reviewWaitMs}, review ${task.reviewMs}, total ${task.totalMs}, human ${task.humanMs}`)
  }
  const kindText = Object.entries(stats.finished.byKind).map(([kind, n]) => `${kind} ${n}`).join(", ")
  lines.push(`finished: ${stats.finished.count}${kindText ? ` (${kindText})` : ""}, median ${stats.finished.medianMs}`)
  lines.push("roles:")
  if (typeof stats.roles === "string") lines.push(`  ${stats.roles}`)
  else {
    for (const [role, row] of Object.entries(stats.roles)) {
      const failures = Object.entries(row.failures).map(([kind, n]) => `${kind} ${formatTokenCount(n)}`).join(", ") || "none"
      lines.push(`  ${role}: ${countPhrase(row.sessions, "session")}, occupied ${row.occupied}, idle ${formatTokenCount(row.idle)}, limit ${formatTokenCount(row.limit)}, failures ${failures}, rejections ${formatTokenCount(row.rejections)}, cycleMs ${row.cycleMs}`)
    }
  }
  lines.push("ownerFiled:")
  const filings = Object.entries(stats.ownerFiled)
  if (!filings.length) lines.push("  none")
  for (const [kind, n] of filings) lines.push(`  ${kind}: ${formatTokenCount(n)}`)
  lines.push("gates:")
  const gates = Object.entries(stats.gates)
  if (!gates.length) lines.push("  none")
  for (const [kind, row] of gates) lines.push(`  ${kind}: owner ${formatTokenCount(row.owner)}, policy ${formatTokenCount(row.policy)}`)
  lines.push("usage:")
  if (typeof stats.usage === "string") lines.push(`  ${stats.usage}`)
  else {
    const cell = (value: StatValue) => typeof value === "number" ? formatTokenCount(value) : value
    const line = (name: string, row: UsageRow) => `    ${name}: sessions ${formatTokenCount(row.sessions)}, input ${cell(row.input)}, output ${cell(row.output)}, reasoning ${cell(row.reasoning)}, cache read ${cell(row.cacheRead)}, total ${cell(row.total)}, cost ${typeof row.cost === "number" ? formatCost(row.cost) : row.cost}`
    for (const [label, rows] of [["role", stats.usage.byRole], ["model", stats.usage.byModel], ["provider", stats.usage.byProvider]] as const) {
      lines.push(`  ${label}:`)
      for (const [name, row] of Object.entries(rows)) lines.push(line(name, row))
    }
  }
  return lines.join("\n")
}
