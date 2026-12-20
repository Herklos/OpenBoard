import type { AgentRecentEvent, LiveAgent, ModelsPayload, SettingsPayload } from "@openboard/api"

export type AgentsSummaryInput = {
  live?: LiveAgent[]
  runner?: { state?: string; why?: string }
  roles?: { name?: string; role?: string; dailyLimit?: number | null; startsToday?: number | null }[]
  failuresToday?: number
  failureNote?: string
}

export type AgentsSummary = {
  runningCount: number
  waitingCount: number
  failedToday: number | null
  runnerOn: boolean
  capText: string
  failureNote: string
  runningRoles: string[]
  waitingRoles: string[]
}

export type LeaseView = { left: string; ratio: number; warn: boolean }

export type RunnerEventLine = { verb: string; t?: string; text: string }

export function agentIsActive(agent: { state?: string; why?: string }): boolean {
  return agent.state === "running" || (agent.why ?? "").startsWith("Waiting for you")
}

export function partitionAgents(rows: LiveAgent[]): { active: LiveAgent[]; idle: LiveAgent[] } {
  return {
    active: rows.filter((agent) => agentIsActive(agent)),
    idle: rows.filter((agent) => !agentIsActive(agent)),
  }
}

export function isWaiting(agent: { why?: string }): boolean {
  return (agent.why ?? "").startsWith("Waiting for you")
}

export function extractAgentsSummary(input: AgentsSummaryInput): AgentsSummary {
  const live = input.live ?? []
  const running = live.filter((agent) => agent.state === "running")
  const waiting = live.filter((agent) => isWaiting(agent))
  const cap = input.roles?.[0]
  const capText = cap?.dailyLimit != null ? `${cap.dailyLimit}-session cap · ${cap.startsToday ?? 0} used` : "n/a"
  return {
    runningCount: running.length,
    waitingCount: waiting.length,
    failedToday: input.failuresToday == null ? null : input.failuresToday,
    runnerOn: input.runner?.state === "on",
    capText,
    failureNote: input.failureNote ?? "",
    runningRoles: running.map((agent) => agent.role),
    waitingRoles: waiting.map((agent) => agent.role),
  }
}

export function formatAgentElapsed(ms: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "0s"
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return minutes ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export function formatEventOffset(at: string, startedAt: string | undefined): string {
  const start = startedAt ? Date.parse(startedAt) : NaN
  const end = Date.parse(at)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return ""
  return `+${formatAgentElapsed(Math.max(0, end - start))}`
}

export function formatLeaseView(startedAt: string | undefined, expiresAt: string | undefined, now: number): LeaseView {
  if (!expiresAt) return { left: "no lease", ratio: 0, warn: false }
  const end = Date.parse(expiresAt)
  const start = startedAt ? Date.parse(startedAt) : NaN
  if (!Number.isFinite(end)) return { left: "no lease", ratio: 0, warn: false }
  const leftMs = end - now
  const total = Number.isFinite(start) && end > start ? end - start : leftMs > 0 ? leftMs : 1
  const ratio = leftMs <= 0 ? 0 : Math.max(0, Math.min(1, leftMs / total))
  const left = leftMs <= 0 ? "expired" : `${formatAgentElapsed(leftMs)} left`
  return { left, ratio, warn: ratio < 0.25 }
}

export function computeFallbackCounts(
  settings: { values?: Record<string, unknown>; models?: Record<string, unknown> } | null,
  models: { roles?: Record<string, { providers?: string[] | null }> } | null,
): Record<string, number> {
  const values = settings?.values ?? {}
  const global = Array.isArray(values.providers) ? values.providers.filter((item) => typeof item === "string") : []
  const names = new Set<string>([
    ...Object.keys(settings?.models ?? {}),
    ...Object.keys(models?.roles ?? {}),
  ])
  for (const key of Object.keys(values)) {
    const match = /^roles\.([a-z][a-z0-9_-]*)\./.exec(key)
    if (match?.[1]) names.add(match[1])
  }
  const next: Record<string, number> = {}
  for (const name of names) {
    const own = values[`roles.${name}.providers`]
    const list = Array.isArray(own) ? own : models?.roles?.[name]?.providers ?? global
    next[name] = Array.isArray(list) ? list.length : global.length
  }
  return next
}

export function fallbackCountsFor(settings: SettingsPayload | null, models: ModelsPayload | null): Record<string, number> | null {
  if (!settings) return null
  const counts = computeFallbackCounts(settings, models)
  return Object.keys(counts).length ? counts : null
}

export function formatFallbackLink(count: number): string {
  if (count <= 0) return "No fallbacks ›"
  return `+${count} fallback${count === 1 ? "" : "s"} ›`
}

export function resolveOverrideUntil(overrides: { role: string; until?: string }[], role: string): string | null {
  const until = overrides.find((row) => row.role === role)?.until
  return until ? until : null
}

export function untilClock(until: string | null | undefined): string {
  if (!until) return ""
  const parsed = Date.parse(until)
  if (!Number.isFinite(parsed)) return until
  const date = new Date(parsed)
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

const RUNNER_ID = /^runner_[a-z0-9_]+$/

function runnerSentence(verb: string, spoken: string): string {
  const id = !spoken || spoken === verb || RUNNER_ID.test(spoken) ? (spoken && spoken !== verb ? spoken : verb) : ""
  if (!id) return spoken
  if (id === "runner_tool") return "Agent used a tool"
  const words = id.replace(/_/g, " ").trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : spoken
}

export function formatRunnerEvents(events: { verb?: string; t?: string; sentence?: string; detail?: string }[]): RunnerEventLine[] {
  return events.filter((row) => (row.verb ?? "").startsWith("runner_")).map((row) => {
    const verb = row.verb ?? ""
    return {
      verb,
      ...(row.t ? { t: row.t } : {}),
      text: runnerSentence(verb, (row.sentence || row.detail || "").trim()),
    }
  })
}

export function recentEvents(events: AgentRecentEvent[] | undefined): AgentRecentEvent[] {
  return (events ?? []).slice(-4)
}

export function agentStateLabel(agent: LiveAgent): string {
  if (agent.state === "running") return "Running"
  if (isWaiting(agent)) return "Waiting"
  if (agent.state === "stopped") return "Failed"
  if (!agent.state) return "Queued"
  return agent.state
}
