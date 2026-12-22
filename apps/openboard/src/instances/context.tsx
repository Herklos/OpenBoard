import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ApiError, subscribeLive, type ApiClient, type InstanceInfo } from "@openboard/api"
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
  applyInstanceFailure,
  applyInstanceProbe,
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
  clientFor: (id: string) => ApiClient | null
  reportInstanceOk: (id: string, info?: InstanceInfo | null) => void
  reportInstanceError: (id: string, error: unknown) => void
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
  const registryRef = useRef(registry)
  registryRef.current = registry
  const bootTokenRef = useRef(boot.token)
  bootTokenRef.current = boot.token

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

  const updateInstance = useCallback((targetId: string, patch: Partial<BoardInstance>, persist = false) => {
    setRegistry((prev) => {
      const next: InstanceRegistry = {
        ...prev,
        items: prev.items.map((item) => item.id === targetId ? { ...item, ...patch } : item),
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
        if (status !== 401) {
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

  const clientFor = useCallback((id: string): ApiClient | null => {
    const cur = registryRef.current
    const target = cur.items.find((i) => i.id === id)
    if (!target) return null
    if (target.kind === "local") return bootTokenRef.current ? createLocalClient("", bootTokenRef.current) : null
    const tok = cur.tokens[id] ?? ""
    return tok ? createRemoteClient(target.baseUrl, tok) : null
  }, [])

  const reportInstanceOk = useCallback((id: string, info?: InstanceInfo | null) => {
    setRegistry((prev) => {
      let changed = false
      const items = prev.items.map((item) => {
        if (item.id !== id) return item
        const next = applyInstanceProbe(item, info, localVersionRef.current)
        if (next.status === item.status && next.misses === item.misses && next.error === item.error && next.scope === item.scope && next.allowHttpDecisions === item.allowHttpDecisions && next.name === item.name && next.version === item.version && next.fingerprint === item.fingerprint) return item
        changed = true
        return next
      })
      if (!changed) return prev
      const next: InstanceRegistry = { ...prev, items }
      if (id !== "local") saveRegistry(next)
      return next
    })
  }, [])

  const reportInstanceError = useCallback((id: string, error: unknown) => {
    const errStatus = error instanceof ApiError ? (error.status ?? 0) : 0
    const errKind = error instanceof ApiError ? error.kind : ""
    const isAuthOrPerm = errStatus === 401 || errStatus === 403 || errKind === "revoked" || errKind === "expired" || errKind === "unauthorized" || errKind === "http_read_only" || errKind === "http_decisions_disabled" || errKind === "scope" || errKind === "forbidden"
    setRegistry((prev) => {
      if (id === prev.activeId && !isAuthOrPerm) return prev
      let changed = false
      let persist = false
      const items = prev.items.map((item) => {
        if (item.id !== id) return item
        const res = applyInstanceFailure(item, error, localVersionRef.current)
        const n = res.next
        if (n.status === item.status && n.misses === item.misses && n.error === item.error && n.scope === item.scope && n.allowHttpDecisions === item.allowHttpDecisions && n.ended === item.ended) return item
        changed = true
        if (res.persist) persist = true
        return n
      })
      if (!changed) return prev
      const next: InstanceRegistry = { ...prev, items }
      if (persist) saveRegistry(next)
      return next
    })
  }, [])

  const retry = useCallback(() => {
    updateInstance(active.id, { status: "connecting", misses: 0, error: undefined })
    setRetryTick((n) => n + 1)
  }, [active.id, updateInstance])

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
    const targetId = active.id
    const targetKind = active.kind
    noteRecoveryToken(activeToken)
    if (!activeToken) {
      updateInstance(targetId, { status: "expired", error: undefined })
      return
    }
    if (targetKind === "remote" && active.ended) {
      updateInstance(targetId, { status: active.ended })
      return
    }
    const ctrl = new AbortController()
    let live = true
    let authFailed = false
    let pollProbing = false
    let localMisses = active.misses
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleRetry = (delayMs: number) => {
      if (!live || retryTimer) return
      retryTimer = setTimeout(() => {
        retryTimer = null
        if (live) setRetryTick((n) => n + 1)
      }, delayMs)
    }
    const apply = (status: InstanceStatus, error?: string, misses?: number) => {
      if (!live) return
      updateInstance(targetId, { status, ...(misses !== undefined ? { misses } : {}), ...(error ? { error } : { error: undefined }) })
    }
    const recordFailure = (error: unknown) => {
      if (!live) return
      const errStatus = error instanceof ApiError ? (error.status ?? 0) : 0
      const errKind = error instanceof ApiError ? error.kind : undefined
      const errMsg = error instanceof Error ? error.message : undefined
      if (targetKind === "local") {
        const mapped = mapStatusFromError(error)
        if (mapped === "unreachable" || mapped === "reconnecting") {
          localMisses += 1
          apply(mapStatusFromError(error), errMsg, localMisses)
          scheduleRetry(nextTryMs({ ...active, misses: localMisses }) ?? 2000)
        } else {
          apply(mapStatusFromError(error), errMsg)
        }
        return
      }
      localMisses += 1
      const est = onFailure({ ...active, misses: localMisses - 1 }, errStatus, errKind)
      const nextDelay = nextTryMs(est)
      setRegistry((prev) => {
        let changedEnded = false
        const items = prev.items.map((item) => {
          if (item.id !== targetId) return item
          const failed = onFailure(item, errStatus, errKind)
          const nextStatus = stateOf(failed, localVersionRef.current)
          if (failed.ended && failed.ended !== item.ended) changedEnded = true
          return { ...failed, status: nextStatus, ...(errMsg ? { error: errMsg } : { error: undefined }) }
        })
        const next: InstanceRegistry = { ...prev, items }
        if (changedEnded) saveRegistry(next)
        return next
      })
      if (!stopAuth(error) && nextDelay !== null) scheduleRetry(nextDelay)
    }
    const stopAuth = (error: unknown) => {
      if (!(error instanceof ApiError)) return false
      return error.status === 401 || error.status === 403 || error.kind === "unauthorized" || error.kind === "forbidden" || error.kind === "expired" || error.kind === "revoked"
    }
    const applyProbeSuccess = (snapshot: { write?: boolean }, info: Awaited<ReturnType<ApiClient["getInstance"]>> | null) => {
      if (!live || authFailed || ctrl.signal.aborted) return
      const recovered = localMisses > 0 || retryTick > 0
      localMisses = 0
      noteShellWrite(snapshot.write === true)
      if (recovered) publishLive({ type: "poll" })
      if (targetKind === "local" && info?.version) localVersionRef.current = info.version
      setRegistry((prev) => {
        const items = prev.items.map((item) => {
          if (item.id !== targetId) return item
          const httpDecisions = info?.capabilities?.http_decisions ?? item.allowHttpDecisions
          const updated: InstanceMeta = {
            ...item,
            name: targetKind === "local" ? item.name : (info?.name || item.name),
            version: info?.version || item.version,
            fingerprint: info?.fingerprint || item.fingerprint,
            allowHttpDecisions: httpDecisions,
            scope: info?.capabilities?.decide === true ? "decide" : info?.capabilities?.decide === false && (item.https || httpDecisions) ? "read" : item.scope,
            misses: 0,
            ended: undefined,
          }
          const nextStatus = targetKind === "local" ? "connected" : stateOf(updated, localVersionRef.current)
          return { ...updated, status: nextStatus, error: undefined }
        })
        const next: InstanceRegistry = { ...prev, items }
        if (targetKind === "remote") saveRegistry(next)
        return next
      })
    }
    const runProbe = () =>
      client
        .getHealth({ signal: ctrl.signal })
        .then(() => Promise.all([
          client.getSnapshot({ signal: ctrl.signal }),
          client.getInstance({ signal: ctrl.signal }).catch(() => null),
        ]))
        .then(([snapshot, info]) => { applyProbeSuccess(snapshot, info) })
        .catch((error: unknown) => {
          if (!live || authFailed) return
          if (error instanceof ApiError && error.kind === "aborted") return
          recordFailure(error)
          if (stopAuth(error)) {
            authFailed = true
            ctrl.abort()
          }
        })
    void runProbe()
    const recoverLive = () => {
      localMisses = 0
      setRegistry((prev) => {
        const cur = prev.items.find((i) => i.id === targetId)
        if (!cur || (cur.status !== "reconnecting" && cur.status !== "unreachable")) return prev
        const healed: InstanceMeta = { ...cur, misses: 0 }
        const nextStatus = cur.kind === "local" ? "connected" : stateOf(healed, localVersionRef.current)
        return {
          ...prev,
          items: prev.items.map((item) => item.id === targetId ? { ...healed, status: nextStatus, error: undefined } : item),
        }
      })
    }
    void subscribeLive({
      baseUrl: active.baseUrl,
      token: activeToken,
      signal: ctrl.signal,
      onEvent: (event) => {
        recoverLive()
        if (event.type === "reset") {
          noteStreamReset()
          void runProbe()
        }
        publishLive(event)
      },
      onState: (streamState) => {
        if (streamState === "retry") recordFailure(new Error("Live stream closed"))
      },
      onPoll: () => {
        publishLive({ type: "poll" })
        if (!pollProbing && live && !authFailed) {
          pollProbing = true
          void runProbe().finally(() => { pollProbing = false })
        }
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
  }, [client, activeToken, active.id, active.baseUrl, active.kind, retryTick, updateInstance])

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
      clientFor,
      reportInstanceOk,
      reportInstanceError,
    }),
    [registry.items, active, client, activeToken, booted, boot.redirectPath, addOpen, switchInstance, addInstance, removeInstance, retry, clientFor, reportInstanceOk, reportInstanceError],
  )
  return <InstancesContext.Provider value={value}>{children}</InstancesContext.Provider>
}

export function useInstances(): InstancesValue {
  const value = useContext(InstancesContext)
  if (!value) throw new Error("useInstances must be used within InstanceProvider")
  return value
}
