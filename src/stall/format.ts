import { localTime, utcTime } from "../clock.ts"
import { formatTokenCount } from "../text.ts"
import type { UsageStopReport } from "../stats.ts"
import type { RunnerStall } from "./status.ts"

export function usageStopLine(stop: Omit<UsageStopReport, "journal">): string {
  const na = stop.unknown ? Object.entries(stop.unknown).map(([key, value]) => `${key} ${value}`).join(", ") : ""
  if (!stop.stopped) return na ? `Usage stop: ${na}` : ""
  const amount = (n: number | undefined) => typeof n !== "number" ? n : stop.key === "cost" ? String(n) : formatTokenCount(n)
  return `Usage stop: ${stop.key} reached ${amount(stop.limit)} (used ${amount(stop.used)})${stop.since ? ` since ${stop.since}` : ""}. Resume: openboard runner resume usage${na ? ` (${na})` : ""}`
}

export function stallStatusLines(stall: RunnerStall | undefined, pinnedClock = false): string[] {
  if (!stall || stall.readyBlockedCount === 0 || stall.runningCount !== 0) return []
  const clock = pinnedClock ? (iso: string) => utcTime(iso, true) : (iso: string) => localTime(iso, true)
  const lines = [`Runner stalled: ${stall.summary}`]
  const trigger = stall.suspended.find((row) => row.triggerCard)?.triggerCard
  if (trigger) lines.push(`Trigger card: ${trigger}`)
  const when = stall.suspended[0]?.until ?? (stall.dailyLimit.used >= stall.dailyLimit.limit ? stall.dailyLimit.resetsAt : undefined)
  if (when) lines.push(`Resumes ${clock(when)}`)
  const command = stall.stopFile ? "remove .board/runner.stop"
    : stall.usageStopped ? "openboard runner resume usage"
    : stall.suspended[0] ? `openboard runner resume ${stall.suspended[0].role}`
    : stall.dailyLimit.used >= stall.dailyLimit.limit ? `wait until ${stall.dailyLimit.resetsAt} or raise runner.max_sessions_per_day`
    : stall.paused ? "set runner.enabled: true in .board/config.yaml"
    : "openboard status"
  lines.push(`Fix: ${command}`)
  return lines
}
