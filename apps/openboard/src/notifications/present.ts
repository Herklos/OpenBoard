import { visibleNotificationText, type LocalNotificationEvent, type NotificationTier } from "./policy.ts"

export function createAlertQueue(present: (title: string, body: string, dismiss: () => void) => void) {
  const pending: Array<{ title: string; body: string }> = []
  let active = false
  const pump = () => {
    if (active) return
    const next = pending.shift()
    if (!next) return
    active = true
    present(next.title, next.body, () => {
      active = false
      pump()
    })
  }
  return {
    push(title: string, body: string) {
      pending.push({ title, body })
      pump()
    },
  }
}

export async function deliverNativeNotification(options: {
  event: LocalNotificationEvent
  signal?: AbortSignal
  haptic: () => Promise<void>
  tier: () => NotificationTier
  enqueue: (title: string, body: string) => void
  notify?: (event: LocalNotificationEvent) => void
}): Promise<boolean> {
  await options.haptic()
  if (options.signal?.aborted) return false
  const tier = options.tier()
  if (tier === 0 || options.event.tier > tier) return false
  const visible = visibleNotificationText(options.event)
  options.enqueue(visible.title, visible.body)
  options.notify?.(options.event)
  return true
}
