import { useEffect, useState } from "react"
import { useInstances } from "../instances/context"
import { platformStorage } from "../instances/kv-storage"
import { readInstanceToken } from "../instances/registry"
import { createRemoteClient } from "../instances/store"
import { platformNotificationDispatcher } from "./dispatch"
import { openNotificationPollers } from "./poller"
import {
  PUSH_RELAY_ENABLED,
  getInstanceNotificationTier,
  setInstanceNotificationTier,
  setNotificationStorage,
  type NotificationTier,
} from "./policy"

setNotificationStorage(platformStorage)

export function useNotificationPolling() {
  const { instances, active, client, booted } = useInstances()
  const watchKey = instances.map((item) => `${item.id}:${item.status}:${item.baseUrl}:${item.name}`).join("|")

  useEffect(() => {
    if (!booted) return
    return openNotificationPollers({
      boards: instances.map((item) => ({ id: item.id, name: item.name, status: item.status, baseUrl: item.baseUrl })),
      activeId: active.id,
      tokenFor: (board) => readInstanceToken(board.id),
      clientFor: (board) => board.id === active.id ? client : createRemoteClient(board.baseUrl, readInstanceToken(board.id)),
      dispatcher: platformNotificationDispatcher,
    })
  }, [booted, watchKey, active.id, client, instances, active])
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
