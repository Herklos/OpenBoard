import { quotaPauseWhy } from "../cause.ts"
import { limitsFor, triggerMatches, type Config } from "../config.ts"
import type { ActivityLine } from "../activity.ts"
import { openRunnerSessions } from "../status.ts"
import { usageStopReport } from "../stats.ts"
import type { BoardRecord } from "../store.ts"
import { formatTokenCount } from "../text.ts"
import { recentSessionEvents } from "./events.ts"
import { roleCap, runnerGate } from "./gate.ts"
import { isObject, type JournalEvent } from "./shared.ts"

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
        const amount = report.key === "cost" ? (n: number) => String(n) : formatTokenCount
        const used = amount(report.used)
        const limit = amount(report.limit)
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
