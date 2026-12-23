import type { NotificationItem, NotificationKind, NotificationTier } from "@openboard/api"
import type { MinimalStorage } from "../instances/registry"

export type { NotificationItem, NotificationKind, NotificationTier }

export const PUSH_RELAY_ENABLED = false as const

export type LocalNotificationPriority = "urgent" | "standard"

export type LocalNotificationEvent = {
  instanceId: string
  board: string
  seq: number
  ts: string
  tier: 1 | 2
  kind: NotificationKind
  category: "needs_you" | "problem"
  priority: LocalNotificationPriority
  title: string
  body: string
}

const STORAGE_KEY = "openboard.notifications.tiers.v1"

const ALLOWED_KINDS = new Set<NotificationKind>([
  "approval_needed",
  "card_held",
  "question_open",
  "question_escalated",
  "runner_suspended",
  "runner_breaker_tripped",
  "session_failed",
  "runner_refused",
  "card_blocked",
  "card_failed",
  "lease_expired",
])

let storageRef: MinimalStorage | null = null

export function setNotificationStorage(storage: MinimalStorage | null): void {
  storageRef = storage
}

function readTierMap(): Record<string, NotificationTier> {
  if (!storageRef) return {}
  try {
    const raw = storageRef.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object") return {}
    const out: Record<string, NotificationTier> = {}
    for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (val === 0 || val === 1 || val === 2) out[id] = val
    }
    return out
  } catch {
    return {}
  }
}

export function getInstanceNotificationTier(instanceId: string): NotificationTier {
  const map = readTierMap()
  return map[instanceId] ?? 1
}

export function setInstanceNotificationTier(instanceId: string, tier: NotificationTier): void {
  if (!storageRef) return
  const map = readTierMap()
  map[instanceId] = tier
  try {
    storageRef.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    // Storage quota or unavailable.
  }
}

export function sanitizeNotificationItem(raw: unknown): NotificationItem | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  const seq = typeof r.seq === "number" && Number.isSafeInteger(r.seq) && r.seq >= 0 ? r.seq : null
  const ts = typeof r.ts === "string" && r.ts.length > 0 ? r.ts : null
  const tier = r.tier === 1 || r.tier === 2 ? r.tier : null
  const kind = typeof r.kind === "string" && ALLOWED_KINDS.has(r.kind as NotificationKind) ? (r.kind as NotificationKind) : null
  const category = r.category === "needs_you" || r.category === "problem" ? r.category : null
  if (seq === null || ts === null || tier === null || kind === null || category === null) return null
  return { seq, ts, tier, kind, category }
}

function genericCopy(board: string, item: NotificationItem): { title: string; body: string; priority: LocalNotificationPriority } {
  const label = board.trim() || "OpenBoard"
  if (item.tier === 1) {
    const body =
      item.kind === "approval_needed"
        ? "Approval waiting on your board."
        : item.kind === "question_open" || item.kind === "question_escalated"
          ? "A question needs your answer."
          : "A card needs your decision."
    return { title: `${label}: Decision needed`, body, priority: "urgent" }
  }
  const body =
    item.kind === "runner_suspended" || item.kind === "runner_breaker_tripped"
      ? "The runner paused and needs attention."
      : "A board problem needs attention."
  return { title: `${label}: Needs attention`, body, priority: "standard" }
}

export function visibleNotificationText(event: LocalNotificationEvent): { title: string; body: string } {
  const board = event.board.trim() || "OpenBoard"
  const title = event.title.includes(board) ? event.title : `${board}: ${event.title}`
  return { title, body: event.body }
}

export function buildLocalNotification(
  instanceId: string,
  board: string,
  item: NotificationItem,
  maxTier: NotificationTier,
): LocalNotificationEvent | null {
  if (maxTier === 0 || item.tier > maxTier) return null
  const copy = genericCopy(board, item)
  return {
    instanceId,
    board: board.trim() || "OpenBoard",
    seq: item.seq,
    ts: item.ts,
    tier: item.tier,
    kind: item.kind,
    category: item.category,
    priority: copy.priority,
    title: copy.title,
    body: copy.body,
  }
}

const CURSOR_STORAGE_KEY = "openboard.notifications.cursors.v1"

function readCursorMap(): Record<string, number> {
  if (!storageRef) return {}
  try {
    const raw = storageRef.getItem(CURSOR_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object") return {}
    const out: Record<string, number> = {}
    for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof val === "number" && Number.isSafeInteger(val) && val >= 0) out[id] = val
    }
    return out
  } catch {
    return {}
  }
}

export function getInstanceNotificationCursor(instanceId: string): number | null {
  const val = readCursorMap()[instanceId]
  return typeof val === "number" ? val : null
}

export function setInstanceNotificationCursor(instanceId: string, cursor: number): void {
  if (!storageRef || !Number.isSafeInteger(cursor) || cursor < 0) return
  const map = readCursorMap()
  const prev = map[instanceId]
  if (prev !== undefined && cursor <= prev) return
  map[instanceId] = cursor
  try {
    storageRef.setItem(CURSOR_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // Storage quota or unavailable.
  }
}
