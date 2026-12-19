import type { Config } from "../config.ts"
import { overrideRows, pausedProviders, suspensionFacts, type ModelOverrideRow, type ProviderPause, type TriedFallback } from "../fallback/bits.ts"
import { usageStopReport } from "../stats.ts"
import type { BoardRecord, RunnerState } from "../store.ts"

type StallEvent = { type: string; ts: string; data: Record<string, unknown> }
type StallBoard = {
  events: readonly StallEvent[]
  runner: RunnerState
  config: Pick<Config, "roles" | "runner" | "usage" | "providers">
  records: readonly BoardRecord[] | (() => BoardRecord[])
}

export type StallSuspension = {
  role: string
  until: string
  level: number
  reason?: string
  causeKind?: string
  triggerCard?: string
}

export type StallReason = "suspended" | "daily_limit" | "paused" | "usage_stopped"
export type StallAction = "resume_role" | "resume_runner" | "resume_usage" | "open_agents" | "raise_limit" | "inspect_card"

export type StallTrigger = {
  id: string
  title: string
  error: string
  errorCode?: string
  starts: number
  parked: boolean
}

export type StallBlocker = {
  reason: StallReason
  roles: string[] | "all"
  readyBlockedCount: number
  resetsAt?: string
  suspendedUntil?: string
  dailySessions?: { used: number; limit: number }
  usage?: { key: string; used: number; limit: number }
  triggerCard?: StallTrigger
  actions: StallAction[]
  role?: string
  causeKind?: string
  lastModel?: string
  triedFallbacks?: TriedFallback[]
  fallbackCount?: number
  provider?: string
}

export type LoopGuard = {
  reason: "loop_guard"
  attempts: number
  first?: string
  last?: string
  error: string
  errorCode?: string
  sessions: string[]
  attemptTimes?: string[]
}

export type RunnerStall = {
  stalled: boolean
  readyCount: number
  runningCount: number
  readyBlockedCount: number
  paused: boolean
  stopFile: boolean
  suspended: StallSuspension[]
  dailyLimit: { used: number; limit: number; resetsAt: string }
  usageStopped: boolean
  blockers: StallBlocker[]
  summary: string
  pausedProviders: ProviderPause[]
  overrides: ModelOverrideRow[]
}

const rowsOf = (board: StallBoard) => typeof board.records === "function" ? board.records() : board.records

function runningCount(board: StallBoard): number {
  const open = new Set<string>()
  let writer: string | undefined
  for (const event of board.events) {
    const data = event.data
    if (event.type === "server_started") {
      const next = typeof data.pid === "number" && typeof data.lock_start === "string" ? `${data.pid}:${data.lock_start}` : undefined
      if (!next || next !== writer) open.clear()
      writer = next
      continue
    }
    if (event.type === "runner_started" && typeof data.session === "string") open.add(data.session)
    if (event.type === "runner_stopped" && typeof data.session === "string") open.delete(data.session)
  }
  return open.size
}

function triggerCard(board: StallBoard, role: string): string | undefined {
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type !== "runner_stopped" || event.data.role !== role) continue
    if (typeof event.data.record === "string") return event.data.record
  }
}

const TIE = ["usage_stopped", "daily_limit", "suspended", "paused"] as const

type CauseBits = { message?: string; code?: string; kind?: string }

function causeOf(data: Record<string, unknown>): CauseBits | undefined {
  const cause = data.cause
  return cause && typeof cause === "object" ? cause as CauseBits : undefined
}

function cardStarts(board: StallBoard, cardId: string, day: string): number {
  const seen = new Set<string>()
  let n = 0
  for (const event of board.events) {
    if (!event.ts.startsWith(day)) continue
    const data = event.data
    if (data.record !== cardId) continue
    const failed = event.type === "runner_stopped" && data.outcome === "failed"
    if (event.type !== "runner_started" && !failed) continue
    const session = typeof data.session === "string" ? data.session : ""
    if (session) {
      if (seen.has(session)) continue
      seen.add(session)
    }
    n++
  }
  return n
}

function lastCause(board: StallBoard, cardId: string): CauseBits | undefined {
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type === "runner_stopped" && event.data.record === cardId) return causeOf(event.data)
  }
}

function triggerOf(board: StallBoard, cardId: string, day: string): StallTrigger | undefined {
  const record = rowsOf(board).find((row) => row.id === cardId)
  if (!record) return
  const cause = lastCause(board, cardId)
  const streak = /^repeated_failure:\s*\S+\s+\((\d+)x\)/.exec(record.run.reason ?? "")
  const starts = cardStarts(board, cardId, day) || (streak ? Number(streak[1]) : 0)
  const errorCode = cause?.code ?? cause?.kind
  return {
    id: record.id,
    title: record.title,
    error: cause?.message ?? "",
    ...(errorCode ? { errorCode } : {}),
    starts,
    parked: record.run.phase === "held",
  }
}

/** Loop-park metadata for a card held after repeated identical failures. */
export function loopGuardInfo(board: StallBoard, cardId: string): LoopGuard | undefined {
  const record = rowsOf(board).find((row) => row.id === cardId)
  const text = record?.run.reason ?? ""
  if (!record || record.run.phase !== "held" || !text.startsWith("repeated_failure:")) return
  const parsed = /^repeated_failure:\s*(\S+)\s+\((\d+)x\)\s+—\s+([\s\S]*)$/.exec(text)
  const sessions: string[] = []
  const attemptTimes: string[] = []
  let first: string | undefined
  let last: string | undefined
  let error = parsed?.[3] ?? text
  let errorCode = parsed?.[1]
  let newest = false
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    const data = event.data
    const id = typeof data.record === "string" ? data.record : typeof data.id === "string" ? data.id : ""
    if (id !== cardId) continue
    if (event.type === "requeued" || event.type === "advanced") break
    if (event.type !== "runner_stopped" || data.outcome !== "failed") continue
    const cause = causeOf(data)
    if (typeof data.session === "string") sessions.unshift(data.session)
    attemptTimes.unshift(event.ts)
    first = event.ts
    last ??= event.ts
    if (newest) continue
    newest = true
    if (cause?.message) error = cause.message
    const code = cause?.code ?? cause?.kind
    if (code) errorCode = code
  }
  return {
    reason: "loop_guard",
    attempts: parsed ? Number(parsed[2]) : sessions.length,
    ...(first ? { first } : {}),
    ...(last ? { last } : {}),
    error,
    ...(errorCode ? { errorCode } : {}),
    sessions,
    ...(attemptTimes.length ? { attemptTimes } : {}),
  }
}

function readyRows(board: StallBoard): { id: string; role: string }[] {
  const rows: { id: string; role: string }[] = []
  for (const record of rowsOf(board)) {
    if (record.run.phase !== "queued") continue
    const entry = record.flow[record.run.pos]
    const role = entry && "step" in entry ? entry.step.split(".")[0] : undefined
    if (!role || role === "owner" || board.config.roles[role]?.mode === "interactive") continue
    rows.push({ id: record.id, role })
  }
  return rows
}

export function runnerStall(board: StallBoard, opts: { now?: Date; stopFile?: boolean } = {}): RunnerStall {
  const now = opts.now ?? new Date()
  const day = now.toISOString().slice(0, 10)
  const limit = board.config.runner.max_sessions_per_day
  const used = board.runner.days[day] ?? 0
  const resetsAt = new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString()
  const stopFile = opts.stopFile === true
  const runnerOff = board.config.runner.enabled === false
  const paused = stopFile || runnerOff
  const usage = usageStopReport(board.events, board.config.usage?.stop, now)
  const suspended: StallSuspension[] = Object.entries(board.runner.suspended).map(([role, held]) => ({
    role,
    until: held.until,
    level: held.level,
    ...(held.reason ? { reason: held.reason } : {}),
    ...(held.cause?.kind ? { causeKind: held.cause.kind } : {}),
    ...(triggerCard(board, role) ? { triggerCard: triggerCard(board, role) } : {}),
  }))
  const heldRoles = new Set(suspended.map((row) => row.role))
  const daily = limit > 0 && used >= limit
  const ready = readyRows(board)
  const blocked = (role: string) => paused || usage.stopped || daily || heldRoles.has(role)
  const readyBlockedCount = ready.filter((row) => blocked(row.role)).length
  const running = runningCount(board)
  const why: string[] = []
  if (stopFile) why.push("a runner stop file is present (remove .board/runner.stop)")
  if (runnerOff) why.push("runner.enabled is false (set runner.enabled: true)")
  if (usage.stopped) why.push(`usage stop on ${usage.key} (openboard runner resume usage)`)
  if (daily) why.push(`daily limit ${used}/${limit}, resets ${resetsAt} (runner.max_sessions_per_day)`)
  for (const row of suspended) {
    const card = row.triggerCard ? ` card ${row.triggerCard}` : ""
    why.push(`${row.role} suspended until ${row.until}${row.causeKind ? ` (${row.causeKind})` : ""}${card}; openboard runner resume ${row.role}`)
  }
  const summary = why.length ? why.join("; ") : "runner can start ready work"
  const blockers: StallBlocker[] = []
  const push = (row: StallBlocker) => { if (row.readyBlockedCount > 0) blockers.push(row) }
  const heavy = (ids: string[]) => {
    let best: { id: string; starts: number } | undefined
    for (const id of ids) {
      const starts = cardStarts(board, id, day)
      if (!best || starts > best.starts) best = { id, starts }
    }
    if (!best || !limit || best.starts < limit * 0.25) return
    return triggerOf(board, best.id, day)
  }
  if (paused) {
    push({ reason: "paused", roles: "all", readyBlockedCount: ready.length, actions: ["resume_runner", "open_agents"] })
  }
  if (usage.stopped && usage.key && typeof usage.used === "number" && typeof usage.limit === "number") {
    const triggerCard = heavy(rowsOf(board).map((row) => row.id))
    push({
      reason: "usage_stopped", roles: "all", readyBlockedCount: ready.length, resetsAt,
      usage: { key: usage.key, used: usage.used, limit: usage.limit },
      ...(triggerCard ? { triggerCard } : {}),
      actions: triggerCard ? ["resume_usage", "raise_limit", "inspect_card", "open_agents"] : ["resume_usage", "raise_limit", "open_agents"],
    })
  }
  if (daily) {
    const triggerCard = heavy(rowsOf(board).map((row) => row.id))
    push({
      reason: "daily_limit", roles: "all", readyBlockedCount: ready.length, resetsAt,
      dailySessions: { used, limit },
      ...(triggerCard ? { triggerCard } : {}),
      actions: triggerCard ? ["raise_limit", "inspect_card", "open_agents"] : ["raise_limit", "open_agents"],
    })
  }
  if (suspended.length) {
    const roles = suspended.map((row) => row.role).sort()
    const heldReady = ready.filter((row) => heldRoles.has(row.role))
    const pick = [...suspended].sort((a, b) => (b.triggerCard ? 1 : 0) - (a.triggerCard ? 1 : 0) || a.role.localeCompare(b.role))[0]
    const triggerCard = pick?.triggerCard ? triggerOf(board, pick.triggerCard, day) : undefined
    const until = pick?.until ?? suspended.map((row) => row.until).sort()[0]
    const configured = pick ? (board.config.roles[pick.role]?.providers ?? board.config.providers ?? []).length : 0
    const facts = pick ? suspensionFacts(board.events, pick.role, pick.causeKind, configured) : {}
    push({
      reason: "suspended", roles,
      readyBlockedCount: heldReady.length,
      ...(until ? { resetsAt: until, suspendedUntil: until } : {}),
      ...(triggerCard ? { triggerCard } : {}),
      actions: triggerCard ? ["resume_role", "inspect_card", "open_agents"] : ["resume_role", "open_agents"],
      ...(pick ? { role: pick.role } : {}),
      ...facts,
    })
  }
  blockers.sort((a, b) => b.readyBlockedCount - a.readyBlockedCount || TIE.indexOf(a.reason) - TIE.indexOf(b.reason))
  return {
    stalled: readyBlockedCount > 0 && running === 0,
    readyCount: ready.length,
    runningCount: running,
    readyBlockedCount,
    paused,
    stopFile,
    suspended,
    dailyLimit: { used, limit, resetsAt },
    usageStopped: usage.stopped,
    blockers,
    summary,
    pausedProviders: pausedProviders(board.events, now.getTime(), board.runner.suspended),
    overrides: overrideRows(board.runner, now.getTime()),
  }
}
