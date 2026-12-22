import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ApiError, subscribeLive, type ApiClient } from "@openboard/api"
import { bootWebSession, subscribeSessionToken, type WebBoot } from "../auth/hash-boot"
import { setRailStorage } from "../team/rail-pref"
import { platformStorage } from "./kv-storage"
import { noteRecoveryToken, noteStreamReset, noteShellWrite, publishLive } from "./recovery"
import {
  addRemoteInstance,
  createRegistry,
  loadRegistry,
  removeRemoteInstance,
  saveRegistry,
  setRegistryStorage,
  switchActiveInstance,
  type InstanceRegistry,
} from "./registry"
import {
  createLocalClient,
  createRemoteClient,
  mapStatusFromError,
  nextTryMs,
  onFailure,
  APP_VERSION,
  stateOf,
  type BoardInstance,
  type InstanceMeta,
  type InstanceStatus,
} from "./store"

export type InstancesValue = {
  instances: BoardInstance[]
  active: BoardInstance
  status: InstanceStatus
  client: ApiClient
  token: string
  booted: boolean
  redirectPath: string | null
  addOpen: boolean
  setAddOpen: (open: boolean) => void
  switchInstance: (id: string) => void
  addInstance: (meta: InstanceMeta, token: string) => void
  removeInstance: (id: string, force?: boolean) => Promise<{ ok: boolean; error?: string }>
  retry: () => void
}

setRegistryStorage(platformStorage)
setRailStorage(platformStorage)

const InstancesContext = createContext<InstancesValue | null>(null)
const emptyBoot: WebBoot = { token: "", redirectPath: null }

export function InstanceProvider({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<WebBoot>(emptyBoot)
  const [booted, setBooted] = useState(false)
  const [registry, setRegistry] = useState<InstanceRegistry>(() => createRegistry(""))
  const [addOpen, setAddOpen] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const localVersionRef = useRef(APP_VERSION)

  useLayoutEffect(() => {
    const next = bootWebSession()
    setBoot(next)
    setBooted(true)
    const loaded = loadRegistry("")
    if (!next.token && loaded.activeId === "local") {
      loaded.items = loaded.items.map((item) => item.id === "local" ? { ...item, status: "expired", error: undefined } : item)
    }
    setRegistry(loaded)
  }, [])

  const active = useMemo(
    () => registry.items.find((i) => i.id === registry.activeId) ?? registry.items[0]!,
    [registry],
  )
  const activeToken = active.kind === "local" ? boot.token : (registry.tokens[active.id] ?? "")
  const client = useMemo(
    () => active.kind === "local" ? createLocalClient("", activeToken) : createRemoteClient(active.baseUrl, activeToken),
    [active.kind, active.baseUrl, activeToken],
  )

  const updateActive = useCallback((patch: Partial<BoardInstance>, persist = false) => {
    setRegistry((prev) => {
      const next: InstanceRegistry = {
        ...prev,
        items: prev.items.map((item) => item.id === prev.activeId ? { ...item, ...patch } : item),
      }
      if (persist) saveRegistry(next)
      return next
    })
  }, [])

  const switchInstance = useCallback((id: string) => {
    setRegistry((prev) => {
      const next = switchActiveInstance(prev, id)
      saveRegistry(next)
      return next
    })
  }, [])

  const addInstance = useCallback((meta: InstanceMeta, token: string) => {
    setRegistry((prev) => {
      const next = addRemoteInstance(prev, meta, token)
      saveRegistry(next)
      return next
    })
  }, [])

  const removeInstance = useCallback(async (id: string, force = false): Promise<{ ok: boolean; error?: string }> => {
    if (id === "local") return { ok: false, error: "Cannot remove local board." }
    const target = registry.items.find((i) => i.id === id)
    const tok = registry.tokens[id]
    if (target && tok && !force) {
      try {
        await createRemoteClient(target.baseUrl, tok).revokeSelf()
      } catch (error) {
        const status = error instanceof ApiError ? error.status : undefined
        if (status !== 401 && status !== 403 && status !== 404) {
          return { ok: false, error: "Could not revoke device on server. Retry or remove locally." }
        }
      }
    }
    setRegistry((prev) => {
      const next = removeRemoteInstance(prev, id)
      saveRegistry(next)
      return next
    })
    return { ok: true }
  }, [registry])

  const retry = useCallback(() => {
    updateActive({ status: "connecting", misses: 0, error: undefined })
    setRetryTick((n) => n + 1)
  }, [updateActive])

  useEffect(() => subscribeSessionToken((token) => {
    setBoot((prev) => prev.token === token ? prev : { ...prev, token })
    setRegistry((prev) => ({
      ...prev,
      items: prev.items.map((item) =>
        item.id === "local" && item.status !== "connected" ? { ...item, status: "connecting", error: undefined } : item,
      ),
    }))
  }), [])

  useEffect(() => {
    noteRecoveryToken(activeToken)
    if (!activeToken) {
      updateActive({ status: "expired", error: undefined })
      return
    }
    if (active.kind === "remote" && active.ended) {
      updateActive({ status: active.ended })
      return
    }
    const ctrl = new AbortController()
    let live = true
    let authFailed = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const apply = (status: InstanceStatus, error?: string) => {
      if (!live) return
      updateActive({ status, ...(error ? { error } : { error: undefined }) })
    }
    const recordFailure = (error: unknown) => {
      if (!live) return
      const errStatus = error instanceof ApiError ? (error.status ?? 0) : 0
      const errKind = error instanceof ApiError ? error.kind : undefined
      const errMsg = error instanceof Error ? error.message : undefined
      if (active.kind === "local") {
        apply(mapStatusFromError(error), errMsg)
        return
      }
      let nextDelay: number | null = null
      setRegistry((prev) => {
        let changedEnded = false
        const items = prev.items.map((item) => {
          if (item.id !== prev.activeId) return item
          const failed = onFailure(item, errStatus, errKind)
          const nextStatus = stateOf(failed, localVersionRef.current)
          nextDelay = nextTryMs(failed)
          if (failed.ended && failed.ended !== item.ended) changedEnded = true
          return { ...failed, status: nextStatus, ...(errMsg ? { error: errMsg } : { error: undefined }) }
        })
        const next: InstanceRegistry = { ...prev, items }
        if (changedEnded) saveRegistry(next)
        return next
      })
      if (nextDelay !== null && !retryTimer) {
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (live) setRetryTick((n) => n + 1)
        }, nextDelay)
      }
    }
    const stopAuth = (error: unknown) => {
      if (!(error instanceof ApiError)) return false
      return error.status === 401 || error.status === 403 || error.kind === "unauthorized" || error.kind === "forbidden" || error.kind === "expired" || error.kind === "revoked"
    }
    client
      .getHealth({ signal: ctrl.signal })
      .then(() => Promise.all([
        client.getSnapshot({ signal: ctrl.signal }),
        client.getInstance({ signal: ctrl.signal }).catch(() => null),
      ]))
      .then(([snapshot, info]) => {
        if (!live || authFailed || ctrl.signal.aborted) return
        noteShellWrite(snapshot.write === true)
        if (info) {
          if (active.kind === "local" && info.version) localVersionRef.current = info.version
          const updated: InstanceMeta = {
            ...active,
            name: active.kind === "local" ? active.name : (info.name || active.name),
            version: info.version || active.version,
            fingerprint: info.fingerprint || active.fingerprint,
            allowHttpDecisions: info.capabilities?.http_decisions ?? active.allowHttpDecisions,
            scope: info.capabilities?.decide === false && (active.https || (info.capabilities?.http_decisions ?? active.allowHttpDecisions)) ? "read" : active.scope,
            misses: 0,
            ended: undefined,
          }
          const nextStatus = active.kind === "local" ? "connected" : stateOf(updated, localVersionRef.current)
          updateActive({ ...updated, status: nextStatus, error: undefined }, active.kind === "remote")
          return
        }
        apply("connected")
      })
      .catch((error: unknown) => {
        if (!live || authFailed) return
        if (error instanceof ApiError && error.kind === "aborted") return
        recordFailure(error)
      })
    const recoverLive = () => {
      setRegistry((prev) => {
        const cur = prev.items.find((i) => i.id === prev.activeId)
        if (!cur || (cur.status !== "reconnecting" && cur.status !== "unreachable")) return prev
        const healed: InstanceMeta = { ...cur, misses: 0 }
        const nextStatus = cur.kind === "local" ? "connected" : stateOf(healed, localVersionRef.current)
        return {
          ...prev,
          items: prev.items.map((item) => item.id === prev.activeId ? { ...healed, status: nextStatus, error: undefined } : item),
        }
      })
    }
    void subscribeLive({
      baseUrl: active.baseUrl,
      token: activeToken,
      signal: ctrl.signal,
      onEvent: (event) => {
        recoverLive()
        if (event.type === "reset") noteStreamReset()
        publishLive(event)
      },
      onPoll: () => {
        recoverLive()
        publishLive({ type: "poll" })
      },
      onError: (error) => {
        recordFailure(error)
        if (!stopAuth(error)) return
        authFailed = true
        ctrl.abort()
      },
    })
    return () => {
      live = false
      if (retryTimer) clearTimeout(retryTimer)
      ctrl.abort()
    }
  }, [client, activeToken, active.id, active.baseUrl, active.kind, retryTick, updateActive])

  const value = useMemo<InstancesValue>(
    () => ({
      instances: registry.items,
      active,
      status: active.status,
      client,
      token: activeToken,
      booted,
      redirectPath: boot.redirectPath,
      addOpen,
      setAddOpen,
      switchInstance,
      addInstance,
      removeInstance,
      retry,
    }),
    [registry.items, active, client, activeToken, booted, boot.redirectPath, addOpen, switchInstance, addInstance, removeInstance, retry],
  )
  return <InstancesContext.Provider value={value}>{children}</InstancesContext.Provider>
}

export function useInstances(): InstancesValue {
  const value = useContext(InstancesContext)
  if (!value) throw new Error("useInstances must be used within InstanceProvider")
  return value
}
