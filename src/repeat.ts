import { validDate } from "./guards.ts"

export type RepeatBudget = { cost: number; per: "day" | "week" | "month" }
export type RepeatPause = { reason: string; ts: string; auto?: true }
export type Repeat = {
  every?: string
  until?: string
  max_runs?: number
  run_workflow?: string
  budget?: RepeatBudget
  pause_after_failures?: number
  paused?: RepeatPause
}

export class RepeatError extends Error {
  readonly code: string
  readonly next?: string
  constructor(code: string, message: string, next?: string) {
    super(message)
    this.name = "RepeatError"
    this.code = code
    this.next = next
  }
}

const EVERY = /^(\d+)(h|d)$/
const PERIODS = new Set(["day", "week", "month"])
const HOUR = 3_600_000
const DAY = 86_400_000

export function everyMs(every: string): number {
  const match = EVERY.exec(every)
  if (!match) throw new RepeatError("invalid_repeat", "A repeat interval is <n>h or <n>d, from 1h to 365d.", "Use 1h, 12h or 1d.")
  const n = Number(match[1])
  const ms = match[2] === "h" ? n * HOUR : n * DAY
  if (!Number.isInteger(n) || n < 1 || ms < HOUR || ms > 365 * DAY)
    throw new RepeatError("invalid_repeat", "A repeat interval is <n>h or <n>d, from 1h to 365d.", "Use 1h, 12h or 1d.")
  return ms
}

function bad(message: string, next: string): never {
  throw new RepeatError("invalid_repeat", message, next)
}

export function parseRepeat(value: unknown): Repeat {
  if (!value || typeof value !== "object" || Array.isArray(value))
    bad("repeat must be an object.", "Pass every, until, max_runs, budget or run_workflow.")
  const input = value as Record<string, unknown>
  const allowed = ["every", "until", "max_runs", "run_workflow", "budget", "pause_after_failures"]
  for (const key of Object.keys(input)) if (!allowed.includes(key)) bad(`Unknown repeat field ${key}.`, `Use ${allowed.join(", ")}.`)
  const repeat: Repeat = {}
  if (input.every !== undefined) {
    if (typeof input.every !== "string") bad("every must be <n>h or <n>d.", "Use 1h, 12h or 1d.")
    everyMs(input.every)
    repeat.every = input.every
  }
  if (input.until !== undefined) {
    if (!validDate(input.until)) bad("until must be a real YYYY-MM-DD date.", "Use a real YYYY-MM-DD date.")
    repeat.until = input.until
  }
  if (input.max_runs !== undefined) {
    if (typeof input.max_runs !== "number" || !Number.isInteger(input.max_runs) || input.max_runs < 1)
      bad("max_runs must be an integer of at least 1.", "Use an integer of at least 1.")
    repeat.max_runs = input.max_runs
  }
  if (input.run_workflow !== undefined) {
    if (typeof input.run_workflow !== "string" || !input.run_workflow.trim())
      bad("run_workflow must be a workflow name.", "Pass a workflow that applies to task, for example chore.")
    repeat.run_workflow = input.run_workflow
  }
  if (input.budget !== undefined) {
    if (!input.budget || typeof input.budget !== "object" || Array.isArray(input.budget))
      bad("budget must be { cost, per }.", "Use a positive USD amount and day, week or month.")
    const budget = input.budget as Record<string, unknown>
    if (Object.keys(budget).some((key) => key !== "cost" && key !== "per"))
      bad("budget accepts cost and per.", "Use a positive USD amount and day, week or month.")
    if (typeof budget.cost !== "number" || !Number.isFinite(budget.cost) || budget.cost <= 0)
      bad("budget.cost must be a positive amount of USD.", "Use <usd>/<day|week|month>, for example 25/week.")
    if (typeof budget.per !== "string" || !PERIODS.has(budget.per))
      bad("budget.per must be day, week or month.", "Use <usd>/<day|week|month>, for example 25/week.")
    repeat.budget = { cost: budget.cost, per: budget.per as RepeatBudget["per"] }
  }
  if (input.pause_after_failures !== undefined) {
    if (typeof input.pause_after_failures !== "number" || !Number.isInteger(input.pause_after_failures) || input.pause_after_failures < 1)
      bad("pause_after_failures must be an integer of at least 1.", "Use an integer of at least 1. The default is 3.")
    repeat.pause_after_failures = input.pause_after_failures
  }
  return repeat
}

export function repeatFromFlags(flags: { every?: string; until?: string; maxRuns?: string; budget?: string; runWorkflow?: string }): Repeat {
  const repeat: Record<string, unknown> = {}
  if (flags.every !== undefined) repeat.every = flags.every
  if (flags.until !== undefined) repeat.until = flags.until
  if (flags.maxRuns !== undefined) {
    if (!/^\d+$/.test(flags.maxRuns)) bad("max_runs must be an integer of at least 1.", "Use an integer of at least 1.")
    repeat.max_runs = Number(flags.maxRuns)
  }
  if (flags.runWorkflow !== undefined) repeat.run_workflow = flags.runWorkflow
  if (flags.budget !== undefined) {
    const match = /^(\d+(?:\.\d+)?)\/(day|week|month)$/.exec(flags.budget)
    if (!match) bad("A budget is <usd>/<day|week|month>.", "Use <usd>/<day|week|month>, for example 25/week.")
    repeat.budget = { cost: Number(match[1]), per: match[2] }
  }
  return parseRepeat(repeat)
}

export function runsBySeries(
  events: readonly { type: string; ts?: string; data: Record<string, unknown> }[],
  lookup: (id: string) => { status: string; phase: string; column: string; cost_usd?: number; sessions: number } | undefined,
): Map<string, RepeatRun[]> {
  const map = new Map<string, RepeatRun[]>()
  for (const event of events) {
    if (event.type !== "filed" || !event.data.repeat || typeof event.data.repeat !== "object") continue
    const from = (event.data.repeat as { from?: unknown }).from
    const id = event.data.id
    if (typeof from !== "string" || typeof id !== "string" || !event.ts) continue
    const row = lookup(id)
    if (!row) continue
    const run: RepeatRun = { id, filedAt: event.ts, status: row.status, phase: row.phase, column: row.column, sessions: row.sessions }
    if (row.cost_usd !== undefined) run.cost_usd = row.cost_usd
    const list = map.get(from) ?? []
    list.push(run)
    map.set(from, list)
  }
  return map
}

const SCHEDULE_KEYS = ["every", "until", "max_runs", "run_workflow", "budget", "pause_after_failures", "paused"]

export function isSchedule(value: unknown): value is Repeat {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length > 0 && keys.every((key) => SCHEDULE_KEYS.includes(key))
}

export type RepeatRun = {
  id: string
  filedAt: string
  status: string
  phase: string
  column: string
  cost_usd?: number
  sessions: number
}

export type SeriesBlock = {
  every: string | null
  until: string | null
  max_runs: number | null
  budget: RepeatBudget | null
  paused: RepeatPause | null
  next_due: string | null
  reason: string | null
  runs: number
  last_run: { id: string; status: string; column: string } | null
  open_run: string | null
  spend_period: { cost_usd: number | null; missing_cost: number; budget: number; per: RepeatBudget["per"] } | null
}

export function runClosed(run: { status: string; phase: string }): boolean {
  return ["done", "failed", "cancelled"].includes(run.status) || ["done", "failed", "cancelled"].includes(run.phase)
}

export function periodStart(now: Date, per: RepeatBudget["per"]): number {
  const y = now.getUTCFullYear()
  const m = now.getUTCMonth()
  const d = now.getUTCDate()
  if (per === "day") return Date.UTC(y, m, d)
  if (per === "month") return Date.UTC(y, m, 1)
  return Date.UTC(y, m, d - ((now.getUTCDay() + 6) % 7))
}

function untilEnd(until: string): number {
  return Date.parse(`${until}T00:00:00.000Z`) + DAY
}

export function seriesBlock(now: Date, filedAt: string, repeat: Repeat, runs: RepeatRun[], guard: string | null): SeriesBlock {
  const ordered = [...runs].sort((a, b) => a.filedAt < b.filedAt ? -1 : a.filedAt > b.filedAt ? 1 : a.id < b.id ? -1 : 1)
  const last = ordered.at(-1)
  const open = [...ordered].reverse().find((run) => !runClosed(run))
  const endedUntil = !!repeat.until && now.getTime() >= untilEnd(repeat.until)
  const endedRuns = repeat.max_runs !== undefined && ordered.length >= repeat.max_runs
  const anchor = last?.filedAt ?? filedAt
  const next = repeat.every && !endedUntil && !endedRuns ? new Date(Date.parse(anchor) + everyMs(repeat.every)).toISOString() : null
  let spend: SeriesBlock["spend_period"] = null
  let budgetHit = false
  if (repeat.budget) {
    const start = periodStart(now, repeat.budget.per)
    let known = 0
    let knownAny = false
    let missing = 0
    for (const run of ordered) {
      const at = Date.parse(run.filedAt)
      if (at < start || at > now.getTime()) continue
      if (run.sessions > 0 && run.cost_usd === undefined) { missing++; continue }
      if (run.cost_usd === undefined) continue
      known += run.cost_usd
      knownAny = true
    }
    spend = {
      cost_usd: missing > 0 && !knownAny ? null : known,
      missing_cost: missing,
      budget: repeat.budget.cost,
      per: repeat.budget.per,
    }
    budgetHit = known >= repeat.budget.cost && (knownAny || missing === 0)
  }
  let reason: string | null = null
  if (repeat.paused) reason = repeat.paused.reason
  else if (endedUntil) reason = `The series ended on ${repeat.until}.`
  else if (endedRuns) reason = "The series has reached its run limit."
  else if (open) reason = "A run is still open."
  else if (guard) reason = guard
  else if (budgetHit) reason = `Spend is at the ${repeat.budget!.per} cap.`
  return {
    every: repeat.every ?? null,
    until: repeat.until ?? null,
    max_runs: repeat.max_runs ?? null,
    budget: repeat.budget ?? null,
    paused: repeat.paused ?? null,
    next_due: next,
    reason,
    runs: ordered.length,
    last_run: last ? { id: last.id, status: last.status, column: last.column } : null,
    open_run: open?.id ?? null,
    spend_period: spend,
  }
}

export function failureStreak(runs: RepeatRun[], limit: number, after?: string): boolean {
  const ordered = [...runs].sort((a, b) => a.filedAt < b.filedAt ? -1 : a.filedAt > b.filedAt ? 1 : 0)
  const recent = after ? ordered.filter((run) => run.filedAt > after) : ordered
  if (recent.length < limit) return false
  return recent.slice(-limit).every((run) => run.status === "failed" || run.status === "cancelled" || run.phase === "failed" || run.phase === "cancelled")
}
