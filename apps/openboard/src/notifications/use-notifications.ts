import { useEffect, useRef, useState } from "react"
import { useInstances } from "../instances/context"
import { platformStorage } from "../instances/kv-storage"
import { showsData } from "../instances/store"
import { platformNotificationDispatcher } from "./dispatch"
import { createNotificationPoller } from "./poller"
import {
  PUSH_RELAY_ENABLED,
  getInstanceNotificationCursor,
  getInstanceNotificationTier,
  setInstanceNotificationCursor,
  setInstanceNotificationTier,
  setNotificationStorage,
  type NotificationTier,
} from "./policy"

setNotificationStorage(platformStorage)

export function useNotificationPolling() {
  const { active, client, status, booted } = useInstances()
  const canPoll = booted && showsData(status)
  const boardNameRef = useRef(active.name)
  boardNameRef.current = active.name

  useEffect(() => {
    if (!canPoll) return
    const poller = createNotificationPoller({
      instanceId: active.id,
      boardName: () => boardNameRef.current,
      client,
      getTier: () => getInstanceNotificationTier(active.id),
      dispatcher: platformNotificationDispatcher,
      initialCursor: getInstanceNotificationCursor(active.id),
      onCursorChange: (next) => setInstanceNotificationCursor(active.id, next),
      intervalMs: 30_000,
    })
    poller.start()
    return () => { poller.stop() }
  }, [active.id, client, canPoll])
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
