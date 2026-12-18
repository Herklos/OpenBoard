import { rankBlockers } from "./copy.ts"
import type { StallBlocker } from "./types.ts"

export type ReadyStall = { text: string; aria: string; partial: boolean; tone: "info" | "warn" }

type ReadyBlocker = { reason?: string; roles?: string[] | "all"; readyBlockedCount?: number }

function partialWhy(blockers: ReadyBlocker[] | undefined): string {
  const rows: StallBlocker[] = []
  for (const row of blockers ?? []) {
    if (row.reason !== "suspended" && row.reason !== "daily_limit" && row.reason !== "paused" && row.reason !== "usage_stopped") continue
    rows.push({ reason: row.reason, roles: row.roles ?? "all", readyBlockedCount: row.readyBlockedCount ?? 0, actions: [] })
  }
  const lead = rankBlockers(rows)[0]
  if (!lead) return "suspended"
  if (lead.reason === "daily_limit") return "daily limit reached"
  if (lead.reason === "usage_stopped") return "usage limit reached"
  if (lead.reason === "paused") return "runner paused"
  const role = lead.roles === "all" ? "" : lead.roles[0] ?? ""
  return role ? `${role} suspended` : "suspended"
}

export function readyMark(stall: { stalled?: boolean; paused?: boolean; runningCount?: number; readyBlockedCount?: number; blockers?: ReadyBlocker[] } | undefined): ReadyStall | null {
  if (!stall) return null
  const count = stall.readyBlockedCount ?? 0
  if (count < 1) return null
  const running = stall.runningCount ?? 0
  const cards = count === 1 ? "1 Ready card" : `${count} Ready cards`
  if (running > 0) {
    return { text: `${count} can't start`, aria: `${count} Ready cards can't start: ${partialWhy(stall.blockers)}. Show why`, partial: true, tone: "warn" }
  }
  if (stall.paused && !stall.blockers?.some((row) => row.reason === "suspended" || row.reason === "daily_limit" || row.reason === "usage_stopped")) {
    return { text: "Waiting", aria: `Waiting: ${cards} are waiting, runner paused. Show why`, partial: false, tone: "info" }
  }
  if (stall.paused && stall.blockers?.every((row) => row.reason === "paused")) {
    return { text: "Waiting", aria: `Waiting: ${cards} are waiting, runner paused. Show why`, partial: false, tone: "info" }
  }
  const pausedOnly = stall.blockers?.length === 1 && stall.blockers[0]?.reason === "paused"
  if (pausedOnly || (stall.paused && stall.stalled && !stall.blockers?.some((row) => row.reason !== "paused"))) {
    return { text: "Waiting", aria: `Waiting: ${cards} are waiting, runner paused. Show why`, partial: false, tone: "info" }
  }
  return { text: "Can't start", aria: `Can't start: ${cards} can't start. Show why`, partial: false, tone: "warn" }
}
