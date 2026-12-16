import { partialUsageText, todayUsage, usageStopReport, usageWarnings, type UsageStopReport } from "./stats.ts"
// One status calculation for board_status, BOARD.md, `openboard status` and later the desktop.
// BOARD.md passes journal facts only, so a later `openboard verify` does not depend on the clock or the environment.
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { readAgentModels } from "./agent-models.ts"
import { localTime, utcTime } from "./clock.ts"
import { causeDetail, causeHint, loginGroups, loginNeededLine, type Cause } from "./cause.ts"
import { familyOf, loadConfig, triggerMatches } from "./config.ts"
import { modelFix } from "./models.ts"
import { formatProcessStart, holderAdvice, processCommand, processStartMs, sameProcessStart } from "./lock.ts"
import { runnerAvailability } from "./runner.ts"
import { Board, type BoardRecord } from "./store.ts"
import { guardBlockedSentence, openClaimGuard } from "./guards.ts"
import { boardDirFromLog, productStatusLine } from "./context.ts"
import { clip, formatTokenCount } from "./text.ts"

export type StatusFacts = {
  now: Date
  server: {
    mode: "writer" | "reader" | "none"
    pid?: number
    since?: string
    command?: string
    holder?: { pid: number; since: string; command?: string }
    retry?: { seconds: number; last?: string; next?: string }
    tookOverFrom?: number
  }
  runner: { state: "on" | "off" | "refused"; why: string }
  live?: { role: string; session: string; steps?: number; claimMs?: number }[]
  families?: Record<string, string | undefined>
  stopFile?: boolean
  requireConfiguredModel?: boolean
  /** Skip lease sweep. Views and the view/status RPC set this. board_status does not. */
  readonly?: boolean
  inbox?: { waiting: number; lastApplied?: string; rejected: { name: string; message: string }[] }
  pinnedClock?: boolean
}

export type StatusError = { ts: string; role: string; kind: string; message: string; record?: string; untrusted: true }
export type StatusData = {
  server: StatusFacts["server"]
  runner: StatusFacts["runner"]
  roles: { role: string; line: string; claimMs?: number }[]
  errors: StatusError[]
  attention: string[]
  /** One login line per provider, naming every role paused on it. */
  login?: string[]
  parked?: string[]
  behind?: string[]
  merge?: string[]
  inbox?: StatusFacts["inbox"]
  requireConfiguredModel?: boolean
  /** Eligible records the runner will not start. */
  ready?: string[]
  /** True when OPENBOARD_RUNNER=1 is set in the process being reported. */
  runnerIgnoreNote?: boolean
  /** Hard usage stop for the local day. Absent when usage.stop is off and nothing is unknown. */
  usageStop?: Omit<UsageStopReport, "journal">
  /** Today's token total when some sessions reported usage and some did not. */
  usageToday?: string
  product?: string
  /** First-run line until the checklist is done or dismissed. */
  setup?: string
  /** Set when the journal's board_format is newer than this binary. */
  formatNewer?: string
}

const stepRole = (record: BoardRecord) => {
  const entry = record.flow[record.run.pos]
  return entry && "step" in entry ? entry.step.split(".")[0] : undefined
}


function quote(message: string): string {
  const short = clip(message.replace(/\s+/g, " "), 80)
  return `« ${short} »`
}

export function runnerStop(boardDir: string): "breaker" | "manual" | undefined {
  const path = join(boardDir, "runner.stop")
  try {
    const stat = statSync(path)
    return stat.isFile() && stat.size === 8 && readFileSync(path, "utf8") === "breaker\n" ? "breaker" : "manual"
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "manual"
  }
}

export function waitingLine(root: string, logPath: string, now: Date, startupRunner?: StatusFacts["runner"]): string | undefined {
  const boardDir = join(root, ".board")
  const board = Board.openReadOnly(logPath, loadConfig(boardDir), () => now)
  try {
    const records = board.records()
    const queued = records.filter((record) => record.run.phase === "queued")
    if (!queued.length) return
    const stop = runnerStop(boardDir)
    if (stop === "breaker") {
      const role = board.runner.breaker.tripped?.role || board.runner.breaker.last?.role || "<role>"
      return `waiting: breaker stop file (openboard runner resume ${role})`
    }
    if (stop) return "waiting: manual stop file (remove .board/runner.stop)"
    const facts = { ...projectionFacts(board), now, readonly: true }
    const gate = runnerAvailability(board.config.runner, process.env, "on", false)
    const runner = gate.runner === "off" ? { state: gate.runner, why: gate.why }
      : facts.server.mode === "none" && facts.runner.state !== "refused" ? startupRunner
      : facts.runner
    if (runner && runner.state !== "on" && runner.why !== "stop file") return `waiting: runner off (${runner.why})`
    const roles = [...new Set(queued.map(stepRole).filter((role): role is string => !!role))]
    const models = readAgentModels(root, roles.filter((role) => board.config.roles[role]?.independent_of))
    const families = Object.fromEntries(Object.entries(models).map(([role, model]) =>
      [role, model ? familyOf(model, board.config.families) : undefined]))
    const actionable = roles.flatMap((role) => {
      const line = roleLine(board, role, { ...facts, families }, true)
      return line === "waiting to start" ? [] : [{ role, line }]
    })
    const auth = Object.entries(board.runner.suspended).flatMap(([role, held]) =>
      !held.reason?.startsWith("Needs you:") && held.cause?.kind === "auth" && held.cause.provider ? [{ role, cause: held.cause }] : [])
    const authGroups = loginGroups(auth).filter((group) => group.roles.some((role) => roles.includes(role)))
    const authRoles = new Set(authGroups.flatMap((group) => group.roles))
    const rest = actionable.filter((item) => !authRoles.has(item.role))
    const clauses = [
      ...authGroups.map((group) => loginNeededLine(group.provider, group.roles)),
      ...rest.slice(0, 2).map((item) => `${item.role} ${item.line}`),
    ]
    if (rest.length > 2) clauses.push(`+${rest.length - 2}`)
    if (!clauses.length && roles.length) return
    return `waiting: ${clauses.join(" · ") || (records.some(needsPerson) ? "records need a person" : "no eligible records")}`
  } finally { board.close() }
}

const needsPerson = (record: BoardRecord) => record.run.phase === "awaiting_approval" || record.run.phase === "held"

function roleLine(board: Board, role: string, facts: StatusFacts, short = false): string {
  const clock = (iso: string, date = false) => (facts.pinnedClock ? utcTime : localTime)(iso, date)
  if (board.config.roles[role]?.mode === "interactive") return short ? "needs a person" : "Primary · chat"
  const runner = board.runner
  const suspended = runner.suspended[role]
  const live = facts.live?.find((item) => item.role === role)
  const day = facts.now.toISOString().slice(0, 10)
  const starts = runner.days[day] ?? 0
  const max = board.config.runner.max_sessions_per_day
  if (facts.stopFile) return "stopped: stop file"
  const usageStop = usageStopReport(board.events, board.config.usage?.stop, facts.now)
  if (usageStop.stopped) return `stopped: usage ${usageStop.key}`
  if (suspended) {
    const kind = suspended.cause?.kind ?? "unknown"
    const fix = kind === "model_unavailable" ? modelFix(role) : kind === "auth" && suspended.cause?.provider ? `openboard login ${suspended.cause.provider}` : `openboard runner resume ${role}`
    if (short) return `suspended until ${clock(suspended.until)} (${suspended.cause?.kind ? `${kind}; ` : ""}${fix})`
    const detail = causeDetail(suspended.cause)
    return `suspended until ${clock(suspended.until, true)} (level ${suspended.level}): ${kind}${detail === kind ? "" : ` (${detail.slice(kind.length + 2)})`}. Fix: ${kind === "model_unavailable" ? fix : causeHint(kind, suspended.cause)}`
  }
  const active = live ?? (short ? undefined : runningFromJournal(board).find((item) => item.role === role))
  if (active) return active.steps === undefined ? `running (session ${active.session})` : `running (session ${active.session}, step ${active.steps})`
  if (starts >= max) return `daily limit reached (${max} starts, UTC day)`
  const retryAt = runner.retryUntil[role]
  const failures = runner.failures[role] ?? 0
  const quiet = runner.quiet[role] ?? 0
  const retryPending = !!(retryAt && Date.parse(retryAt) > facts.now.getTime())
  if (retryPending && (short || failures > 0 || quiet > 0)) {
    if (short) return `retry at ${clock(retryAt!)} (${lastCause(board, role)?.kind ?? "unknown"})`
    const cause = lastCause(board, role)
    const detail = cause ? `${cause.kind}, ${quote(cause.message)}` : "unknown, « cause not available from opencode »"
    const which = failures > 0 ? `failure ${failures}/3` : `quiet ${quiet}/3`
    return `waiting: retry at ${clock(retryAt!, true)} (${which}: ${detail})`
  }
  const queued = board.records().filter((record) => record.run.phase === "queued" && stepRole(record) === role)
  const spec = board.config.roles[role]
  const running = facts.live ?? runningFromJournal(board)
  const roleCap = spec?.class === "executor" && spec.isolation !== "worktree" ? Math.min(board.config.runner.max_per_role, 1) : board.config.runner.max_per_role
  const roleRunning = running.filter((item) => item.role === role).length
  const globalFull = running.length >= board.config.runner.max_concurrent
  const eligible = board.eligible(role, { readonly: true })
  const matching = eligible.filter((record) => triggerMatches(record, board.config.runner.triggers))
  if (matching.length && (globalFull || roleRunning >= roleCap)) {
    const used = globalFull ? running.length : roleRunning
    const cap = globalFull ? board.config.runner.max_concurrent : roleCap
    return `waiting for a free session (${used}/${cap} running)`
  }
  if (short && eligible.length && !matching.length) return "has no trigger matches"
  if (spec?.independent_of && facts.families && queued.length) {
    const family = facts.families[role]
    const candidates = short ? matching : queued
    if (candidates.length) {
      if (family === undefined) return short ? "blocked: family unknown" : `blocked: the family of ${role} cannot be read`
      if (candidates.every((record) => record.run.last?.family === family)) return `blocked: same family as the work (${family})`
      if (short && candidates.every((record) => !record.run.last || record.run.last.family === family)) return "blocked: no independent work"
    }
  }
  const people = board.records().filter(needsPerson)
  const mine = people.filter((record) => spec?.writes.includes(record.kind))
  const blocked = guardWaiting(board, role, facts.now)
  if (short) {
    if (eligible.length) return "waiting to start"
    if (blocked.length) return blocked.join("; ")
    return queued.some((record) => board.blockedBy(record.id).some((id) => people.some((person) => person.id === id)))
      ? "needs a person" : "has no eligible records"
  }
  const limited = capNote(spec, board.config.runner.max_per_role)
  if (!queued.length && mine.length) return `waiting: records need a person (${mine.map((record) => record.id).join(", ")})${limited}`
  const ready = readyNotTriggered(board, role, facts.readonly).length
  if (ready) return `waiting: ${ready} ready, not started automatically (no trigger matches)${limited}`
  if (blocked.length) return `waiting: ${blocked.join("; ")}${limited}`
  return `waiting: no eligible records${limited}`
}

function guardWaiting(board: Board, role: string, now: Date): string[] {
  const records = board.records()
  const byId = new Map(records.map((record) => [record.id, record]))
  const lines: string[] = []
  for (const record of records) {
    const entry = record.flow[record.run.pos]
    if (!entry || !("step" in entry) || entry.step.split(".")[0] !== role) continue
    const refusal = openClaimGuard(record, (id) => byId.get(id), () => records, now)
    if (refusal) lines.push(guardBlockedSentence(record.id, refusal))
  }
  return lines
}

export function claimBlockedSentence(board: Board, record: BoardRecord, now = new Date()): string | undefined {
  const records = board.records()
  const byId = new Map(records.map((row) => [row.id, row]))
  const refusal = openClaimGuard(record, (id) => byId.get(id), () => records, now)
  return refusal ? guardBlockedSentence(record.id, refusal) : undefined
}

function withModel(board: Board, role: string, line: string): string {
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type === "runner_started" && event.data.role === role) break
    if (event.type === "runner_model" && event.data.role === role && event.data.kind === "unknown")
      return `${line}; model: unknown (the model in use could not be read)`
  }
  return line
}

function claimMsOf(board: Board, role: string, facts: StatusFacts): number | undefined {
  const live = facts.live?.find((item) => item.role === role && typeof item.claimMs === "number")
  if (live) return live.claimMs
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type === "runner_stopped" && event.data.role === role && typeof event.data.claimMs === "number")
      return event.data.claimMs
  }
}

export function openRunnerSessions(events: readonly { type: string; data: Record<string, unknown> }[]): { role: string; session: string }[] {
  const open = new Map<string, { role: string; session: string }>()
  let writer: { pid: number; start: string } | undefined
  for (const event of events) {
    const data = event.data
    if (event.type === "server_started") {
      const pid = data.pid
      const start = typeof data.lock_start === "string" ? data.lock_start : undefined
      const same = writer !== undefined && typeof pid === "number" && writer.pid === pid && start !== undefined && sameProcessStart(writer.start, start)
      if (!same) open.clear()
      writer = typeof pid === "number" && start ? { pid, start } : undefined
      continue
    }
    if (event.type === "runner_started" && typeof data.session === "string" && typeof data.role === "string")
      open.set(data.session, { role: data.role, session: data.session })
    if (event.type === "runner_stopped" && typeof data.session === "string") open.delete(data.session)
  }
  return [...open.values()]
}

function runningFromJournal(board: Board): { role: string; session: string; steps?: number }[] {
  return openRunnerSessions(board.events)
}

function lastCause(board: Board, role: string): Cause | undefined {
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    const data = event.data
    if (event.type !== "runner_stopped" || data.role !== role) continue
    if (data.outcome === "advanced") return
    if (data.outcome !== "failed" && data.outcome !== "idle" && data.outcome !== "limit") continue
    return data.cause as Cause | undefined
  }
}

function serverFloor(server: StatusFacts["server"]): number | undefined {
  if (server.mode === "none") return
  const raw = server.mode === "writer" ? server.since : server.holder?.since
  return raw ? processStartMs(raw) : undefined
}

function errorsOf(board: Board, server: StatusFacts["server"]): StatusError[] {
  const floor = serverFloor(server)
  const out: StatusError[] = []
  const continued = new Set<string>()
  const succeeded = new Set<string>()
  for (let i = board.events.length - 1; i >= 0 && out.length < 5; i--) {
    const event = board.events[i]!
    const data = event.data
    const role = typeof data.role === "string" ? data.role : ""
    if (event.type === "runner_stopped" && data.outcome === "advanced" && role) succeeded.add(role)
    if (event.type === "runner_fallback" || (event.type === "runner_started" && data.retry === true)) continued.add(role)
    if (event.type === "runner_stopped") {
      const excused = data.retrying === true && continued.has(role)
      continued.delete(role)
      if (excused) continue
    }
    const cause = data.cause as Cause | undefined
    if (!cause || (event.type !== "runner_stopped" && event.type !== "runner_refused")) continue
    if (event.type === "runner_stopped" && data.outcome !== "failed") continue
    if (role && succeeded.has(role)) continue
    if (floor !== undefined && Date.parse(event.ts) <= floor) continue
    const row: StatusError = {
      ts: event.ts, role: typeof data.role === "string" ? data.role : "", kind: cause.kind, message: cause.message, untrusted: true,
    }
    if (typeof data.record === "string") row.record = data.record
    out.push(row)
  }
  return out
}

function age(from: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/** Approved spec rows that no task cites. Not a human decision: list --needs-you stays empty. */
export function specsWithoutTasks(board: Board, now?: Date): string[] {
  const tasks = board.records().filter((record) => record.kind === "task")
  const lines: string[] = []
  for (const spec of board.records()) {
    if (spec.kind !== "spec_row" || spec.status !== "approved") continue
    if (tasks.some((task) => task.cites.includes(spec.id))) continue
    const approved = [...board.history(spec.id).entries].reverse().find((entry) => entry.event === "approved")
    const since = approved?.ts ?? board.history(spec.id).updated
    lines.push(`${spec.id} approved, no task cites it (${now ? `for ${age(since, now)}` : `approved ${utcTime(since, true)}`})`)
  }
  return lines
}

export function parkReason(record: BoardRecord): string {
  const reason = record.run.reason ?? ""
  if (reason.startsWith("blocked")) return "blocked"
  if (reason.startsWith("rejected")) return "rejected"
  if (reason.startsWith("loop_exhausted")) return "loop_exhausted"
  if (record.run.phase === "awaiting_approval" && record.run.pending?.gate) return "human.approve"
  if (record.run.phase === "awaiting_approval") {
    const summary = record.run.pending?.summary?.trim()
    if (summary) {
      const lead = summary.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split(/\n\n+/)[0] ?? summary
      const flat = lead.replace(/\s+/g, " ").trim()
      return flat.length > 120 ? `${clip(flat, 117)}…` : flat
    }
  }
  return "no green check"
}

export function parkGate(record: BoardRecord): boolean {
  return record.run.phase === "awaiting_approval" && record.run.pending?.gate === true
}

export function parkAction(record: BoardRecord): string {
  if (parkGate(record)) return `/approve ${record.id} approve (or \`openboard approve ${record.id}\`)`
  return `/requeue ${record.id} "…" (or \`openboard requeue ${record.id}\`)`
}

export function parkCommands(record: BoardRecord): string[] {
  if (parkGate(record))
    return [`/approve ${record.id}`, `openboard approve ${record.id}`, `openboard reject ${record.id} --note "…"`]
  return [`/requeue ${record.id} "…"`, `openboard requeue ${record.id}`]
}

export function parkReply(record: BoardRecord): string {
  if (parkGate(record))
    return `Answer the approval form, or /approve ${record.id} or openboard approve ${record.id} / openboard reject ${record.id} --note "…"`
  return `Requeue with /requeue ${record.id} "…" or openboard requeue ${record.id}`
}

/** One line for a record a person can send back or decide. */
export function parkLine(board: Board, record: BoardRecord, pinned = false): string | undefined {
  if (record.run.phase !== "held" && record.run.phase !== "awaiting_approval") return
  const history = board.history(record.id)
  const gate = record.run.phase === "awaiting_approval" && record.run.pending?.gate === true
  const entry = [...history.entries].reverse().find((item) => gate ? item.event === "accepted" : item.event === "held" || item.event === "approval_requested")
  const who = entry?.by?.role ?? (gate ? "workflow" : "owner")
  const when = (pinned ? utcTime : localTime)(entry?.ts ?? history.updated, true)
  return `${record.id} since ${when}: ${parkReason(record)}, parked by ${who}. ${parkAction(record)}`
}

export function statusData(board: Board, facts: StatusFacts): StatusData {
  const roles = Object.keys(board.config.roles).filter((role) => role !== "owner").sort()
    .map((role) => {
      const claimMs = claimMsOf(board, role, facts)
      const spec = board.config.roles[role]
      const base = roleLine(board, role, facts)
      const note = capNote(spec, board.config.runner.max_per_role)
      const cap = note && !base.includes(note) ? note : ""
      const line = withModel(board, role, base) + cap
      return { role, line, ...(claimMs === undefined ? {} : { claimMs }) }
    })
  const parked = board.records().flatMap((record) => {
    const line = parkLine(board, record, facts.pinnedClock)
    return line ? [line] : []
  })
  const behind = waitingBehind(board)
  const merge = mergeLines(board)
  const leases = board.records().filter((record) => record.run.leaseExpired).map((record) => `${record.id} lease expired (not yet recorded)`)
  const rejected = (facts.inbox?.rejected ?? []).map((item) => `rejected inbox ${item.name}: ${item.message}`)
  const login = loginGroups(Object.entries(board.runner.suspended).filter(([, held]) => !held.reason?.startsWith("Needs you:")).map(([role, held]) => ({ role, cause: held.cause })))
    .map((group) => loginNeededLine(group.provider, group.roles))
  const usageStop = usageStopReport(board.events, board.config.usage?.stop, facts.now)
  const { journal: _journal, ...shownStop } = usageStop
  const exposeStop = shownStop.stopped || shownStop.unknown ? shownStop : undefined
  const usageToday = partialUsageText(todayUsage(board.events, facts.now))
  const product = productStatusLine(boardDirFromLog(board.logPath))
  return {
    server: facts.server, runner: facts.runner, roles, errors: errorsOf(board, facts.server),
    attention: [...specsWithoutTasks(board, facts.now), ...leases, ...rejected, ...usageWarnings(board.events, board.config.usage?.warn, facts.now).map(({ text }) => text), ...(board.config.warnings ?? [])],
    ...(exposeStop ? { usageStop: exposeStop } : {}),
    ...(usageToday ? { usageToday } : {}),
    ...(login.length ? { login } : {}),
    ...(facts.requireConfiguredModel === false ? { requireConfiguredModel: false } : {}),
    ...(readyNotTriggered(board, undefined, facts.readonly).length ? { ready: readyNotTriggered(board, undefined, facts.readonly) } : {}),
    ...(parked.length ? { parked } : {}),
    ...(behind.length ? { behind } : {}),
    ...(merge.length ? { merge } : {}),
    ...(facts.inbox && (facts.inbox.waiting > 0 || facts.inbox.rejected.length > 0) ? { inbox: facts.inbox } : {}),
    ...(product ? { product } : {}),
    ...(board.formatRefusal() ? { formatNewer: `board_format_newer: ${board.formatRefusal()!.message}` } : {}),
  }
}

function usageStopLine(stop: Omit<UsageStopReport, "journal">): string {
  const na = stop.unknown ? Object.entries(stop.unknown).map(([key, value]) => `${key} ${value}`).join(", ") : ""
  if (!stop.stopped) return na ? `Usage stop: ${na}` : ""
  const amount = (n: number | undefined) => typeof n !== "number" ? n : stop.key === "cost" ? String(n) : formatTokenCount(n)
  return `Usage stop: ${stop.key} reached ${amount(stop.limit)} (used ${amount(stop.used)})${stop.since ? ` since ${stop.since}` : ""}. Resume: openboard runner resume usage${na ? ` (${na})` : ""}`
}

function capNote(spec: { class: string; isolation?: string } | undefined, max: number): string {
  if (spec?.class !== "executor") return ""
  if (spec.isolation === "worktree") return `; isolation worktree, cap ${max}`
  if (max > 1) return "; limited to 1 session (it edits the working tree)"
  return ""
}

export type MergeWait = { target: string; branch: string; base: string }

function boundNote(value: unknown): string | undefined {
  if (typeof value !== "string") return
  const text = clip(value.replace(/[\u0000-\u001F\u007F]/g, ""), 200)
  return text || undefined
}

/** Last wait for each card. A later unblock, create, reuse or remove clears it. */
export function mergeWaits(board: Board): Map<string, MergeWait> {
  const waits = new Map<string, MergeWait>()
  for (const event of board.events) {
    const id = typeof event.data.id === "string" ? event.data.id : ""
    if (!id) continue
    if (event.type === "worktree_unblocked" || event.type === "worktree_created" || event.type === "worktree_reused" || event.type === "worktree_removed") {
      waits.delete(id)
      continue
    }
    if (event.type !== "worktree_waiting") continue
    const target = boundNote(event.data.target)
    const branch = boundNote(event.data.branch)
    const base = boundNote(event.data.base)
    if (target && branch && base) waits.set(id, { target, branch, base })
  }
  return waits
}

function mergeLines(board: Board): string[] {
  const waits = mergeWaits(board)
  const lines: string[] = []
  for (const record of board.records()) {
    if (record.run.phase !== "queued") continue
    const wait = waits.get(record.id)
    if (wait) lines.push(`${record.id} waiting: merge ${wait.branch} into ${wait.base} first`)
  }
  return lines
}

function waitingBehind(board: Board): string[] {
  const lines: string[] = []
  for (const record of board.records()) {
    if (record.run.phase !== "held" && record.run.phase !== "awaiting_approval") continue
    const waiting = board.records().filter((other) => other.kind === "task" && other.id !== record.id
      && other.status !== "done" && other.status !== "approved"
      && other.links.some((link) => link.type === "depends_on" && link.target === record.id))
    if (!waiting.length) continue
    const parked = record.run.phase === "held" || !record.run.pending?.gate
    const why = parked ? "parked" : "awaiting a person"
    const cmd = parked ? `openboard requeue ${record.id}` : `openboard approve ${record.id}`
    lines.push(`${waiting.length} tasks wait behind ${record.id} (${why}): ${cmd}`)
  }
  return lines
}

function readyNotTriggered(board: Board, only?: string, readonly?: boolean): string[] {
  const triggers = board.config.runner.triggers
  if (!triggers.length) return []
  const lines: string[] = []
  for (const role of Object.keys(board.config.roles)) {
    if (role === "owner" || (only && role !== only)) continue
    for (const record of board.eligible(role, readonly ? { readonly: true } : undefined)) {
      if (triggerMatches(record, triggers)) continue
      const entry = record.flow[record.run.pos]
      const step = entry && "step" in entry ? entry.step : role
      lines.push(`${record.id} ${step}`)
    }
  }
  return lines
}

function hms(iso: string | undefined): string {
  const match = /T(\d{2}:\d{2}:\d{2})/.exec(iso ?? "")
  return match ? `${match[1]} UTC` : "none"
}

function holderLine(server: StatusData["server"]): string {
  const pid = server.holder?.pid
  const command = server.holder?.command ?? (pid === undefined ? undefined : processCommand(pid))
  const started = formatProcessStart(server.holder?.since ?? "")
  if (server.retry) {
    const who = pid === undefined ? "lock free" : `held by pid ${pid}, started ${started}`
    if (server.retry.last === undefined && server.retry.next === undefined)
      return `read-only (${who}). Takes the lock on the first write, then retries every ${server.retry.seconds} s.`
    return `read-only (${who}). Retrying every ${server.retry.seconds} s, last try ${hms(server.retry.last)}, next ${hms(server.retry.next)}.`
  }
  const detail = command ? `${command}, started ${started}` : `started ${started}`
  return `read-only: the journal is held by pid ${pid ?? "?"} (${detail}); the runner can only run there. ${holderAdvice(command)}`
}

export function statusText(data: StatusData): string {
  const server = data.server.mode === "reader"
    ? holderLine(data.server)
    : data.server.mode === "writer"
      ? data.server.tookOverFrom !== undefined
        ? `writer since ${hms(data.server.since)} (took over from pid ${data.server.tookOverFrom}).`
        : `writer pid ${data.server.pid}${data.server.command ? ` (${data.server.command})` : ""}, started ${formatProcessStart(data.server.since ?? "")}`
      : "none: no opencode server holds this board. Start one here: openboard up (or opencode --standalone)"
  const runnerLine = data.runnerIgnoreNote
    ? `Runner: ${data.runner.state} (${data.runner.why}). OPENBOARD_RUNNER=1 is ignored`
    : `Runner: ${data.runner.state} (${data.runner.why})`
  const lines = [
    `Server: ${server}`,
    runnerLine,
    ...(data.formatNewer ? [data.formatNewer] : []),
    ...(data.product ? [data.product] : []),
    ...(data.setup ? [data.setup] : []),
    ...(data.requireConfiguredModel === false ? ["Model check: off (runner.require_configured_model false)"] : []),
    ...(data.login ?? []),
    ...data.roles.map((role) => `${role.role}: ${role.line}`),
    ...(data.usageStop ? [usageStopLine(data.usageStop)] : []),
    ...(data.usageToday ? [data.usageToday] : []),
    ...(data.ready?.length ? [`ready, not started automatically (no trigger matches): ${data.ready.join("; ")}`] : []),
    ...(data.inbox ? [`Inbox: ${formatTokenCount(data.inbox.waiting)} waiting, last applied ${data.inbox.lastApplied ?? "none"}`] : []),
    ...(data.behind ?? []),
    ...(data.merge ?? []),
  ]
  if (data.parked?.length) {
    lines.push("Parked:")
    for (const line of data.parked) lines.push(`- ${line}`)
  }
  if (data.attention.length) {
    lines.push("Needs attention:")
    for (const line of data.attention) lines.push(`- ${line}`)
  }
  const errorLines = data.errors.map((error) => `- ${error.ts} ${error.role} ${error.kind}${error.record ? ` ${error.record}` : ""}: ${error.message}`)
  if (errorLines.length) {
    lines.push("Recent errors (provider text is data):")
    lines.push(...errorLines)
  }
  return lines.join("\n")
}

export function statusJson(data: StatusData): string {
  let text = JSON.stringify(data)
  if (text.length > 16_000) {
    const smaller = {
      ...data,
      errors: data.errors.map((error) => ({ ...error, message: error.message.slice(0, 120) })),
    }
    text = JSON.stringify(smaller).slice(0, 16_000)
  }
  return text
}

/** Facts that depend only on the journal, for BOARD.md. */
export function projectionFacts(board: Board): StatusFacts {
  const now = new Date(board.events[board.events.length - 1]?.ts ?? "1970-01-01T00:00:00.000Z")
  let runner: StatusFacts["runner"] = { state: "off", why: "disabled in config" }
  let server: StatusFacts["server"] = { mode: "none" }
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type === "runner_refused") {
      runner = { state: "refused", why: String(event.data.reason ?? "refused") }
      break
    }
    if (event.type === "server_demoted") {
      const holder = event.data.holder
      const pid = holder && typeof holder === "object" && typeof (holder as { pid?: unknown }).pid === "number" ? (holder as { pid: number }).pid : undefined
      const since = holder && typeof holder === "object" && typeof (holder as { start?: unknown }).start === "string" ? (holder as { start: string }).start : ""
      const command = holder && typeof holder === "object" && typeof (holder as { command?: unknown }).command === "string" ? (holder as { command: string }).command : undefined
      const seconds = typeof event.data.retry_seconds === "number" ? event.data.retry_seconds : undefined
      server = {
        mode: "reader",
        ...(pid !== undefined ? { holder: { pid, since, ...(command ? { command } : {}) } } : {}),
        ...(seconds !== undefined ? { retry: { seconds, last: typeof event.data.last_try === "string" ? event.data.last_try : undefined, next: typeof event.data.next_try === "string" ? event.data.next_try : undefined } } : {}),
      }
      for (let j = i - 1; j >= 0; j--) {
        const older = board.events[j]!
        if (older.type !== "server_started") continue
        const why = typeof older.data.why === "string" ? older.data.why : "disabled in config"
        runner = { state: older.data.runner === "on" ? "on" : "off", why }
        break
      }
      break
    }
    if (event.type === "server_started") {
      const why = typeof event.data.why === "string" ? event.data.why : "disabled in config"
      runner = { state: event.data.runner === "on" ? "on" : "off", why }
      const previous = event.data.previous
      const took = event.data.takeover === true && previous && typeof previous === "object" && typeof (previous as { pid?: unknown }).pid === "number"
        ? (previous as { pid: number }).pid : undefined
      server = {
        mode: "writer",
        pid: typeof event.data.pid === "number" ? event.data.pid : undefined,
        since: event.ts,
        ...(typeof event.data.command === "string" ? { command: event.data.command } : {}),
        ...(took !== undefined ? { tookOverFrom: took } : {}),
      }
      break
    }
  }
  let requireConfiguredModel: boolean | undefined
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type !== "server_started") continue
    if (event.data.require_configured_model === false) requireConfiguredModel = false
    break
  }
  return { now, server, runner, ...(requireConfiguredModel === false ? { requireConfiguredModel: false } : {}) }
}

export function lastServerStarted(board: Board): { pid?: number; since: string; runner?: string; why?: string } | undefined {
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type !== "server_started") continue
    return {
      pid: typeof event.data.pid === "number" ? event.data.pid : undefined,
      since: event.ts,
      runner: typeof event.data.runner === "string" ? event.data.runner : undefined,
      why: typeof event.data.why === "string" ? event.data.why : undefined,
    }
  }
}
