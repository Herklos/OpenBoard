import { Alert } from "react-native"
import { triggerHaptic } from "../native/haptics"
import { getInstanceNotificationTier, PUSH_RELAY_ENABLED, type LocalNotificationEvent } from "./policy"
import type { LocalNotificationDispatcher } from "./poller"
import { createAlertQueue, deliverNativeNotification } from "./present"

type Listener = (event: LocalNotificationEvent) => void

const listeners = new Set<Listener>()
let latestBadgeCount = 0
const alerts = createAlertQueue((title, body, dismiss) => {
  Alert.alert(title, body, [{ text: "OK", onPress: dismiss }])
})

export function subscribeLocalNotifications(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getLocalBadgeCount(): number {
  return latestBadgeCount
}

export const platformNotificationDispatcher: LocalNotificationDispatcher = {
  relayEnabled: PUSH_RELAY_ENABLED,
  dispatch: (event, signal) => deliverNativeNotification({
    event,
    signal,
    haptic: () => triggerHaptic(event.tier === 1 ? "warning" : "impact_light"),
    tier: () => getInstanceNotificationTier(event.instanceId),
    enqueue: (title, body, accept) => alerts.push(title, body, accept),
    notify: (item) => { for (const listener of listeners) listener(item) },
  }),
  setBadgeCount: (count) => {
    latestBadgeCount = Math.max(0, count)
  },
}
