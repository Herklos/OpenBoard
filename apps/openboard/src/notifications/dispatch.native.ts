import { Alert } from "react-native"
import { triggerHaptic } from "../native/haptics"
import { PUSH_RELAY_ENABLED, visibleNotificationText, type LocalNotificationEvent } from "./policy"
import type { LocalNotificationDispatcher } from "./poller"

type Listener = (event: LocalNotificationEvent) => void

const listeners = new Set<Listener>()
let latestBadgeCount = 0

export function subscribeLocalNotifications(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getLocalBadgeCount(): number {
  return latestBadgeCount
}

export const platformNotificationDispatcher: LocalNotificationDispatcher = {
  relayEnabled: PUSH_RELAY_ENABLED,
  dispatch: async (event) => {
    await triggerHaptic(event.tier === 1 ? "warning" : "impact_light")
    const visible = visibleNotificationText(event)
    Alert.alert(visible.title, visible.body)
    for (const listener of listeners) listener(event)
  },
  setBadgeCount: (count) => {
    latestBadgeCount = Math.max(0, count)
  },
}
