import { breakerLine, loginGroups, loginNeededLine, sanitizeProviderText, suspensionLine } from "../cause.ts"
import { providerGuidance } from "../credentials.ts"
import type { Config } from "../config.ts"
import type { BoardEvent } from "../events.ts"
import type { RunnerState } from "../store.ts"
import { runnerStall } from "./status.ts"

type NeedBoard = {
  events: readonly Pick<BoardEvent, "ts" | "type" | "data">[]
  runner: RunnerState
  config: Pick<Config, "roles" | "runner" | "usage">
  records: Parameters<typeof runnerStall>[0]["records"]
}

export type RunnerNeed = {
  id: string
  title: string
  kind: "runner"
  sinceUtc: string
  ageSeconds: number
  decision: string
  summary: string | null
  evidence: null
  submitter: null
  reply: string
  commands: string[]
  seen: null
  requeueable: false
  gate: false
  domain: null
  untrusted: true
}

const age = (since: string, now: Date) => {
  const ms = Date.parse(since)
  return Number.isFinite(ms) ? Math.max(0, Math.floor((now.getTime() - ms) / 1000)) : 0
}

function roleHoldsReady(board: NeedBoard, role: string): boolean {
  // Same cards readyRows counts: owner and interactive roles never hold Ready work.
  if (role === "owner" || board.config.roles[role]?.mode === "interactive") return false
  const records = typeof board.records === "function" ? board.records() : board.records
  for (const record of records) {
    if (record.run.phase !== "queued") continue
    const entry = record.flow[record.run.pos]
    const owner = entry && "step" in entry ? entry.step.split(".")[0] : undefined
    if (owner === role) return true
  }
  return false
}

function item(id: string, title: string, sinceUtc: string, now: Date, command: string, summary: string | null): RunnerNeed {
  return {
    id, title, kind: "runner", sinceUtc, ageSeconds: age(sinceUtc, now), decision: command || title,
    summary, evidence: null, submitter: null, reply: "", commands: command ? [command] : [],
    seen: null, requeueable: false, gate: false, domain: null, untrusted: true,
  }
}

export function runnerNeedItems(board: NeedBoard, now: Date, models: Record<string, string | undefined> | undefined, names?: Set<string>, stopFile = false, env: NodeJS.ProcessEnv = process.env): RunnerNeed[] {
  const stall = runnerStall(board, { now, stopFile })
  const guidance = providerGuidance(
    Object.entries(models ?? {}).map(([role, model]) => ({ role, model })),
    board.events,
    names,
    env,
  )
  const guidanceFor = (provider: string) => guidance.find((text) => text.toLowerCase().startsWith(`${provider.toLowerCase()}: `)) ?? null
  const suspensions = Object.entries(board.runner.suspended)
  const login = loginGroups(suspensions.filter(([, held]) => !held.reason?.startsWith("Needs you:")).map(([role, held]) => ({ role, cause: held.cause })))
  const items: RunnerNeed[] = []
  for (const { provider, roles } of login) {
    const sinceUtc = board.runner.suspended[roles[0]!]!.ts
    items.push(item(`login:${provider.toLowerCase()}`, loginNeededLine(provider, roles), sinceUtc, now, `openboard login ${provider}`, guidanceFor(provider)))
  }
  for (const [role, held] of suspensions) {
    const needsYou = Boolean(held.reason?.startsWith("Needs you:"))
    const authLogin = held.cause?.kind === "auth" && held.cause.provider && !needsYou
    if (authLogin) continue
    if (!needsYou && !roleHoldsReady(board, role)) continue
    const trigger = stall.suspended.find((row) => row.role === role)?.triggerCard
    const title = held.reason?.startsWith("Needs you:")
      ? sanitizeProviderText(held.reason, 1000)
      : `${suspensionLine(role, held.failures, held.until, held.cause, true)}${trigger ? ` (card ${trigger})` : ""}`
    const command = held.cause?.kind === "auth" && held.cause.provider ? `openboard login ${held.cause.provider}` : `openboard runner resume ${role}`
    items.push(item(`runner:${role}`, title, held.ts, now, command, null))
  }
  if (stall.readyCount > 0 && stall.dailyLimit.limit > 0 && stall.dailyLimit.used >= stall.dailyLimit.limit) {
    const title = `daily_limit: ${stall.dailyLimit.used}/${stall.dailyLimit.limit} sessions, resets ${stall.dailyLimit.resetsAt}. Set runner.max_sessions_per_day or wait for the next UTC day.`
    items.push(item("runner:daily_limit", title, now.toISOString(), now, "", title))
  }
  if (stall.readyCount > 0 && stall.usageStopped) {
    const command = "openboard runner resume usage"
    items.push(item("runner:usage", command, now.toISOString(), now, command, command))
  }
  if (stall.readyCount > 0 && stall.paused) {
    const command = stall.stopFile ? "remove .board/runner.stop" : "set runner.enabled: true in .board/config.yaml"
    items.push(item("runner:paused", command, now.toISOString(), now, command, command))
  }
  const tripped = board.runner.breaker?.tripped
  if (tripped && tripped.day === now.toISOString().slice(0, 10)) {
    const command = `openboard runner resume ${tripped.role}`
    items.push(item(`breaker:${tripped.role}`, breakerLine(tripped.role, tripped.count, tripped.cause), tripped.ts, now, command, null))
  }
  const seen = new Set<string>()
  for (const [role, held] of suspensions) {
    const kind = held.cause?.kind
    if (kind !== "quota" && kind !== "model_unavailable") continue
    const provider = held.cause?.provider || models?.[role]?.split("/")[0]
    if (!provider) continue
    const text = guidanceFor(provider)
    const id = `provider:${provider.toLowerCase()}`
    if (!text || seen.has(id) || items.some((row) => row.id === id || row.summary === text)) continue
    seen.add(id)
    items.push(item(id, text, held.ts, now, "", text))
  }
  return items
}

export function compareNeeds(a: { kind: string; sinceUtc: string; id: string }, b: { kind: string; sinceUtc: string; id: string }): number {
  const rank = (kind: string) => kind === "runner" ? 0 : 1
  const byKind = rank(a.kind) - rank(b.kind)
  if (byKind) return byKind
  if (a.sinceUtc < b.sinceUtc) return -1
  if (a.sinceUtc > b.sinceUtc) return 1
  if (a.id < b.id) return -1
  if (a.id > b.id) return 1
  return 0
}
