export type ParkedInfo = {
  reason?: string
  attempts?: number
  first?: string
  last?: string
  error?: string
  errorCode?: string
  sessions?: string[]
  attemptTimes?: string[]
}

export type StallTrigger = {
  id: string
  title: string
  error: string
  errorCode?: string
  starts?: number
  parked: boolean
}

export type StallBlocker = {
  reason: "suspended" | "daily_limit" | "paused" | "usage_stopped" | "offline"
  roles: string[] | "all"
  readyBlockedCount: number
  resetsAt?: string
  suspendedUntil?: string
  dailySessions?: { used: number; limit: number }
  usage?: { key: string; used: number; limit: number }
  triggerCard?: StallTrigger
  actions: string[]
  role?: string
  causeKind?: string
  lastModel?: string
  triedFallbacks?: { model: string; at: string; kind: string }[]
  fallbackCount?: number
  provider?: string
}

function trigger(value: unknown): StallTrigger | undefined {
  if (!value || typeof value !== "object") return undefined
  const row = value as { id?: unknown; title?: unknown; error?: unknown; errorCode?: unknown; starts?: unknown; parked?: unknown }
  if (typeof row.id !== "string" || !row.id) return undefined
  return {
    id: row.id,
    title: typeof row.title === "string" ? row.title : row.id,
    error: typeof row.error === "string" ? row.error : "",
    ...(typeof row.errorCode === "string" ? { errorCode: row.errorCode } : {}),
    ...(typeof row.starts === "number" ? { starts: row.starts } : {}),
    parked: row.parked === true,
  }
}

export function asBlockers(value: unknown): StallBlocker[] {
  if (!Array.isArray(value)) return []
  const out: StallBlocker[] = []
  for (const item of value) {
    if (!item || typeof item !== "object") continue
    const row = item as Partial<StallBlocker> & { roles?: unknown; actions?: unknown }
    const reason = row.reason
    if (reason !== "suspended" && reason !== "daily_limit" && reason !== "paused" && reason !== "usage_stopped" && reason !== "offline") continue
    const roles = row.roles === "all" || (Array.isArray(row.roles) && row.roles.every((role) => typeof role === "string")) ? row.roles : "all"
    out.push({
      reason,
      roles: roles as StallBlocker["roles"],
      readyBlockedCount: typeof row.readyBlockedCount === "number" ? row.readyBlockedCount : 0,
      ...(typeof row.resetsAt === "string" ? { resetsAt: row.resetsAt } : {}),
      ...(typeof row.suspendedUntil === "string" ? { suspendedUntil: row.suspendedUntil } : {}),
      ...(row.dailySessions && typeof row.dailySessions === "object" ? { dailySessions: row.dailySessions } : {}),
      ...(row.usage && typeof row.usage === "object" ? { usage: row.usage } : {}),
      ...(trigger(row.triggerCard) ? { triggerCard: trigger(row.triggerCard) } : {}),
      actions: Array.isArray(row.actions) ? row.actions.filter((action) => typeof action === "string") : [],
      ...(typeof row.role === "string" && row.role ? { role: row.role } : {}),
      ...(typeof row.causeKind === "string" ? { causeKind: row.causeKind } : {}),
      ...(typeof row.lastModel === "string" ? { lastModel: row.lastModel } : {}),
      ...(Array.isArray(row.triedFallbacks) ? { triedFallbacks: row.triedFallbacks } : {}),
      ...(typeof row.fallbackCount === "number" ? { fallbackCount: row.fallbackCount } : {}),
      ...(typeof row.provider === "string" ? { provider: row.provider } : {}),
    })
  }
  return out
}
