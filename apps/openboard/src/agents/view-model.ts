import type { LiveAgent } from "@openboard/api"
import { formatEventOffset, type LeaseView, type RunnerEventLine } from "./model.ts"

export type EventRow = { key: string; time: string; verb: string; target: string }
export type AgentsViewState = "loading" | "error" | "ready"

const clock = (t?: string) => {
  const ms = t ? Date.parse(t) : NaN
  return Number.isNaN(ms) ? "" : new Date(ms).toTimeString().slice(0, 5)
}

export function agentTitle(agent: Pick<LiveAgent, "role" | "card">): string {
  const card = [agent.card?.id, agent.card?.title].filter(Boolean).join(" ")
  return [agent.role, card].filter(Boolean).join(" · ")
}

export function agentMetaParts(agent: Pick<LiveAgent, "model" | "provider">, until: string, elapsed: string): string[] {
  return [agent.model, agent.provider, until, elapsed].filter((part): part is string => !!part)
}

export function showLease(lease: LeaseView): boolean {
  return lease.left !== "no lease"
}

export function agentEventRows(agent: Pick<LiveAgent, "recentEvents" | "startedAt">): EventRow[] {
  return (agent.recentEvents ?? []).slice(-4).map((event, i) => ({
    key: `${i}:${event.t ?? ""}`,
    time: event.t ? formatEventOffset(event.t, agent.startedAt) : "",
    verb: event.verb ?? "",
    target: event.target ?? "",
  }))
}

export function runnerEventRows(lines: RunnerEventLine[]): EventRow[] {
  return lines.map((line, i) => ({ key: `${i}:${line.t ?? ""}`, time: clock(line.t), verb: "", target: line.text }))
}

export function showIdleCard(focused: boolean, filteredCount: number): boolean {
  return !focused && filteredCount > 0
}

export function agentsViewState(data: { loading: boolean; error: string | null; agents: unknown[] }): AgentsViewState {
  if (data.agents.length) return "ready"
  if (data.error) return "error"
  return data.loading ? "loading" : "ready"
}
