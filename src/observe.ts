import { readFileSync } from "node:fs"
import { join } from "node:path"
import { shortenTarget, type ActivityLine } from "./activity.ts"
import { quotaPauseWhy, sanitizeProviderText } from "./cause.ts"
import { limitsFor, triggerMatches, type Config, type Role } from "./config.ts"
import { openRunnerSessions } from "./status.ts"
import { usageStopReport } from "./stats.ts"
import type { BoardEvent } from "./events.ts"
import type { BoardRecord } from "./store.ts"
import { logText } from "./tail.ts"

type JournalEvent = Pick<BoardEvent, "ts" | "type" | "data"> & { seq?: number }

const STATUS = new Set(["filed", "claimed", "submitted", "advanced", "held", "released", "lease_expired", "lease_released", "approved", "requeued", "cancelled", "rejected", "decided", "failed"])

const clip = (value: unknown, max = 200) => typeof value === "string" && value ? sanitizeProviderText(value, max) : undefined

export function runnerGate(config: Config, env: NodeJS.ProcessEnv, boardDir?: string, stopFile?: boolean, events: readonly Pick<BoardEvent, "type" | "ts" | "data">[] = [], now = new Date()): { on: boolean; why: string; usageStopped: boolean } {
  let stop = stopFile === true
  if (boardDir) {
    try {
      readFileSync(join(boardDir, "runner.stop"), "utf8")
      stop = true
    } catch { /* absent stop file */ }
  }
  const usageStopped = usageStopReport(events, config.usage?.stop, now).stopped
  if (usageStopped) return { on: false, why: "usage stop", usageStopped: true }
  if (!config.runner.enabled || env.OPENBOARD_RUNNER === "0") return { on: false, why: "runner off", usageStopped: false }
  if (stop || config.runner.error) return { on: false, why: "runner off", usageStopped: false }
  return { on: true, why: "on", usageStopped: false }
}

function roleCap(config: Config, role: string): number {
  const spec = config.roles[role]
  return spec?.class === "executor" && spec.isolation !== "worktree" ? Math.min(config.runner.max_per_role, 1) : config.runner.max_per_role
}

export function roleIsBusy(events: readonly JournalEvent[], config: Config, role: string): boolean {
  const open = openRunnerSessions(events)
  if (open.length >= config.runner.max_concurrent) return true
  return open.filter((item) => item.role === role).length >= roleCap(config, role)
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)

function mergeWaitOf(events: readonly JournalEvent[], id: string): { branch: string; base: string } | undefined {
  let wait: { branch: string; base: string } | undefined
  for (const event of events) {
    if (event.data.id !== id) continue
    if (event.type === "worktree_unblocked" || event.type === "worktree_created" || event.type === "worktree_reused" || event.type === "worktree_removed") {
      wait = undefined
      continue
    }
    if (event.type !== "worktree_waiting") continue
    const branch = clip(event.data.branch)
    const base = clip(event.data.base)
    if (branch && base) wait = { branch, base }
  }
  return wait
}

function lastStopFor(events: readonly JournalEvent[], id: string): JournalEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type !== "runner_stopped") continue
    const data = event.data
    if (data.id === id || data.record === id || data.resume_for === id || (isObject(data.diag) && data.diag.card === id)) return event
  }
}

export function waitingReason(input: {
  column: string
  depends: string[]
  gate: { on: boolean; why: string; usageStopped: boolean }
  busy: boolean
  leaseActive: boolean
  triggered: boolean
  heldText?: string
  approvalText?: string
  id?: string
  events?: readonly JournalEvent[]
  leaseExpired?: boolean
  guard?: { code: string; text: string }
}): { kind?: string; code: string; text: string; ids?: string[] } | undefined {
  if (input.column !== "queued" && input.column !== "held" && input.column !== "needs_you") return
  if (input.depends.length) return { code: "blocked_by", text: `waiting on ${input.depends.join(", ")}`, ids: input.depends }
  if (input.column === "queued" && input.guard) return { kind: "guard", code: input.guard.code, text: input.guard.text }
  if (input.column === "needs_you") return { code: "needs_approval", text: input.approvalText || "Needs approval" }
  if (input.column === "held") return { code: "held", text: input.heldText || "Held" }
  const events = input.events ?? []
  const merge = input.id ? mergeWaitOf(events, input.id) : undefined
  if (merge) return { code: "merge_wait", text: `Waiting to merge ${merge.branch} into ${merge.base} first.` }
  if (input.gate.usageStopped) return { code: "usage_stopped", text: "Stopped: usage limit. New sessions are paused." }
  if (!input.gate.on) return { code: "no_runner", text: input.gate.why }
  if (input.leaseActive) return { code: "lease_active", text: "A session is running on this card." }
  if (input.busy) return { code: "role_busy", text: "The runner is at its session cap." }
  if (input.leaseExpired) return { code: "lease_expired", text: "The lease expired." }
  const stop = input.id ? lastStopFor(events, input.id) : undefined
  if (stop?.data.reason === "step_limit") return { code: "step_limit", text: "The last session stopped at the step limit." }
  const cause = stop && isObject(stop.data.cause) ? stop.data.cause : undefined
  if (typeof cause?.status === "number") {
    const provider = clip(cause.provider) || "provider"
    return { code: "provider_failing", text: `${provider} is failing (HTTP ${cause.status}).` }
  }
  if (!input.triggered) return { code: "not_triggered", text: "no trigger matches" }
  return { code: "queued", text: "Queued" }
}

export function failureOf(record: BoardRecord, events: readonly JournalEvent[], atFallback?: string): { code: string; text: string; at: string; session?: string; role?: string } | undefined {
  const id = record.id
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    const data = event.data
    const mine = data.id === id || data.record === id || data.resume_for === id || (isObject(data.diag) && data.diag.card === id)
    if (!mine) continue
    if (event.type === "advanced" && (data.status === "done" || data.phase === "done")) return
    if (event.type === "runner_stopped" && data.outcome === "advanced") return
    const session = typeof data.session === "string" ? data.session : undefined
    const role = typeof data.role === "string" ? data.role : undefined
    const who = { ...(session ? { session } : {}), ...(role ? { role } : {}) }
    if (event.type === "runner_stopped" && (data.outcome === "failed" || data.reason === "lease_expired")) {
      const cause = isObject(data.cause) ? data.cause : undefined
      const code = data.reason === "lease_expired" ? "lease_expired" : typeof cause?.kind === "string" ? cause.kind : typeof data.reason === "string" ? data.reason : "failed"
      const text = clip(cause?.message) || clip(data.reason) || code
      return { code, text, at: event.ts, ...who }
    }
    if (event.type === "requeued") {
      const text = clip(data.note) || clip(data.reason) || "requeued"
      return { code: "requeued", text, at: event.ts, ...who }
    }
    if ((event.type === "held" || event.type === "rejected") && typeof data.reason === "string" && data.reason.startsWith("rejected:")) {
      const text = clip(data.reason.slice("rejected:".length).trim()) || "rejected"
      return { code: "rejected", text, at: event.ts, ...who }
    }
  }
  const evidence = record.run.last?.evidence
  if (isObject(evidence) && typeof evidence.exit_code === "number" && evidence.exit_code !== 0 && atFallback) {
    return { code: "check", text: `exit ${evidence.exit_code}`, at: atFallback, ...(record.run.last?.role ? { role: record.run.last.role } : {}) }
  }
}

function sessionsFor(events: readonly JournalEvent[], id: string): Set<string> {
  const sessions = new Set<string>()
  for (const event of events) {
    const data = event.data
    const lease = isObject(data.lease) ? data.lease : undefined
    if (data.id === id && typeof lease?.session === "string") sessions.add(lease.session)
    if ((data.record === id || data.resume_for === id || (isObject(data.diag) && data.diag.card === id)) && typeof data.session === "string") sessions.add(data.session)
  }
  return sessions
}

function cleanTarget(target: string | undefined, roots: readonly string[]): string | undefined {
  if (!target) return
  const text = logText(shortenTarget(target, [...roots]), 80, [process.env.OPENCODE_SERVER_PASSWORD ?? ""], true)
  return text || undefined
}

export type CardEvent = {
  seq: number
  t: string
  session?: string
  kind: "tool" | "status" | "runner" | "handoff" | "worklog"
  verb: string
  target?: string
  durationMs?: number
  ok?: boolean
  reason?: string
  role?: string
  via?: string
  outcome?: string
}

function dataSession(data: Record<string, unknown>): string | undefined {
  if (typeof data.session === "string") return data.session
  if (isObject(data.lease) && typeof data.lease.session === "string") return data.lease.session
  if (isObject(data.last) && typeof data.last.session === "string") return data.last.session
}

function dataRole(data: Record<string, unknown>): string | undefined {
  if (typeof data.role === "string") return data.role
  if (isObject(data.by) && typeof data.by.role === "string") return data.by.role
  if (isObject(data.lease) && typeof data.lease.role === "string") return data.lease.role
  if (isObject(data.last) && typeof data.last.role === "string") return data.last.role
}

function dataVia(data: Record<string, unknown>): string | undefined {
  if (typeof data.via === "string" && data.via) return data.via
  if (isObject(data.by) && typeof data.by.via === "string" && data.by.via) return data.by.via
}

function toolVerb(tool: string): string {
  const name = tool.toLowerCase()
  if (name === "skill" || name === "load_skill") return "Loaded skill"
  if (name === "board_submit") return "Submitted"
  if (name === "board_verify") return "Verified"
  if (name === "read" || name === "grep" || name === "glob" || name === "list") return "Read"
  if (name === "edit" || name === "write" || name === "patch" || name === "apply_patch" || name === "multiedit") return "Edited"
  return "Ran"
}

function buildStream(events: readonly JournalEvent[], activity: readonly ActivityLine[], scope: { card?: string; session?: string }, opts: { roots?: readonly string[]; roles?: Record<string, Role | undefined> } = {}): CardEvent[] {
  const card = scope.card
  const sessions = card ? sessionsFor(events, card) : new Set<string>()
  if (scope.session) sessions.add(scope.session)
  const pending = new Map<string, ActivityLine[]>()
  for (const line of activity) {
    if (line.type !== "tool" || !sessions.has(line.session)) continue
    const list = pending.get(line.session)
    if (list) list.push(line)
    else pending.set(line.session, [line])
  }
  const cursor = new Map<string, number>()
  const phase = new Map<string, string>()
  const claimRole = new Map<string, string>()
  const built: CardEvent[] = []
  for (const event of events) {
    if (typeof event.seq !== "number") continue
    const data = event.data
    const session = dataSession(data)
    const role = dataRole(data)
    const id = typeof data.id === "string" ? data.id : card
    if (card && data.id === card && event.type === "claimed" && role) claimRole.set(card, role)
    if (!card && scope.session && session === scope.session && event.type === "claimed" && role && typeof data.id === "string") claimRole.set(data.id, role)
    const guardWait = event.type === "block" || event.type === "worktree_waiting" || /guard|waiting/i.test(event.type)
    if (card && data.id === card && guardWait && !STATUS.has(event.type)) {
      const branch = clip(data.branch)
      const base = clip(data.base)
      const reason = clip(data.cause) || clip(data.reason) || clip(data.text)
        || (event.type === "worktree_waiting" && branch && base ? `merge ${branch} into ${base} first` : undefined)
      if (reason) {
        built.push({ seq: event.seq, t: event.ts, kind: "status", verb: "blocked", reason, ...(role ? { role } : {}) })
      }
      continue
    }
    const onCard = !!card && data.id === card && STATUS.has(event.type)
    const onSession = !card && !!scope.session && session === scope.session && (STATUS.has(event.type) || event.type === "runner_started" || event.type === "runner_stopped" || event.type === "runner_tool")
    if (onCard || (onSession && STATUS.has(event.type))) {
      const prev = id ? phase.get(id) : undefined
      if (event.type === "claimed" && id) phase.set(id, "leased")
      const next = typeof data.phase === "string" ? data.phase : event.type === "released" || event.type === "lease_expired" || event.type === "lease_released" ? "queued" : undefined
      if (next && id) phase.set(id, next)
      const handoff = isObject(data.handoff) && typeof data.handoff.from === "string" ? data.handoff.from : undefined
      const validator = id ? opts.roles?.[claimRole.get(id) ?? ""]?.class === "validator" : false
      let kind: CardEvent["kind"] = "status"
      let verb = "Advanced"
      if (handoff) { kind = "handoff"; verb = "Advanced" }
      else if (event.type === "filed") verb = "filed"
      else if (event.type === "claimed") verb = "Claimed"
      else if (event.type === "submitted" || isObject(data.last)) { kind = "worklog"; verb = "Submitted" }
      else if (event.type === "approved" || (event.type === "advanced" && validator && !isObject(data.last))) verb = "Verified"
      else if (next && prev && prev !== next) verb = `Status: ${prev} -> ${next}`
      const reason = clip(data.reason)
      const target = handoff ?? (event.type === "claimed" && card ? card : undefined)
      const via = event.type === "filed" ? dataVia(data) : undefined
      built.push({
        seq: event.seq, t: event.ts, kind, verb,
        ...(event.type === "filed" ? {} : session ? { session } : {}),
        ...(role ? { role } : {}),
        ...(via ? { via } : {}),
        ...(reason ? { reason } : {}),
        ...(target ? { target } : {}),
      })
      continue
    }
    const aboutCard = !!card && (data.record === card || data.resume_for === card || (isObject(data.diag) && data.diag.card === card) || (session !== undefined && sessions.has(session)))
    const sessionHit = session !== undefined && (scope.session ? session === scope.session : sessions.has(session))
    if ((!aboutCard && !onSession) || !sessionHit) continue
    if (event.type === "runner_started" || event.type === "runner_stopped") {
      const reason = event.type === "runner_stopped" ? clip(data.reason) : undefined
      const outcome = event.type === "runner_stopped" && typeof data.outcome === "string" ? data.outcome : undefined
      built.push({
        seq: event.seq, t: event.ts, kind: "runner", verb: event.type === "runner_started" ? "Started" : "Stopped",
        session, ...(role ? { role } : {}), ...(reason ? { reason } : {}), ...(outcome ? { outcome } : {}),
      })
    } else if (event.type === "runner_tool") {
      const list = pending.get(session) ?? []
      const at = cursor.get(session) ?? 0
      cursor.set(session, at + 1)
      const line = list[at]
      const tool = clip(data.tool, 80) || line?.tool
      if (!tool) continue
      const target = cleanTarget(line?.target, opts.roots ?? [])
      built.push({
        seq: event.seq, t: event.ts, kind: "tool", verb: toolVerb(tool), session, ...(role || line?.role ? { role: role || line?.role } : {}),
        ...(target ? { target } : {}),
        ...(typeof line?.ok === "boolean" ? { ok: line.ok } : {}),
        ...(typeof line?.ms === "number" ? { durationMs: line.ms } : {}),
      })
    }
  }
  return built
}

export function cardEvents(events: readonly JournalEvent[], activity: readonly ActivityLine[], id: string, opts: { after?: number; limit?: number; roots?: readonly string[]; roles?: Record<string, Role | undefined> } = {}): { events: CardEvent[]; truncated: boolean; next?: number } {
  const built = buildStream(events, activity, { card: id }, opts)
  const limit = Math.min(500, Math.max(0, Math.floor(opts.limit ?? 100)))
  const rows = opts.after === undefined ? built : built.filter((event) => event.seq > opts.after!)
  const truncated = rows.length > limit
  const window = opts.after === undefined ? rows.slice(-limit) : rows.slice(0, limit)
  const next = opts.after !== undefined && truncated ? window.at(-1)?.seq : undefined
  return { events: window, truncated, ...(next !== undefined ? { next } : {}) }
}

export function recentSessionEvents(events: readonly JournalEvent[], activity: readonly ActivityLine[], session: string, opts: { roots?: readonly string[]; roles?: Record<string, Role | undefined> } = {}): CardEvent[] {
  return buildStream(events, activity, { session }, opts).slice(-4)
}

function sessionModel(events: readonly JournalEvent[], session: string | undefined, role: string, models?: Record<string, string | undefined>): string | undefined {
  if (session) {
    let model: string | undefined
    for (const event of events) {
      if (event.type === "runner_started" && event.data.session === session && typeof event.data.model === "string" && event.data.model.includes("/")) model = event.data.model
    }
    if (model) return model
  }
  const configured = models?.[role]
  return configured?.includes("/") ? configured : undefined
}

const commas = (n: number) => {
  const sign = n < 0 ? "-" : ""
  return sign + String(Math.trunc(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
}

function decisionCards(records: readonly BoardRecord[], events: readonly JournalEvent[], role: string): string[] {
  const ids: string[] = []
  for (const record of records) {
    if (record.run.phase !== "awaiting_approval") continue
    let who = record.run.last?.role
    if (!who) {
      for (let i = events.length - 1; i >= 0; i--) {
        const data = events[i]!.data
        if (events[i]!.type === "claimed" && data.id === record.id && isObject(data.lease) && typeof data.lease.role === "string") {
          who = data.lease.role
          break
        }
      }
    }
    if (who === role) ids.push(record.id)
  }
  return ids
}

function quotaHold(events: readonly JournalEvent[], role: string, models?: Record<string, string | undefined>): { provider: string; until: string } | undefined {
  let hold: { provider: string; until: string } | undefined
  for (const event of events) {
    if (event.data.role !== role) continue
    if (event.type === "runner_resumed") hold = undefined
    if (event.type !== "runner_suspended") continue
    const cause = event.data.cause
    const kind = cause && typeof cause === "object" ? (cause as { kind?: unknown }).kind : undefined
    const reason = typeof event.data.reason === "string" ? event.data.reason : ""
    if (kind !== "quota" || reason.startsWith("Needs you:") || typeof event.data.until !== "string") { hold = undefined; continue }
    const named = typeof (cause as { provider?: unknown }).provider === "string" ? (cause as { provider: string }).provider : ""
    const model = sessionModel(events, undefined, role, models)
    const prefix = model?.includes("/") ? model.slice(0, model.indexOf("/")) : ""
    hold = { provider: named || prefix || "provider", until: event.data.until }
  }
  return hold
}

function nameList(ids: string[]): string {
  if (ids.length <= 1) return ids[0] ?? ""
  if (ids.length === 2) return `${ids[0]} and ${ids[1]}`
  return `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`
}

export function liveAgents(input: {
  records: readonly BoardRecord[]
  events: readonly JournalEvent[]
  config: Config
  now: Date
  models?: Record<string, string | undefined>
  boardDir?: string
  stopFile?: boolean
  env?: NodeJS.ProcessEnv
  activity?: readonly ActivityLine[]
  roots?: readonly string[]
  /** Queued records a claim guard refuses. Same sentences as status. */
  guardBlocked?: { role: string; id: string; text: string }[]
}): Record<string, unknown>[] {
  const env = input.env ?? process.env
  const gate = runnerGate(input.config, env, input.boardDir, input.stopFile, input.events, input.now)
  const open = openRunnerSessions(input.events)
  let demoted = false
  for (const event of input.events) {
    if (event.type === "server_started") demoted = false
    if (event.type === "server_demoted") demoted = true
  }
  const lastStop = new Map<string, string>()
  for (const event of input.events) {
    if (event.type === "runner_stopped" && typeof event.data.role === "string" && typeof event.data.reason === "string") lastStop.set(event.data.role, event.data.reason)
    if (event.type === "runner_started" && typeof event.data.role === "string") lastStop.delete(event.data.role)
  }
  return Object.keys(input.config.roles).sort().map((role) => {
    const spec = input.config.roles[role]!
    const mine = open.filter((item) => item.role === role)
    const session = mine[0]?.session
    let startedAt: string | undefined
    let steps = 0
    let counting = false
    let lastEventAt: string | undefined
    for (const event of input.events) {
      const data = event.data
      const hit = data.role === role || (session !== undefined && data.session === session)
      if (hit) lastEventAt = event.ts
      if (event.type === "runner_started" && data.session === session) { startedAt = event.ts; steps = 0; counting = true }
      if (event.type === "runner_stopped" && data.session === session) counting = false
      if (counting && event.type === "runner_tool" && data.session === session) steps++
    }
    const held = session ? input.records.find((record) => record.run.phase === "leased" && record.run.lease?.session === session) : undefined
    const lease = held?.run.lease
    const model = sessionModel(input.events, session, role, input.models)
    let state: "idle" | "running" | "stopped" | "disabled"
    let reason: string | undefined
    if (session) state = "running"
    else if (gate.usageStopped) { state = "stopped"; reason = "usage stop" }
    else if (!input.config.runner.enabled || env.OPENBOARD_RUNNER === "0") { state = "disabled"; reason = "runner off" }
    else if (spec.mode === "interactive") { state = "disabled"; reason = "interactive" }
    else if (!gate.on) { state = "stopped"; reason = gate.why }
    else if (demoted) { state = "stopped"; reason = "demoted" }
    else if (lastStop.get(role) === "plugin_reloaded") { state = "stopped"; reason = "plugin_reloaded" }
    else {
      state = "idle"
      const blockedRows = (input.guardBlocked ?? []).filter((row) => row.role === role)
      const refused = new Set(blockedRows.map((row) => row.id))
      const claimable = input.records.some((record) => {
        if (record.run.phase !== "queued" || refused.has(record.id)) return false
        const entry = record.flow[record.run.pos]
        if (!entry || !("step" in entry) || entry.step.split(".")[0] !== role) return false
        return triggerMatches(record, input.config.runner.triggers)
      })
      const capped = open.length >= input.config.runner.max_concurrent || open.filter((item) => item.role === role).length >= roleCap(input.config, role)
      reason = claimable && capped ? "max_concurrent" : claimable ? "waiting" : blockedRows.length ? "guard_blocked" : "no claimable work"
    }
    const provider = model?.includes("/") ? model.slice(0, model.indexOf("/")) : undefined
    let remembered = session
    if (!remembered) {
      for (let i = input.events.length - 1; i >= 0; i--) {
        const event = input.events[i]!
        if ((event.type === "runner_started" || event.type === "runner_stopped") && event.data.role === role && typeof event.data.session === "string") {
          remembered = event.data.session
          break
        }
      }
    }
    let lastToolAt: string | undefined
    if (remembered) {
      for (const event of input.events) {
        if (event.type === "runner_tool" && event.data.session === remembered) lastToolAt = event.ts
      }
    }
    const lastToolAgeSeconds = lastToolAt ? Math.max(0, Math.floor((input.now.getTime() - Date.parse(lastToolAt)) / 1000)) : undefined
    const stepLimit = limitsFor(input.config.runner, spec).max_steps_per_session
    const recentEvents = remembered ? recentSessionEvents(input.events, input.activity ?? [], remembered, { roots: input.roots, roles: input.config.roles }) : []
    const decisions = decisionCards(input.records, input.events, role)
    let why: string
    if (state === "running") {
      why = `Working: step ${steps} of at most ${stepLimit}.`
      if (lastToolAgeSeconds !== undefined) why += ` Last tool call ${lastToolAgeSeconds} s ago.`
    } else if (state === "idle" && decisions.length) {
      why = `Waiting for you: ${nameList(decisions)} ${decisions.length === 1 ? "needs" : "need"} a decision.`
    } else if (state === "idle") {
      const blocked = (input.guardBlocked ?? []).filter((row) => row.role === role)
      why = reason === "guard_blocked" ? blocked.map((row) => row.text).join("; ")
        : reason === "no claimable work" ? "Idle: no claimable work." : reason === "max_concurrent" ? "Idle: the runner is at its session cap." : reason === "waiting" ? "Idle: work is queued." : `Idle: ${reason}.`
    } else if (gate.usageStopped || reason === "usage stop") {
      const report = usageStopReport(input.events, input.config.usage?.stop, input.now)
      if (report.key && typeof report.used === "number" && typeof report.limit === "number") {
        const used = report.key === "tokens" ? commas(report.used) : String(report.used)
        const limit = report.key === "tokens" ? commas(report.limit) : String(report.limit)
        why = `Stopped: usage limit reached (${report.key} ${used} of ${limit}).`
      } else why = "Stopped: usage limit reached."
    } else if (reason === "interactive") why = "Disabled: this role is interactive."
    else if (reason === "runner off") why = state === "disabled" ? "Disabled: the runner is off." : "Stopped: the runner is off."
    else if (reason === "demoted") why = "Stopped: this process is not the writer."
    else if (reason === "plugin_reloaded") why = "Stopped: the plugin reloaded."
    else why = `${state === "disabled" ? "Disabled" : "Stopped"}: ${reason ?? "stopped"}.`
    const paused = !session ? quotaHold(input.events, role, input.models) : undefined
    if (paused) {
      reason = "quota_paused"
      why = quotaPauseWhy(role, paused.provider, paused.until)
    }
    return {
      role,
      class: spec.class,
      state,
      ...(held ? { card: { id: held.id, title: held.title } } : {}),
      ...(session ? { session } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(lease ? { lease: { holder: lease.session, expiresAt: lease.expiresAt, expired: Date.parse(lease.expiresAt) <= input.now.getTime() } } : {}),
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
      ...(session && steps > 0 ? { steps } : {}),
      ...(lastEventAt ? { lastEventAt } : {}),
      ...(reason ? { reason } : {}),
      why,
      recentEvents,
      stepLimit,
      ...(lastToolAt ? { lastToolAt, lastToolAgeSeconds } : {}),
    }
  })
}
