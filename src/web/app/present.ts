import { formatCost, formatTokenCount } from "../../text.ts"
import type { TodayFacts } from "../live.ts"

export type LiveEvent = { seq?: number; t: string; verb: string; target?: string; session?: string; reason?: string }
export type LiveAgent = {
  role: string
  state?: string
  why?: string
  card?: { id?: string; title?: string }
  model?: string
  provider?: string
  startedAt?: string
  lastEventAt?: string
  lease?: { expiresAt?: string }
  recentEvents?: LiveEvent[]
  session?: string
}

export function metricText(value: number | "n/a" | "partial"): string {
  return value === "n/a" || value === "partial" ? value : String(value)
}

export function spendText(facts: TodayFacts): { value: string; sub: string } {
  const tokens = facts.tokens === "n/a" || facts.tokens === "partial" ? facts.tokens : `${formatTokenCount(facts.tokens)} tokens`
  const tokenSub = facts.tokens === "n/a" || facts.tokens === "partial" ? (facts.tokensReason || facts.tokens) : tokens
  if (typeof facts.spend === "number") return { value: formatCost(facts.spend), sub: tokenSub }
  return { value: facts.spend, sub: facts.spendReason || tokenSub }
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    const rest = minutes % 60
    return rest ? `${hours}h ${rest}m` : `${hours}h`
  }
  if (minutes) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`
  return `${seconds}s`
}

export function pageDate(now: Date): string {
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
  return `${days[now.getDay()]} ${now.getDate()} ${months[now.getMonth()]}`
}

export function leaseView(startedAt: string | undefined, expiresAt: string | undefined, now: number): { left: string; ratio: number; warn: boolean } {
  if (!expiresAt) return { left: "no lease", ratio: 0, warn: false }
  const end = Date.parse(expiresAt)
  const start = startedAt ? Date.parse(startedAt) : NaN
  if (!Number.isFinite(end)) return { left: "no lease", ratio: 0, warn: false }
  const leftMs = end - now
  const total = Number.isFinite(start) && end > start ? end - start : leftMs > 0 ? leftMs : 1
  const ratio = leftMs <= 0 ? 0 : Math.max(0, Math.min(1, leftMs / total))
  const left = leftMs <= 0 ? "expired" : `${formatElapsed(leftMs)} left`
  return { left, ratio, warn: ratio < 0.25 }
}

export function isActive(agent: { state?: string; why?: string }): boolean {
  return agent.state === "running" || (agent.why ?? "").startsWith("Waiting for you")
}

export function pushLiveEvent<T extends { session?: string; recentEvents?: LiveEvent[] }>(agents: T[], event: LiveEvent): T[] {
  if (!event.session) return agents
  let hit = false
  const next = agents.map((agent) => {
    if (agent.session !== event.session) return agent
    hit = true
    const prev = agent.recentEvents ?? []
    if (event.seq !== undefined && prev.some((row) => row.seq === event.seq)) return agent
    return { ...agent, recentEvents: [...prev, event].slice(-4) }
  })
  return hit ? next : agents
}

export function eventOffset(event: LiveEvent, startedAt: string | undefined): string {
  const start = startedAt ? Date.parse(startedAt) : NaN
  const at = Date.parse(event.t)
  if (!Number.isFinite(start) || !Number.isFinite(at)) return event.t.slice(11, 16)
  const seconds = Math.max(0, Math.floor((at - start) / 1000))
  const minutes = Math.floor(seconds / 60)
  return `+${minutes}:${String(seconds % 60).padStart(2, "0")}`
}

const HANDOFF_KEY = "openboard-handoff-seen"

export function handoffFresh(id: string, at: string): boolean {
  try { return localStorage.getItem(HANDOFF_KEY) !== `${id}@${at}` } catch { return true }
}

export function rememberHandoff(id: string, at: string): void {
  try { localStorage.setItem(HANDOFF_KEY, `${id}@${at}`) } catch { /* private mode */ }
}
