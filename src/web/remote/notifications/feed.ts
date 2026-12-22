import type { ServerResponse } from "node:http"
import { basename } from "node:path"
import { EventLog, LogCorrupt, type BoardEvent } from "../../../events.ts"
import { canonical } from "../instance.ts"

const NO_STORE = { "Cache-Control": "no-store" }
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 100

export type NotificationTier = 0 | 1 | 2

export type NotificationKind =
  | "approval_needed"
  | "card_held"
  | "question_open"
  | "question_escalated"
  | "runner_suspended"
  | "runner_breaker_tripped"
  | "session_failed"
  | "runner_refused"
  | "card_blocked"
  | "card_failed"
  | "lease_expired"

export type NotificationItem = {
  seq: number
  ts: string
  tier: 1 | 2
  kind: NotificationKind
  category: "needs_you" | "problem"
}

export type NotificationsPayload = {
  version: 1
  board: string
  tier: NotificationTier
  cursor: number
  has_more: boolean
  counts: {
    needs_you: number
    problems: number
    total: number
  }
  items: NotificationItem[]
}

export type NotificationQuery = {
  tier: NotificationTier
  limit: number
  since?: { kind: "seq"; value: number } | { kind: "ts"; value: number }
}

type Json = (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void

export function parseNotificationQuery(search: URLSearchParams): { ok: true; query: NotificationQuery } | { ok: false; field: string } {
  const tierRaw = search.get("tier")
  let tier: NotificationTier = 2
  if (tierRaw !== null && tierRaw !== "") {
    if (tierRaw !== "0" && tierRaw !== "1" && tierRaw !== "2") return { ok: false, field: "tier" }
    tier = Number(tierRaw) as NotificationTier
  }
  const limitRaw = search.get("limit")
  let limit = DEFAULT_LIMIT
  if (limitRaw !== null && limitRaw !== "") {
    if (!/^\d+$/.test(limitRaw)) return { ok: false, field: "limit" }
    const n = Number(limitRaw)
    if (!Number.isSafeInteger(n) || n < 1 || n > MAX_LIMIT) return { ok: false, field: "limit" }
    limit = n
  }
  const sinceRaw = search.get("since")
  let since: NotificationQuery["since"]
  if (sinceRaw !== null && sinceRaw !== "") {
    if (/^\d+$/.test(sinceRaw)) {
      const n = Number(sinceRaw)
      if (!Number.isSafeInteger(n) || n < 0) return { ok: false, field: "since" }
      since = { kind: "seq", value: n }
    } else if (/^\d{4}-\d{2}-\d{2}T/.test(sinceRaw) && Number.isFinite(Date.parse(sinceRaw))) {
      since = { kind: "ts", value: Date.parse(sinceRaw) }
    } else {
      return { ok: false, field: "since" }
    }
  }
  return { ok: true, query: { tier, limit, since } }
}

export function classifyNotification(event: BoardEvent): { tier: 1 | 2; kind: NotificationKind; category: "needs_you" | "problem" } | undefined {
  const data = event.data
  if (event.type === "advanced" && data.phase === "awaiting_approval") {
    return { tier: 1, category: "needs_you", kind: "approval_needed" }
  }
  if (event.type === "held") {
    if (data.phase === "failed") return { tier: 2, category: "problem", kind: "card_failed" }
    return { tier: 1, category: "needs_you", kind: data.phase === "awaiting_approval" ? "approval_needed" : "card_held" }
  }
  if (event.type === "block") {
    if (data.kind === "question") return { tier: 1, category: "needs_you", kind: "question_open" }
    return { tier: 2, category: "problem", kind: "card_blocked" }
  }
  if (event.type === "escalated") return { tier: 1, category: "needs_you", kind: "question_escalated" }
  if (event.type === "runner_suspended") return { tier: 2, category: "problem", kind: "runner_suspended" }
  if (event.type === "runner_breaker_tripped") return { tier: 2, category: "problem", kind: "runner_breaker_tripped" }
  if (event.type === "runner_stopped" && data.outcome === "failed" && data.retrying !== true) {
    return { tier: 2, category: "problem", kind: "session_failed" }
  }
  if (event.type === "runner_refused") return { tier: 2, category: "problem", kind: "runner_refused" }
  if (event.type === "lease_expired") return { tier: 2, category: "problem", kind: "lease_expired" }
  return undefined
}

export function buildNotificationsPayload(opts: { root: string; events: readonly BoardEvent[]; query: NotificationQuery }): NotificationsPayload {
  const latestSeq = opts.events.length ? opts.events[opts.events.length - 1]!.seq : 0
  const board = basename(canonical(opts.root))
  const { tier, limit, since } = opts.query
  if (tier === 0) {
    return { version: 1, board, tier: 0, cursor: latestSeq, has_more: false, counts: { needs_you: 0, problems: 0, total: 0 }, items: [] }
  }
  const matched: NotificationItem[] = []
  let hasMore = false
  for (const event of opts.events) {
    if (since) {
      if (since.kind === "seq" && event.seq <= since.value) continue
      if (since.kind === "ts") {
        const ms = Date.parse(event.ts)
        if (!Number.isFinite(ms) || ms <= since.value) continue
      }
    }
    const classified = classifyNotification(event)
    if (!classified || classified.tier > tier) continue
    if (matched.length >= limit) {
      hasMore = true
      break
    }
    matched.push({ seq: event.seq, ts: event.ts, tier: classified.tier, kind: classified.kind, category: classified.category })
  }
  let needsYou = 0
  let problems = 0
  for (const item of matched) {
    if (item.category === "needs_you") needsYou++
    else problems++
  }
  const cursor = hasMore && matched.length ? matched[matched.length - 1]!.seq : latestSeq
  return {
    version: 1,
    board,
    tier,
    cursor,
    has_more: hasMore,
    counts: { needs_you: needsYou, problems, total: matched.length },
    items: matched,
  }
}

export function handleNotificationsRoute(res: ServerResponse, search: URLSearchParams, opts: { root: string; logPath: string; json: Json }): void {
  const parsed = parseNotificationQuery(search)
  if (!parsed.ok) return opts.json(res, 400, { error: "invalid", field: parsed.field }, NO_STORE)
  let events: BoardEvent[]
  try {
    events = EventLog.openReadOnly(opts.logPath).events
  } catch (error) {
    if (error instanceof LogCorrupt) return opts.json(res, 200, { version: 1, error: "journal" }, NO_STORE)
    throw error
  }
  opts.json(res, 200, buildNotificationsPayload({ root: opts.root, events, query: parsed.query }), NO_STORE)
}
