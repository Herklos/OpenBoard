import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ApiError, subscribeLive, type ApiClient } from "@openboard/api"
import { bootWebSession, subscribeSessionToken, type WebBoot } from "../auth/hash-boot"
import { noteRecoveryToken, noteStreamReset, noteShellWrite, publishLive } from "./recovery"
import {
  addRemoteInstance,
  createRegistry,
  loadRegistry,
  removeRemoteInstance,
  saveRegistry,
  switchActiveInstance,
  type InstanceRegistry,
} from "./registry"
import {
  createLocalClient,
  createRemoteClient,
  mapStatusFromError,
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
  removeInstance: (id: string) => Promise<void>
  retry: () => void
}

const InstancesContext = createContext<InstancesValue | null>(null)
const emptyBoot: WebBoot = { token: "", redirectPath: null }

export function InstanceProvider({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<WebBoot>(emptyBoot)
  const [booted, setBooted] = useState(false)
  const [registry, setRegistry] = useState<InstanceRegistry>(() => createRegistry(""))
  const [addOpen, setAddOpen] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const localVersionRef = useRef("")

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

  const updateActive = useCallback((patch: Partial<BoardInstance>) => {
    setRegistry((prev) => ({
      ...prev,
      items: prev.items.map((item) => item.id === prev.activeId ? { ...item, ...patch } : item),
    }))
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

  const removeInstance = useCallback(async (id: string) => {
    if (id === "local") return
    const target = registry.items.find((i) => i.id === id)
    const tok = registry.tokens[id]
    if (target && tok) {
      try {
        await createRemoteClient(target.baseUrl, tok).revokeSelf()
      } catch { /* revoke best-effort when reachable, always delete locally */ }
    }
    setRegistry((prev) => {
      const next = removeRemoteInstance(prev, id)
      saveRegistry(next)
      return next
    })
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
    const ctrl = new AbortController()
    let live = true
    let authFailed = false
    const apply = (status: InstanceStatus, error?: string) => {
      if (!live) return
      updateActive({ status, ...(error ? { error } : { error: undefined }) })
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
            scope: info.capabilities?.decide === false ? "read" : active.scope,
            misses: 0,
            ended: undefined,
          }
          const nextStatus = active.kind === "local" ? "connected" : stateOf(updated, localVersionRef.current)
          updateActive({ ...updated, status: nextStatus, error: undefined })
          return
        }
        apply("connected")
      })
      .catch((error: unknown) => {
        if (!live || authFailed) return
        if (error instanceof ApiError && error.kind === "aborted") return
        apply(mapStatusFromError(error), error instanceof Error ? error.message : undefined)
      })
    void subscribeLive({
      baseUrl: active.baseUrl,
      token: activeToken,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type === "reset") noteStreamReset()
        publishLive(event)
      },
      onPoll: () => { publishLive({ type: "poll" }) },
      onError: (error) => {
        if (!stopAuth(error)) return
        authFailed = true
        apply(mapStatusFromError(error), error instanceof Error ? error.message : undefined)
        ctrl.abort()
      },
    })
    return () => {
      live = false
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
