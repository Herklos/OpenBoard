import { formatTokenCount } from "../../text.ts"
import { formatReset } from "./stall/time.ts"
import type { StallBlocker } from "./stall/types.ts"

export const SKELETON_AFTER_MS = 300

export function showSkeleton(elapsedMs: number, ready: boolean): boolean {
  return !ready && elapsedMs >= SKELETON_AFTER_MS
}

export type EmptyKind = "needs" | "board" | "activity"

export function emptyState(kind: EmptyKind): { title: string; body: string; action?: string } {
  if (kind === "needs") return { title: "Nothing needs you", body: "Agents will ask here when they need a decision." }
  if (kind === "board") return { title: "No cards yet", body: "File a spec to give the planner something to plan.", action: "New spec" }
  return { title: "No sessions yet", body: "Start the runner with openboard up." }
}

export function viewError(status: number, path: string): { title: string; body: string; action: string } {
  return { title: "Could not load the board", body: `The server answered ${status} for ${path}.`, action: "Retry" }
}

export function offlineBanner(seconds: number): { title: string; body: string; action: string } {
  return { title: "Offline", body: `Reconnecting in ${seconds} s. What you see may be out of date.`, action: "Retry now" }
}

export const restartStrip = { title: "Server restarted", body: "openboard was restarted. Reloading data…" }

export const expiredLink = {
  title: "This link has expired",
  body: "A new link is created each time openboard web starts.",
  command: "openboard web --open",
}

export function usageBanner(stop: { key?: string; used?: number; limit?: number; resetsAt?: string }, now = new Date()): { title: string; body: string; action: string } {
  const used = typeof stop.used !== "number" ? "n/a" : stop.key === "cost" ? String(stop.used) : formatTokenCount(stop.used)
  const limit = typeof stop.limit !== "number" ? "n/a" : stop.key === "cost" ? `$${stop.limit}` : formatTokenCount(stop.limit)
  const when = formatReset(stop.resetsAt, now)
  return {
    title: "Stopped: usage limit",
    body: `${used} of ${limit} today. Running sessions finish. Resumes at ${when}.`,
    action: `Resume until ${when}`,
  }
}

export function actionState(item: { writerAlive: boolean }, now: number, depositAt: number): "queued" | "stalled" {
  if (!item.writerAlive || now - depositAt > 30_000) return "stalled"
  return "queued"
}

export function actionCopy(action: string, state: "queued" | "stalled"): { label: string; detail: string } {
  if (state === "stalled") return { label: "Stalled", detail: "No board server is running." }
  const verb = action === "approve" ? "Approve" : action === "reject" ? "Reject" : action === "requeue" ? "Requeue" : action
  return { label: `${verb} queued`, detail: "Waiting for the board server." }
}

export type StatusInput = {
  connected: boolean
  journalLive: boolean
  runnerOn: boolean
  usage: boolean
  rejected: number
  running: number
  blocked?: number
  quota?: string
  blockers?: unknown[]
  pausedProviders?: { provider: string; until: string; cause: string }[]
  overrides?: { role: string; model: string; until: string }[]
}

export type AgentPill = {
  kind: string
  label: string
  aria: string
  count: string
  tone: "ok" | "warn" | "danger" | "muted"
  mark: "dot" | "ring" | "pause" | "limit" | "fail" | "octagon" | "clock" | "hold"
  degraded?: boolean
}

export function limitBack(why: string | undefined, usage: boolean, now = new Date()): string | undefined {
  const clock = why ? /Wait until (\d{1,2}:\d{2})/.exec(why)?.[1] : undefined
  if (clock) return clock
  if (usage) return formatReset(undefined, now)
  return undefined
}

function pill(kind: string, label: string, count: string, tone: AgentPill["tone"], mark: AgentPill["mark"], aria = `${label}. Open agents`, degraded?: boolean): AgentPill {
  return { kind, label, aria, count, tone, mark, ...(degraded ? { degraded } : {}) }
}

export function agentPill(input: Omit<StatusInput, "blockers"> & { failures?: number; back?: string; blockers?: StallBlocker[]; readyBlocked?: number }): AgentPill {
  const base = statusPill(input)
  const blockers = input.blockers ?? []
  const suspended = blockers.filter((row) => row.reason === "suspended")
  const daily = blockers.find((row) => row.reason === "daily_limit")
  const roles = [...new Set(suspended.flatMap((row) => row.roles === "all" ? [] : row.roles))]
  if (!input.connected) return pill("offline", base.text, "", "muted", "ring", base.text)
  if (!input.journalLive) return pill("no-server", base.text, "", "muted", "ring", base.text)
  if ((input.usage || blockers.some((row) => row.reason === "usage_stopped")) && input.running === 0) {
    const when = input.back || formatReset(blockers.find((row) => row.reason === "usage_stopped")?.resetsAt)
    const label = `Usage limit · ${when}`
    return pill("stopped", label, "", "warn", "octagon", `${label}. Stopped at today's usage limit. Open agents`)
  }
  if (daily && input.running === 0) {
    const when = input.back || (daily.resetsAt ? formatReset(daily.resetsAt) : "")
    const label = when ? `Daily limit · ${when}` : "Daily limit"
    const sessions = daily.dailySessions
    const extra = sessions ? `${sessions.used} of ${sessions.limit} sessions used. ` : ""
    return pill("limit", label, "", "warn", "clock", `${label}. ${extra}Open agents`)
  }
  if (suspended.length && input.running === 0) {
    const when = input.back || (suspended[0]?.resetsAt ? formatReset(suspended[0].resetsAt) : "")
    const who = roles.length === 1 ? `${roles[0]} suspended` : `${roles.length || suspended.length} roles suspended`
    const label = when ? `${who} · ${when}` : who
    const ready = input.readyBlocked ?? suspended[0]?.readyBlockedCount ?? 0
    const cards = ready === 1 ? "1 Ready card can't start" : `${ready} Ready cards can't start`
    return pill("suspended", label, "", "warn", "hold", `${label}. ${cards}. Open agents`)
  }
  if (input.quota && input.running === 0) {
    const label = input.back ? `${input.quota} quota · ${input.back}` : `${input.quota} quota`
    return pill("suspended", label, "", "warn", "hold", `${label}. Open agents`)
  }
  if (!input.runnerOn) {
    const ready = input.readyBlocked ?? 0
    const aria = ready > 0 ? `Paused. ${ready === 1 ? "1 Ready card is" : `${ready} Ready cards are`} waiting. Open agents` : "Paused. Open agents"
    return pill("paused", "Paused", "", ready > 0 ? "warn" : "muted", "pause", aria)
  }
  if (input.running > 0 && (suspended.length || daily || input.usage || blockers.some((row) => row.reason === "usage_stopped"))) {
    const extra = roles[0] ? `${roles[0]} suspended` : daily ? "daily limit" : "usage limit"
    const label = `${input.running} running · ${extra}`
    return pill("running", label, String(input.running), "warn", "dot", `${label}. Open agents`, true)
  }
  if (input.running > 0) return pill("running", `${input.running} running`, String(input.running), "ok", "dot")
  if ((input.failures ?? 0) > 0) {
    const label = `${input.failures} failed today`
    return pill("failed", label, String(input.failures), "danger", "fail", `${label}. Open agents`)
  }
  if ((input.blocked ?? 0) > 0) return pill("waiting", base.text, String(input.blocked), "warn", "limit", `${base.text}. Open agents`)
  const override = input.overrides?.find((row) => row.model)
  if (override && input.running === 0) {
    const short = override.model.slice(override.model.indexOf("/") + 1)
    const when = override.until ? formatReset(override.until) : ""
    const label = when ? `${override.role} on ${short} · until ${when}` : `${override.role} on ${short}`
    return pill("override", label, "", "muted", "clock", `${label}. Open agents`)
  }
  return pill("idle", "Idle", "", "muted", "ring")
}

export type SessionRow = { role: string; card: string; title: string; elapsed: string; startedAt?: string; session?: string }

function popTitle(count: number, pill?: { kind: string; label: string }): string {
  if (pill?.kind === "paused") return "Paused"
  if (count > 0) return `${count} running`
  if (!pill) return "0 running"
  if (pill.kind === "limit") return "Daily limit reached"
  if (pill.kind === "idle") return "Idle"
  return pill.label.split(" · ")[0] || pill.label
}

export function agentsPopover(input: { running: SessionRow[]; sessions?: number; limit?: number; pill?: { kind: string; label: string } }): { title: string; detail: string; rows: SessionRow[]; all: string; pause: string; used: number; limit: number; paused: boolean } {
  const known = typeof input.sessions === "number" && typeof input.limit === "number" && input.limit > 0
  const paused = input.pill?.kind === "paused"
  return {
    title: popTitle(input.running.length, input.pill),
    detail: known ? `${input.sessions} of ${input.limit} sessions today` : "",
    rows: input.running,
    all: "All agents",
    pause: paused ? "Resume all" : "Pause all",
    used: known ? input.sessions ?? 0 : 0,
    limit: known ? input.limit ?? 0 : 0,
    paused,
  }
}

function rejectedFiles(n: number): string {
  return `${n} rejected inbox ${n === 1 ? "file" : "files"}`
}

export function statusPill(input: StatusInput): { kind: string; text: string; short: string } {
  if (!input.connected) return { kind: "offline", text: "Offline · reconnecting", short: "Offline" }
  if (!input.journalLive) return { kind: "stopped", text: "No board server", short: "No board server" }
  if (input.usage) return { kind: "usage", text: "Stopped: usage limit", short: "Usage stop" }
  if (input.rejected > 0) return { kind: "rejected", text: rejectedFiles(input.rejected), short: `${input.rejected} rejected` }
  if (input.runnerOn && input.running > 0) return { kind: "running", text: `Running · ${input.running} agents`, short: `Running · ${input.running}` }
  if (input.runnerOn && input.quota) return { kind: "waiting", text: `Paused · ${input.quota} quota`, short: `${input.quota} quota` }
  if (input.runnerOn && (input.blocked ?? 0) > 0) return { kind: "waiting", text: `Waiting · ${input.blocked} blocked`, short: `${input.blocked} blocked` }
  if (input.runnerOn) return { kind: "idle", text: "Idle · nothing to do", short: "Idle" }
  return { kind: "paused", text: "Runner paused · resume", short: "Paused" }
}
