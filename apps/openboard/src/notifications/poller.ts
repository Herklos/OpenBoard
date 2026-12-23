import type { ApiClient, NotificationsPayload } from "@openboard/api"
import { showsData, type InstanceStatus } from "../instances/store.ts"
import {
  PUSH_RELAY_ENABLED,
  buildLocalNotification,
  getInstanceNotificationCursor,
  getInstanceNotificationTier,
  sanitizeNotificationItem,
  setInstanceNotificationCursor,
  type LocalNotificationEvent,
  type NotificationTier,
} from "./policy.ts"

export type { LocalNotificationEvent }

export type LocalNotificationDispatcher = {
  readonly relayEnabled: false
  dispatch: (event: LocalNotificationEvent, signal?: AbortSignal) => void | Promise<void | boolean>
  setBadgeCount?: (count: number) => void | Promise<void>
}

export type NotificationPollerOptions = {
  instanceId: string
  boardName?: string | (() => string)
  client: Pick<ApiClient, "getNotifications">
  getTier: () => NotificationTier
  dispatcher: LocalNotificationDispatcher
  intervalMs?: number
  initialCursor?: number | null
  onCursorChange?: (cursor: number) => void
}

export type NotificationPoller = {
  pollOnce: () => Promise<NotificationsPayload | null>
  start: () => void
  stop: () => void
  getCursor: () => number
  readonly relayEnabled: false
}

const MAX_PAGES_PER_POLL = 5

export function createNotificationPoller(options: NotificationPollerOptions): NotificationPoller {
  let seeded = typeof options.initialCursor === "number"
  let cursor = typeof options.initialCursor === "number" ? options.initialCursor : 0
  let timer: ReturnType<typeof setInterval> | null = null
  let activeController: AbortController | null = null
  let inFlight = false
  let stopped = false

  const resolveBoardName = () =>
    typeof options.boardName === "function" ? options.boardName() : (options.boardName || "OpenBoard")

  const remember = (next: number) => {
    if (next > cursor) {
      cursor = next
      options.onCursorChange?.(cursor)
    }
  }

  const pollOnce = async (): Promise<NotificationsPayload | null> => {
    if (stopped || inFlight) return null
    inFlight = true
    const controller = new AbortController()
    activeController = controller
    try {
      let lastPayload: NotificationsPayload | null = null
      let dispatchedInPoll = 0
      for (let attempt = 0; attempt < 3; attempt++) {
        const requestedTier = options.getTier()
        if (!seeded || requestedTier === 0) {
          const seeding = !seeded
          const payload = await options.client.getNotifications({ since: cursor, tier: 0, signal: controller.signal })
          if (stopped || controller.signal.aborted || payload.error) return null
          const liveTier = options.getTier()
          if (seeding) {
            seeded = true
            if (typeof payload.cursor === "number" && payload.cursor > cursor) remember(payload.cursor)
            else if (cursor === 0) options.onCursorChange?.(0)
            if (liveTier === requestedTier || liveTier === 0) {
              await options.dispatcher.setBadgeCount?.(0)
              return payload
            }
            continue
          }
          if (liveTier > requestedTier) continue
          if (typeof payload.cursor === "number" && payload.cursor > cursor) remember(payload.cursor)
          else if (cursor === 0) options.onCursorChange?.(0)
          await options.dispatcher.setBadgeCount?.(0)
          return payload
        }

        let raised = false
        for (let page = 0; page < MAX_PAGES_PER_POLL; page++) {
          if (stopped || controller.signal.aborted) return lastPayload
          const prevCursor = cursor
          const payload = await options.client.getNotifications({
            since: prevCursor,
            tier: requestedTier,
            signal: controller.signal,
          })
          if (stopped || controller.signal.aborted || payload.error) return lastPayload
          if (options.getTier() > requestedTier) { raised = true; break }
          lastPayload = payload
          const board = payload.board || resolveBoardName()
          const items = Array.isArray(payload.items) ? payload.items : []
          const batchSeen = new Set<number>()
          let delivered = prevCursor
          let scanned = prevCursor
          let halted = false
          for (const raw of items) {
            if (stopped || controller.signal.aborted || options.getTier() > requestedTier) { halted = true; break }
            const clean = sanitizeNotificationItem(raw)
            if (!clean || clean.seq <= prevCursor || batchSeen.has(clean.seq)) continue
            batchSeen.add(clean.seq)
            if (clean.seq > scanned) scanned = clean.seq
            const liveTier = options.getTier()
            if (liveTier !== requestedTier) { halted = true; break }
            if (stopped || controller.signal.aborted) { halted = true; break }
            const event = buildLocalNotification(options.instanceId, board, clean, liveTier)
            if (!event) continue
            const shown = await options.dispatcher.dispatch(event, controller.signal)
            if (shown === false) { halted = true; break }
            dispatchedInPoll += 1
            if (clean.seq > delivered) {
              delivered = clean.seq
              remember(delivered)
            }
            if (stopped || controller.signal.aborted || options.getTier() !== requestedTier) {
              halted = true
              break
            }
          }
          if (options.getTier() > requestedTier) { raised = true; break }
          if (options.getTier() < requestedTier) halted = true
          const nextCursor = halted
            ? delivered
            : Math.max(scanned, typeof payload.cursor === "number" ? payload.cursor : scanned)
          remember(nextCursor)
          if (halted || !payload.has_more || nextCursor <= prevCursor) break
        }
        if (!raised) break
      }
      if (lastPayload && !stopped && !controller.signal.aborted) {
        await options.dispatcher.setBadgeCount?.(dispatchedInPoll)
      }
      return lastPayload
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

export type NotificationPollBoard = {
  id: string
  name: string
  status: InstanceStatus
  baseUrl: string
}

export function openNotificationPollers(options: {
  boards: NotificationPollBoard[]
  activeId: string
  clientFor: (board: NotificationPollBoard) => Pick<ApiClient, "getNotifications">
  dispatcher: LocalNotificationDispatcher
  tokenFor?: (board: NotificationPollBoard) => string
  cursorFor?: (board: NotificationPollBoard) => number | null
  intervalMs?: number
}): () => void {
  const stops: Array<() => void> = []
  for (const board of options.boards) {
    const token = options.tokenFor?.(board) ?? ""
    if (!showsData(board.status) || (board.id !== options.activeId && token.length === 0)) continue
    const storedCursor = options.cursorFor?.(board)
    const poller = createNotificationPoller({
      instanceId: board.id,
      boardName: board.name,
      client: options.clientFor(board),
      getTier: () => getInstanceNotificationTier(board.id),
      dispatcher: options.dispatcher,
      initialCursor: storedCursor === undefined ? getInstanceNotificationCursor(board.id) : storedCursor,
      onCursorChange: (next) => setInstanceNotificationCursor(board.id, next),
      intervalMs: options.intervalMs ?? 30_000,
    })
    poller.start()
    stops.push(() => { poller.stop() })
  }
  return () => { for (const stop of stops) stop() }
}
