import { useEffect, useState } from "react"
import { useInstances } from "../instances/context"
import { platformStorage } from "../instances/kv-storage"
import { showsData } from "../instances/store"
import { platformNotificationDispatcher } from "./dispatch"
import { createNotificationPoller } from "./poller"
import {
  PUSH_RELAY_ENABLED,
  getInstanceNotificationTier,
  setInstanceNotificationTier,
  setNotificationStorage,
  type NotificationTier,
} from "./policy"

setNotificationStorage(platformStorage)

export function useNotificationPolling() {
  const { active, client, status, booted } = useInstances()
  useEffect(() => {
    if (!booted || !showsData(status)) return
    const poller = createNotificationPoller({
      instanceId: active.id,
      boardName: active.name,
      client,
      getTier: () => getInstanceNotificationTier(active.id),
      dispatcher: platformNotificationDispatcher,
      intervalMs: 30_000,
    })
    poller.start()
    return () => { poller.stop() }
  }, [active.id, active.name, client, status, booted])
}

export function useInstanceNotificationTier(instanceId: string) {
  const [tier, setTierState] = useState<NotificationTier>(() => getInstanceNotificationTier(instanceId))
  useEffect(() => {
    setTierState(getInstanceNotificationTier(instanceId))
  }, [instanceId])
  const setTier = (next: NotificationTier) => {
    setInstanceNotificationTier(instanceId, next)
    setTierState(next)
  }
  return { tier, setTier, relayEnabled: PUSH_RELAY_ENABLED }
}
