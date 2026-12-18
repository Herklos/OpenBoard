export type ReadyStall = { text: string; aria: string; partial: boolean }

type ReadyBlocker = { reason?: string; roles?: string[] | "all"; readyBlockedCount?: number }

export function readyMark(stall: { stalled?: boolean; paused?: boolean; runningCount?: number; readyBlockedCount?: number; blockers?: ReadyBlocker[] } | undefined): ReadyStall | null {
  if (!stall) return null
  const count = stall.readyBlockedCount ?? 0
  if (count < 1) return null
  const running = stall.runningCount ?? 0
  const cards = count === 1 ? "1 Ready card" : `${count} Ready cards`
  if (running > 0) {
    const suspended = stall.blockers?.find((row) => row.reason === "suspended")
    const role = suspended && suspended.roles !== "all" ? suspended.roles?.[0] : "runner"
    return { text: `${count} can't start`, aria: `${count} Ready cards can't start: ${role} suspended. Show why`, partial: true }
  }
  if (stall.paused && !stall.blockers?.some((row) => row.reason === "suspended" || row.reason === "daily_limit" || row.reason === "usage_stopped")) {
    return { text: "Waiting", aria: `Waiting: ${cards} are waiting, runner paused. Show why`, partial: false }
  }
  if (stall.paused && stall.blockers?.every((row) => row.reason === "paused")) {
    return { text: "Waiting", aria: `Waiting: ${cards} are waiting, runner paused. Show why`, partial: false }
  }
  const pausedOnly = stall.blockers?.length === 1 && stall.blockers[0]?.reason === "paused"
  if (pausedOnly || (stall.paused && stall.stalled && !stall.blockers?.some((row) => row.reason !== "paused"))) {
    return { text: "Waiting", aria: `Waiting: ${cards} are waiting, runner paused. Show why`, partial: false }
  }
  return { text: "Can't start", aria: `Can't start: ${cards} can't start. Show why`, partial: false }
}
