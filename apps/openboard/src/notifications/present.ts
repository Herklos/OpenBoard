import { visibleNotificationText, type LocalNotificationEvent, type NotificationTier } from "./policy.ts"

export function createAlertQueue(present: (title: string, body: string, dismiss: () => void) => void) {
  type Job = { title: string; body: string; accept: () => boolean; resolve: (shown: boolean) => void }
  const pending: Job[] = []
  let active = false
  const pump = () => {
    if (active) return
    const next = pending.shift()
    if (!next) return
    if (!next.accept()) {
      next.resolve(false)
      pump()
      return
    }
    active = true
    present(next.title, next.body, () => {
      active = false
      pump()
    })
    next.resolve(true)
  }
  return {
    push(title: string, body: string, accept: () => boolean = () => true) {
      return new Promise<boolean>((resolve) => {
        pending.push({ title, body, accept, resolve })
        pump()
      })
    },
  }
}

export async function deliverNativeNotification(options: {
  event: LocalNotificationEvent
  signal?: AbortSignal
  haptic: () => Promise<void>
  tier: () => NotificationTier
  enqueue: (title: string, body: string, accept?: () => boolean) => boolean | void | Promise<boolean | void>
  notify?: (event: LocalNotificationEvent) => void
}): Promise<boolean> {
  await options.haptic()
  if (options.signal?.aborted) return false
  const tier = options.tier()
  if (tier === 0 || options.event.tier > tier) return false
  const visible = visibleNotificationText(options.event)
  const queued = await options.enqueue(visible.title, visible.body, () => {
    if (options.signal?.aborted) return false
    const live = options.tier()
    return live !== 0 && options.event.tier <= live
  })
  if (queued === false) return false
  options.notify?.(options.event)
  return true
}
