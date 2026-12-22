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
  boardName?: string
  client: Pick<ApiClient, "getNotifications">
  getTier: () => NotificationTier
  dispatcher: LocalNotificationDispatcher
  intervalMs?: number
  initialCursor?: number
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
  const seen = new Set<number>()
  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight = false
  let stopped = false

  const pollOnce = async (): Promise<NotificationsPayload | null> => {
    if (stopped || inFlight) return null
    const tier = options.getTier()
    if (tier === 0) {
      await options.dispatcher.setBadgeCount?.(0)
      return null
    }
    inFlight = true
    try {
      const payload = await options.client.getNotifications({ since: cursor, tier })
      if (stopped || payload.error) return null
      if (typeof payload.cursor === "number" && payload.cursor > cursor) {
        cursor = payload.cursor
      }
      const board = payload.board || options.boardName || "OpenBoard"
      const items = Array.isArray(payload.items) ? payload.items : []
      for (const raw of items) {
        const clean = sanitizeNotificationItem(raw)
        if (!clean || seen.has(clean.seq)) continue
        seen.add(clean.seq)
        if (clean.seq > cursor) cursor = clean.seq
        const event = buildLocalNotification(options.instanceId, board, clean, tier)
        if (event) await options.dispatcher.dispatch(event)
      }
      const badge = typeof payload.counts?.total === "number" ? payload.counts.total : 0
      await options.dispatcher.setBadgeCount?.(badge)
      return payload
    } catch {
      return null
    } finally {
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
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    },
    getCursor: () => cursor,
    relayEnabled: PUSH_RELAY_ENABLED,
  }
}
