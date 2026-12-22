import { useEffect, useState } from "react"
import { useInstances } from "../instances/context"
import { platformStorage } from "../instances/kv-storage"
import { createRemoteClient, showsData } from "../instances/store"
import { watchVerifiedBoards, type VerifiedNotificationBoard } from "./boards"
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
  const { instances, active, token } = useInstances()
  const watchKey = instances.map((item) => `${item.id}:${item.status}:${item.baseUrl}:${item.name}:${item.fingerprint ?? ""}`).join("|")

  useEffect(() => {
    const ac = new AbortController()
    const stops = new Map<string, () => void>()
    const consider = (rows: VerifiedNotificationBoard[]) => {
      if (ac.signal.aborted) return
      const tokens = new Map(rows.map((row) => [row.board.id, row.token]))
      const boards = rows.map((row) => row.board)
      if (active.kind === "local" && showsData(active.status) && token && !tokens.has(active.id)) {
        tokens.set(active.id, token)
        boards.unshift({ id: active.id, name: active.name, status: active.status, baseUrl: active.baseUrl })
      }
      for (const board of boards) {
        if (stops.has(board.id)) continue
        stops.set(board.id, openNotificationPollers({
          boards: [board],
          activeId: active.id,
          tokenFor: (item) => tokens.get(item.id) ?? "",
          clientFor: (item) => createRemoteClient(item.baseUrl, tokens.get(item.id) ?? ""),
          dispatcher: platformNotificationDispatcher,
        }))
      }
    }
    consider([])
    watchVerifiedBoards(instances, ac.signal, consider)
    return () => {
      ac.abort()
      for (const stop of stops.values()) stop()
    }
  }, [watchKey, active.id, active.kind, active.name, active.status, active.baseUrl, token, instances])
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
