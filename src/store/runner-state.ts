import type { BoardEvent } from "../events.ts"
import { sanitizeProviderText, type Cause } from "../cause.ts"
import { boundText, emptyBreaker, emptyRunner, isCount, isObject, type RunnerState, type SuspendedRole } from "./types.ts"

export function validRunnerV2(value: unknown): boolean {
  return isObject(value) && isObject(value.suspended) && isObject(value.failures) && isObject(value.days)
    && Object.values(value.failures).every(isCount) && Object.values(value.days).every(isCount)
    && Object.values(value.suspended).every((entry) => isObject(entry) && typeof entry.ts === "string"
      && isCount(entry.failures) && (entry.reason === undefined || typeof entry.reason === "string"))
}
export function validCause(value: unknown): boolean {
  return value === undefined || (isObject(value) && typeof value.kind === "string" && typeof value.message === "string"
    && (value.status === undefined || typeof value.status === "number") && (value.code === undefined || typeof value.code === "string")
    && (value.configured === undefined || typeof value.configured === "string") && (value.actual === undefined || typeof value.actual === "string")
    && (value.tool === undefined || typeof value.tool === "string") && (value.action === undefined || typeof value.action === "string")
    && (value.resource === undefined || typeof value.resource === "string"))
}
export function validRunnerV3(value: unknown): value is RunnerState {
  return isObject(value) && validRunnerV2(value) && isObject(value.level) && isObject(value.retryUntil) && isObject(value.probe)
    && Object.values(value.level).every(isCount)
    && Object.values(value.retryUntil).every((entry) => typeof entry === "string")
    && Object.values(value.probe).every((entry) => typeof entry === "string")
    && (value.quiet === undefined || (isObject(value.quiet) && Object.values(value.quiet).every(isCount)))
    && (value.resume === undefined || (isObject(value.resume) && Object.values(value.resume).every((entry) => isObject(entry) && typeof entry.session === "string" && isCount(entry.steps) && (entry.summary === undefined || typeof entry.summary === "string"))))
    && (value.worktrees === undefined || (isObject(value.worktrees) && Object.values(value.worktrees).every((entry) => isObject(entry) && typeof entry.path === "string" && typeof entry.branch === "string" && typeof entry.base === "string" && typeof entry.head === "string")))
    && isObject(value.suspended) && Object.values(value.suspended).every((entry) => isObject(entry) && typeof entry.until === "string" && isCount(entry.level) && validCause(entry.cause)
      && (entry.fingerprint === undefined || (isObject(entry.fingerprint) && typeof entry.fingerprint.config === "string" && typeof entry.fingerprint.model === "string" && (entry.fingerprint.credentials === undefined || typeof entry.fingerprint.credentials === "string"))))
    && validBreaker(value.breaker)
    && validOverrides(value.overrides)
}

function validOverrides(value: unknown): boolean {
  if (value === undefined) return true
  if (!isObject(value)) return false
  return Object.values(value).every((entry) => isObject(entry) && typeof entry.model === "string" && typeof entry.until === "string"
    && (entry.setAt === undefined || typeof entry.setAt === "string"))
}

export function validBreaker(value: unknown): boolean {
  if (value === undefined) return true
  if (!isObject(value) || typeof value.day !== "string" || !isCount(value.starts) || !isCount(value.exhausted)) return false
  if (value.last !== undefined && (!isObject(value.last) || typeof value.last.role !== "string" || !validCause(value.last.cause))) return false
  if (value.tripped === undefined) return true
  const tripped = value.tripped
  return isObject(tripped) && typeof tripped.day === "string" && typeof tripped.role === "string" && isCount(tripped.count) && typeof tripped.ts === "string" && validCause(tripped.cause)
}

export const countFor = (counts: Record<string, number>, key: string) => Object.hasOwn(counts, key) ? counts[key]! : 0

export function rollBreaker(runner: RunnerState, ts: string | undefined) {
  if (!runner.breaker) runner.breaker = emptyBreaker()
  if (!ts) return
  const day = ts.slice(0, 10)
  if (runner.breaker.day === day) return
  runner.breaker = { day, starts: 0, exhausted: 0 }
}

export function applyBreaker(runner: RunnerState, e: BoardEvent) {
  const d = e.data as Record<string, any>
  if (e.type === "runner_stopped") {
    if (d.retrying === true) return
    rollBreaker(runner, e.ts)
    const failedStart = d.reason === "start_failed" && d.outcome === "failed"
    const exhausted = !failedStart && isObject(d.cause) && d.cause.code === "resource_exhausted"
    if (!failedStart && !exhausted) return
    if (failedStart) runner.breaker.starts++
    else runner.breaker.exhausted++
    const last: NonNullable<RunnerState["breaker"]["last"]> = { role: typeof d.role === "string" ? d.role : "" }
    if (validCause(d.cause) && d.cause) last.cause = d.cause as Cause
    runner.breaker.last = last
    return
  }
  if (e.type === "runner_breaker_tripped") {
    rollBreaker(runner, e.ts)
    const tripped: NonNullable<RunnerState["breaker"]["tripped"]> = {
      day: typeof d.day === "string" ? d.day : e.ts?.slice(0, 10) ?? runner.breaker.day,
      role: typeof d.role === "string" ? d.role : "",
      count: isCount(d.count) ? d.count : runner.breaker.starts + runner.breaker.exhausted,
      ts: e.ts ?? "",
    }
    if (validCause(d.cause) && d.cause) tripped.cause = d.cause as Cause
    runner.breaker.tripped = tripped
    return
  }
  if (e.type === "runner_resumed" || e.type === "runner_breaker_reset") {
    rollBreaker(runner, e.ts)
    const owner = e.type === "runner_breaker_reset" || d.via === "cli" || d.via === "web"
    if (!owner) return
    runner.breaker.starts = 0
    runner.breaker.exhausted = 0
    delete runner.breaker.tripped
    delete runner.breaker.last
  }
}

export const sessionStarts = new WeakMap<RunnerState, Map<string, string>>()
export const startsOf = (runner: RunnerState) => {
  let starts = sessionStarts.get(runner)
  if (!starts) sessionStarts.set(runner, starts = new Map())
  return starts
}

export function accountDays(runner: RunnerState, e: BoardEvent) {
  const d = e.data as Record<string, any>
  if (e.type === "runner_started") {
    if (!e.ts || d.retry === true) return
    const day = e.ts.slice(0, 10)
    setRunnerValue(runner.days, day, countFor(runner.days, day) + 1)
    if (typeof d.session === "string") startsOf(runner).set(d.session, day)
    return
  }
  if (e.type !== "runner_stopped") return
  if (d.counted !== true && d.reason === "start_failed" && d.outcome === "failed" && (d.session === null || d.session === undefined) && e.ts) {
    const day = e.ts.slice(0, 10)
    setRunnerValue(runner.days, day, countFor(runner.days, day) + 1)
  }
  if (d.counted !== true && isObject(d.cause) && (d.cause.kind === "auth" || d.cause.kind === "model_unavailable") && e.ts) {
    const started = typeof d.session === "string" ? startsOf(runner).get(d.session) : undefined
    const day = started ?? e.ts.slice(0, 10)
    const left = countFor(runner.days, day) - 1
    if (left > 0) setRunnerValue(runner.days, day, left)
    else delete runner.days[day]
  }
  if (typeof d.session === "string") startsOf(runner).delete(d.session)
}

export function replayDays(runner: RunnerState, events: readonly BoardEvent[]) {
  runner.days = {}
  sessionStarts.set(runner, new Map())
  for (const event of events) accountDays(runner, event)
}

export const TEN_MIN = 600_000
/** A snapshot written before character-boundary cuts can keep the first half of an emoji. Replay drops it. */
export function repairSnapshotCuts(runner: RunnerState) {
  for (const note of Object.values(runner.resume ?? {})) {
    const summary = note?.summary
    if (typeof summary !== "string" || summary.length === 0) continue
    const end = summary.charCodeAt(summary.length - 1)
    if (end >= 0xD800 && end <= 0xDBFF) note.summary = summary.slice(0, -1)
  }
}
export function applyRunner(runner: RunnerState, e: BoardEvent) {
  applyBreaker(runner, e)
  const d = e.data as Record<string, any>
  switch (e.type) {
    case "runner_started":
      accountDays(runner, e)
      if (typeof d.probe === "string") setRunnerValue(runner.probe, d.role, d.probe)
      break
    case "runner_stopped": {
      if (d.retrying === true) { accountDays(runner, e); break }
      if (d.outcome === "failed") {
        const n = countFor(runner.failures, d.role) + 1
        setRunnerValue(runner.failures, d.role, n)
        if (e.ts) setRunnerValue(runner.retryUntil, d.role, new Date(Date.parse(e.ts) + (n === 1 ? 30_000 : 120_000)).toISOString())
      }
      if (d.outcome === "idle" || d.outcome === "limit") {
        const n = countFor(runner.quiet, d.role) + 1
        setRunnerValue(runner.quiet, d.role, n)
        setRunnerValue(runner.failures, d.role, 0)
        if (e.ts) setRunnerValue(runner.retryUntil, d.role, new Date(Date.parse(e.ts) + (n === 1 ? 30_000 : 120_000)).toISOString())
      }
      if (d.outcome === "advanced" || d.outcome === "failed") setRunnerValue(runner.quiet, d.role, 0)
      if (d.outcome === "advanced") {
        setRunnerValue(runner.failures, d.role, 0)
        delete runner.retryUntil[d.role]
        delete runner.level[d.role]
      }
      if (typeof d.resume_for === "string" && isObject(d.resume) && typeof d.resume.session === "string" && isCount(d.resume.steps)) {
        const note: RunnerState["resume"][string] = { session: d.resume.session, steps: d.resume.steps }
        if (typeof d.resume.summary === "string") note.summary = sanitizeProviderText(d.resume.summary, 500)
        setRunnerValue(runner.resume, d.resume_for, note)
      }
      accountDays(runner, e)
      delete runner.probe[d.role]
      break
    }
    case "worktree_created":
    case "worktree_reused":
      if (typeof d.id === "string" && typeof d.path === "string" && typeof d.branch === "string" && typeof d.base === "string" && typeof d.head === "string")
        runner.worktrees[d.id] = { path: d.path, branch: d.branch, base: d.base, head: d.head }
      break
    case "worktree_removed":
      if (typeof d.id === "string") delete runner.worktrees[d.id]
      break
    case "runner_suspended": {
      const level = typeof d.level === "number" ? d.level : 0
      const until = typeof d.until === "string" ? d.until : new Date(Date.parse(e.ts) + TEN_MIN).toISOString()
      const entry: SuspendedRole = { ts: e.ts, failures: d.failures, until, level }
      if (typeof d.reason === "string") entry.reason = d.reason
      if (validCause(d.cause) && d.cause) entry.cause = d.cause as Cause
      if (isObject(d.fingerprint) && typeof d.fingerprint.config === "string" && typeof d.fingerprint.model === "string") {
        entry.fingerprint = { config: d.fingerprint.config, model: d.fingerprint.model }
        if (typeof d.fingerprint.credentials === "string") entry.fingerprint.credentials = d.fingerprint.credentials
      }
      setRunnerValue(runner.suspended, d.role, entry)
      setRunnerValue(runner.failures, d.role, 0)
      setRunnerValue(runner.quiet, d.role, 0)
      setRunnerValue(runner.level, d.role, level)
      delete runner.retryUntil[d.role]
      delete runner.probe[d.role]
      break
    }
    case "runner_card_parked":
      setRunnerValue(runner.failures, d.role, 0)
      setRunnerValue(runner.quiet, d.role, 0)
      delete runner.retryUntil[d.role]
      break
    case "runner_resumed":
      delete runner.suspended[d.role]
      setRunnerValue(runner.failures, d.role, 0)
      setRunnerValue(runner.quiet, d.role, 0)
      delete runner.retryUntil[d.role]
      delete runner.probe[d.role]
      break
    case "runner_model_override": {
      if (typeof d.role !== "string" || !d.role) break
      if (!runner.overrides) runner.overrides = {}
      if (typeof d.model !== "string" || !d.model) { delete runner.overrides[d.role]; break }
      setRunnerValue(runner.overrides, d.role, {
        model: d.model,
        until: typeof d.until === "string" ? d.until : "",
        ...(e.ts ? { setAt: e.ts } : {}),
      })
      break
    }
  }
}
export const setRunnerValue = <T>(map: Record<string, T>, key: string, value: T) =>
  Object.defineProperty(map, key, { value, writable: true, enumerable: true, configurable: true })
