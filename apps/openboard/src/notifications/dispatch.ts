import { PUSH_RELAY_ENABLED } from "./policy.ts"
import type { LocalNotificationDispatcher } from "./poller.ts"

export const platformNotificationDispatcher: LocalNotificationDispatcher = {
  relayEnabled: PUSH_RELAY_ENABLED,
  dispatch: () => {},
  setBadgeCount: () => {},
}
