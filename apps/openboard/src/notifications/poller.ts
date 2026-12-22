import type { ApiClient, NotificationsPayload } from "@openboard/api"
import {
  PUSH_RELAY_ENABLED,
  buildLocalNotification,
  sanitizeNotificationItem,
  type LocalNotificationEvent,
  type NotificationTier,
} from "./policy.ts"

export type { LocalNotificationEvent }

export type LocalNotificationDispatcher = {
  readonly relayEnabled: false
  dispatch: (event: LocalNotificationEvent) => void | Promise<void>
  setBadgeCount?: (count: number) => void | Promise<void>
}

export type NotificationPollerOptions = {
  instanceId: string
  boardName?: string | (() => string)
  client: Pick<ApiClient, "getNotifications">
  getTier: () => NotificationTier
  dispatcher: LocalNotificationDispatcher
  intervalMs?: number
  initialCursor?: number
  onCursorChange?: (cursor: number) => void
}

export type NotificationPoller = {
  pollOnce: () => Promise<NotificationsPayload | null>
  start: () => void
  stop: () => void
  getCursor: () => number
  readonly relayEnabled: false
}

export function createNotificationPoller(options: NotificationPollerOptions): NotificationPoller {
  let cursor = options.initialCursor ?? 0
  let timer: ReturnType<typeof setInterval> | null = null
  let activeController: AbortController | null = null
  let inFlight = false
  let stopped = false

  const resolveBoardName = () =>
    typeof options.boardName === "function" ? options.boardName() : (options.boardName || "OpenBoard")

  const pollOnce = async (): Promise<NotificationsPayload | null> => {
    if (stopped || inFlight) return null
    const tier = options.getTier()
    if (tier === 0) {
      await options.dispatcher.setBadgeCount?.(0)
      return null
    }
    inFlight = true
    const controller = new AbortController()
    activeController = controller
    try {
      const prevCursor = cursor
      const payload = await options.client.getNotifications({ since: prevCursor, tier, signal: controller.signal })
      if (stopped || controller.signal.aborted || payload.error) return null
      const board = payload.board || resolveBoardName()
      const items = Array.isArray(payload.items) ? payload.items : []
      const batchSeen = new Set<number>()
      let nextCursor = prevCursor
      for (const raw of items) {
        const clean = sanitizeNotificationItem(raw)
        if (!clean || clean.seq <= prevCursor || batchSeen.has(clean.seq)) continue
        batchSeen.add(clean.seq)
        if (clean.seq > nextCursor) nextCursor = clean.seq
        const event = buildLocalNotification(options.instanceId, board, clean, tier)
        if (event) await options.dispatcher.dispatch(event)
      }
      if (typeof payload.cursor === "number" && payload.cursor > nextCursor) {
        nextCursor = payload.cursor
      }
      if (nextCursor > cursor) {
        cursor = nextCursor
        options.onCursorChange?.(cursor)
      }
      const badge = typeof payload.counts?.total === "number" ? payload.counts.total : 0
      await options.dispatcher.setBadgeCount?.(badge)
      return payload
    } catch {
      return null
    } finally {
      if (activeController === controller) activeController = null
      inFlight = false
    }
  }

  return {
    pollOnce,
    start: () => {
      if (timer || stopped) return
      void pollOnce()
      timer = setInterval(() => { void pollOnce() }, options.intervalMs ?? 30_000)
    },
    stop: () => {
      stopped = true
      activeController?.abort()
      activeController = null
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    },
    getCursor: () => cursor,
    relayEnabled: PUSH_RELAY_ENABLED,
  }
}
