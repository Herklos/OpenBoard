import { useEffect, useState } from "react"
import { useInstances } from "../instances/context"
import { platformStorage } from "../instances/kv-storage"
import { createRemoteClient, showsData } from "../instances/store"
import { collectVerifiedBoards } from "./boards"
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
  const { instances, active, token, booted } = useInstances()
  const watchKey = instances.map((item) => `${item.id}:${item.status}:${item.baseUrl}:${item.name}:${item.fingerprint ?? ""}`).join("|")

  useEffect(() => {
    if (!booted) return
    const ac = new AbortController()
    let stop = () => {}
    void collectVerifiedBoards(instances, ac.signal).then((ready) => {
      if (ac.signal.aborted) return
      const tokens = new Map(ready.map((row) => [row.board.id, row.token]))
      const boards = ready.map((row) => row.board)
      if (active.kind === "local" && showsData(active.status) && token) {
        tokens.set(active.id, token)
        boards.unshift({ id: active.id, name: active.name, status: active.status, baseUrl: active.baseUrl })
      }
      stop = openNotificationPollers({
        boards,
        activeId: active.id,
        tokenFor: (board) => tokens.get(board.id) ?? "",
        clientFor: (board) => createRemoteClient(board.baseUrl, tokens.get(board.id) ?? ""),
        dispatcher: platformNotificationDispatcher,
      })
    })
    return () => {
      ac.abort()
      stop()
    }
  }, [booted, watchKey, active.id, active.kind, active.name, active.status, active.baseUrl, token, instances])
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
