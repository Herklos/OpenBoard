import { formatTokenCount } from "../../text.ts"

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

export function usageBanner(stop: { key?: string; used?: number; limit?: number }): { title: string; body: string; action: string } {
  const used = typeof stop.used !== "number" ? "n/a" : stop.key === "cost" ? String(stop.used) : formatTokenCount(stop.used)
  const limit = typeof stop.limit !== "number" ? "n/a" : stop.key === "cost" ? `$${stop.limit}` : formatTokenCount(stop.limit)
  return {
    title: "Stopped: usage limit",
    body: `${used} of ${limit} today. Running sessions finish. Resumes at 00:00.`,
    action: "Resume until 00:00",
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

export type StatusInput = { connected: boolean; journalLive: boolean; runnerOn: boolean; usage: boolean; rejected: number; running: number; blocked?: number; quota?: string }

export type AgentPill = {
  kind: string
  label: string
  count: string
  tone: "ok" | "warn" | "danger" | "muted"
  mark: "dot" | "ring" | "pause" | "limit" | "fail"
}

export function limitBack(why: string | undefined, usage: boolean): string | undefined {
  const clock = why ? /Wait until (\d{1,2}:\d{2})/.exec(why)?.[1] : undefined
  if (clock) return clock
  if (usage) return "00:00"
  return undefined
}

export function agentPill(input: StatusInput & { failures?: number; back?: string }): AgentPill {
  const base = statusPill(input)
  if (!input.connected) return { kind: "offline", label: base.text, count: "", tone: "muted", mark: "ring" }
  if (!input.journalLive) return { kind: "stopped", label: base.text, count: "", tone: "muted", mark: "ring" }
  if (input.usage || (input.quota && !(input.runnerOn && input.running > 0))) {
    const back = input.back ?? "00:00"
    return { kind: "limit", label: `Limit · back ${back}`, count: "", tone: "warn", mark: "limit" }
  }
  if (input.rejected > 0) return { kind: "rejected", label: `${rejectedFiles(input.rejected)}, show in Needs me`, count: "", tone: "danger", mark: "fail" }
  if (input.runnerOn && input.running > 0) return { kind: "running", label: `${input.running} running`, count: String(input.running), tone: "ok", mark: "dot" }
  if ((input.failures ?? 0) > 0) return { kind: "failed", label: `${input.failures} failed`, count: String(input.failures), tone: "danger", mark: "fail" }
  if (input.runnerOn && (input.blocked ?? 0) > 0) return { kind: "waiting", label: base.text, count: String(input.blocked), tone: "warn", mark: "limit" }
  if (input.runnerOn) return { kind: "idle", label: "Idle", count: "", tone: "muted", mark: "ring" }
  return { kind: "paused", label: "Paused", count: "", tone: "warn", mark: "pause" }
}

export type SessionRow = { role: string; card: string; title: string; elapsed: string }

export function agentsPopover(input: { running: SessionRow[]; sessions?: number; limit?: number }): { title: string; detail: string; rows: SessionRow[]; all: string; pause: string } {
  const known = typeof input.sessions === "number" && typeof input.limit === "number" && input.limit > 0
  return {
    title: `${input.running.length} running`,
    detail: known ? `${input.sessions} of ${input.limit} sessions today` : "",
    rows: input.running,
    all: "All agents",
    pause: "Pause all",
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
