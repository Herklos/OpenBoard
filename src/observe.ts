import { readFileSync } from "node:fs"
import { join } from "node:path"
import { shortenTarget, type ActivityLine } from "./activity.ts"
import { sanitizeProviderText } from "./cause.ts"
import { triggerMatches, type Config } from "./config.ts"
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

export function waitingReason(input: {
  column: string
  depends: string[]
  gate: { on: boolean; why: string; usageStopped: boolean }
  busy: boolean
  leaseActive: boolean
  triggered: boolean
  heldText?: string
  approvalText?: string
}): { code: string; text: string; ids?: string[] } | undefined {
  if (input.column !== "queued" && input.column !== "held" && input.column !== "needs_you") return
  if (input.depends.length) return { code: "blocked_by", text: `waiting on ${input.depends.join(", ")}`, ids: input.depends }
  if (input.column === "needs_you") return { code: "needs_approval", text: input.approvalText || "Needs approval" }
  if (input.column === "held") return { code: "held", text: input.heldText || "Held" }
  if (input.gate.usageStopped) return { code: "usage_stopped", text: "usage stop" }
  if (!input.gate.on) return { code: "no_runner", text: input.gate.why }
  if (input.leaseActive) return { code: "lease_active", text: "lease active" }
  if (input.busy) return { code: "role_busy", text: "max_concurrent" }
  if (!input.triggered) return { code: "not_triggered", text: "no trigger matches" }
  return { code: "queued", text: "Queued" }
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)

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
  ts: string
  kind: "status" | "runner" | "tool"
  phase?: string
  action?: "start" | "stop"
  reason?: string
  session?: string
  role?: string
  tool?: string
  target?: string
  ok?: boolean
  ms?: number
}

export function cardEvents(events: readonly JournalEvent[], activity: readonly ActivityLine[], id: string, opts: { after?: number; limit?: number; roots?: readonly string[] } = {}): { events: CardEvent[]; truncated?: true } {
  const sessions = sessionsFor(events, id)
  const pending = new Map<string, ActivityLine[]>()
  for (const line of activity) {
    if (line.type !== "tool" || !sessions.has(line.session)) continue
    const list = pending.get(line.session)
    if (list) list.push(line)
    else pending.set(line.session, [line])
  }
  const cursor = new Map<string, number>()
  const built: CardEvent[] = []
  for (const event of events) {
    if (typeof event.seq !== "number") continue
    const data = event.data
    const session = typeof data.session === "string" ? data.session : undefined
    const role = typeof data.role === "string" ? data.role : undefined
    if (data.id === id && STATUS.has(event.type)) {
      const phase = typeof data.phase === "string" ? data.phase : event.type
      const reason = clip(data.reason)
      built.push({ seq: event.seq, ts: event.ts, kind: "status", phase, ...(reason ? { reason } : {}), ...(session ? { session } : {}), ...(role ? { role } : {}) })
      continue
    }
    const aboutCard = data.record === id || data.resume_for === id || (isObject(data.diag) && data.diag.card === id) || (session !== undefined && sessions.has(session))
    if (!aboutCard || session === undefined || !sessions.has(session)) continue
    if (event.type === "runner_started" || event.type === "runner_stopped") {
      const reason = event.type === "runner_stopped" ? clip(data.reason) : undefined
      built.push({
        seq: event.seq, ts: event.ts, kind: "runner", action: event.type === "runner_started" ? "start" : "stop",
        ...(reason ? { reason } : {}), session, ...(role ? { role } : {}),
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
        seq: event.seq, ts: event.ts, kind: "tool", tool, session, ...(role ? { role } : {}),
        ...(target ? { target } : {}),
        ...(typeof line?.ok === "boolean" ? { ok: line.ok } : {}),
        ...(typeof line?.ms === "number" ? { ms: line.ms } : {}),
      })
    }
  }
  const limit = Math.min(500, Math.max(0, Math.floor(opts.limit ?? 100)))
  const rows = opts.after === undefined ? built : built.filter((event) => event.seq > opts.after!)
  const truncated = rows.length > limit
  const window = opts.after === undefined ? rows.slice(-limit) : rows.slice(0, limit)
  return truncated ? { events: window, truncated: true } : { events: window }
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

export function liveAgents(input: {
  records: readonly BoardRecord[]
  events: readonly JournalEvent[]
  config: Config
  now: Date
  models?: Record<string, string | undefined>
  boardDir?: string
  stopFile?: boolean
  env?: NodeJS.ProcessEnv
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
      const claimable = input.records.some((record) => {
        if (record.run.phase !== "queued") return false
        const entry = record.flow[record.run.pos]
        if (!entry || !("step" in entry) || entry.step.split(".")[0] !== role) return false
        return triggerMatches(record, input.config.runner.triggers)
      })
      const capped = open.length >= input.config.runner.max_concurrent || open.filter((item) => item.role === role).length >= roleCap(input.config, role)
      reason = claimable && capped ? "max_concurrent" : claimable ? "waiting" : "no claimable work"
    }
    const provider = model?.includes("/") ? model.slice(0, model.indexOf("/")) : undefined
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
    }
  })
}
