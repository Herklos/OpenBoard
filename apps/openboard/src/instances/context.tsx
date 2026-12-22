import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ApiError, subscribeLive, type ApiClient } from "@openboard/api"
import { bootWebSession, subscribeSessionToken, type WebBoot } from "../auth/hash-boot"
import { setRailStorage } from "../team/rail-pref"
import { platformStorage, tokenStorage } from "./kv-storage"
import { normalizeFingerprint } from "./pairing"
import { noteRecoveryToken, noteStreamReset, noteShellWrite, publishLive } from "./recovery"
import {
  addRemoteInstance,
  createRegistry,
  loadRegistry,
  removeRemoteInstance,
  saveRegistry,
  setRegistryStorage,
  setTokenStorage,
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
  generation: number
  client: ApiClient
  token: string
  booted: boolean
  redirectPath: string | null
  addOpen: boolean
  setAddOpen: (open: boolean) => void
  switchInstance: (id: string) => void
  addInstance: (meta: InstanceMeta, token: string, force?: boolean) => Promise<{ ok: boolean; error?: string }>
  removeInstance: (id: string, force?: boolean) => Promise<{ ok: boolean; error?: string }>
  retry: () => void
}

setRegistryStorage(platformStorage)
setTokenStorage(tokenStorage)
setRailStorage(platformStorage)

const InstancesContext = createContext<InstancesValue | null>(null)
const emptyBoot: WebBoot = { token: "", redirectPath: null }

export function InstanceProvider({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<WebBoot>(emptyBoot)
  const [booted, setBooted] = useState(false)
  const [registry, setRegistry] = useState<InstanceRegistry>(() => createRegistry(""))
  const [addOpen, setAddOpen] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const [generation, setGeneration] = useState(0)
  const localVersionRef = useRef(APP_VERSION)
  const registryRef = useRef(registry)
  registryRef.current = registry
  const opLocksRef = useRef<Map<string, Promise<unknown>>>(new Map())

  const runSerialized = useCallback(<T,>(id: string, fn: () => Promise<T>): Promise<T> => {
    const prev = opLocksRef.current.get(id) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    opLocksRef.current.set(id, next)
    void next.finally(() => { if (opLocksRef.current.get(id) === next) opLocksRef.current.delete(id) })
    return next
  }, [])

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
  const connKey = `${active.id}:${active.baseUrl}:${activeToken}`
  const prevConnRef = useRef(connKey)
  useLayoutEffect(() => {
    if (prevConnRef.current !== connKey) {
      prevConnRef.current = connKey
      noteShellWrite(false)
      setGeneration((g) => g + 1)
    }
  }, [connKey])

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

  const addInstance = useCallback((meta: InstanceMeta, token: string, force = false): Promise<{ ok: boolean; error?: string }> => {
    if (!meta.id || meta.id === "local" || !token) return Promise.resolve({ ok: false, error: "Invalid instance response." })
    return runSerialized(meta.id, async () => {
      const cur = registryRef.current
      const existing = cur.items.find((i) => i.id === meta.id)
      const oldToken = cur.tokens[meta.id]
      if (existing && oldToken && oldToken !== token && !force) {
        try {
          await createRemoteClient(existing.baseUrl, oldToken).postRevokeSelf()
        } catch (error) {
          const isEnded = error instanceof ApiError && (error.status === 401 || error.kind === "revoked" || error.kind === "expired")
          if (!isEnded) {
            try { await createRemoteClient(meta.baseUrl, token).postRevokeSelf() } catch { /* best-effort */ }
            return { ok: false, error: "Could not revoke previous device credential. Remove the old instance first." }
          }
        }
      }
      setRegistry((prev) => {
        const next = addRemoteInstance(prev, meta, token)
        saveRegistry(next)
        return next
      })
      return { ok: true }
    })
  }, [runSerialized])

  const removeInstance = useCallback((id: string, force = false): Promise<{ ok: boolean; error?: string }> => {
    if (id === "local") return Promise.resolve({ ok: false, error: "Cannot remove local board." })
    return runSerialized(id, async () => {
      const cur = registryRef.current
      const target = cur.items.find((i) => i.id === id)
      const tok = cur.tokens[id]
      if (target && tok && !force) {
        try {
          await createRemoteClient(target.baseUrl, tok).postRevokeSelf()
        } catch (error) {
          const isEnded = error instanceof ApiError && (error.status === 401 || error.kind === "revoked" || error.kind === "expired")
          if (!isEnded) {
            return { ok: false, error: "Could not revoke device on server. Retry or remove locally." }
          }
        }
      }
      setRegistry((prev) => {
        const next = removeRemoteInstance(prev, id, tok)
        saveRegistry(next)
        return next
      })
      return { ok: true }
    })
  }, [runSerialized])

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
    const clearRetry = () => { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null } }
    const scheduleRetry = (delayMs: number) => {
      if (!live || retryTimer) return
      retryTimer = setTimeout(() => {
        retryTimer = null
        if (live) setRetryTick((n) => n + 1)
      }, delayMs)
    }
    const stopAuth = (error: unknown) => {
      if (!(error instanceof ApiError)) return false
      return error.status === 401 || error.status === 403 || error.kind === "unauthorized" || error.kind === "forbidden" || error.kind === "expired" || error.kind === "revoked"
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
    const applyProbeSuccess = (snapshot: { write?: boolean }, info: Awaited<ReturnType<ApiClient["getInstance"]>> | null) => {
      if (!live || authFailed || ctrl.signal.aborted) return
      if (targetKind === "remote") {
        if (!info || info.id !== targetId) { recordFailure(new Error("Instance identity mismatch")); return }
        const savedFp = normalizeFingerprint(active.fingerprint)
        const gotFp = normalizeFingerprint(info.fingerprint)
        if (savedFp && gotFp !== savedFp) { recordFailure(new Error("Instance fingerprint mismatch")); return }
      }
      clearRetry()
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
    const handleProbeError = async (error: unknown) => {
      if (!live || authFailed) return
      if (error instanceof ApiError && error.kind === "aborted") return
      let resolved: unknown = error
      if (targetKind === "remote" && !stopAuth(error)) {
        try { await client.getSelfStatus({ signal: ctrl.signal }) }
        catch (statusErr) { if (stopAuth(statusErr)) resolved = statusErr }
      }
      if (!live || authFailed) return
      recordFailure(resolved)
      if (stopAuth(resolved)) { authFailed = true; clearRetry(); ctrl.abort() }
    }
    const runProbe = () =>
      client
        .getHealth({ signal: ctrl.signal })
        .then(() => Promise.all([
          client.getSnapshot({ signal: ctrl.signal }),
          targetKind === "remote" ? client.getInstance({ signal: ctrl.signal }) : client.getInstance({ signal: ctrl.signal }).catch(() => null),
        ]))
        .then(([snapshot, info]) => { applyProbeSuccess(snapshot, info) })
        .catch((error: unknown) => handleProbeError(error))
    void runProbe()
    const recoverLive = () => {
      clearRetry()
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
        if (event.type === "reset") { noteStreamReset(); void runProbe() }
        publishLive(event)
      },
      onPoll: () => {
        publishLive({ type: "poll" })
        if (!pollProbing && live && !authFailed) {
          pollProbing = true
          void runProbe().finally(() => { pollProbing = false })
        }
      },
      onError: (error) => { void handleProbeError(error); if (!stopAuth(error)) return },
    })
    return () => { live = false; clearRetry(); ctrl.abort() }
  }, [client, activeToken, active.id, active.baseUrl, active.kind, active.fingerprint, retryTick, updateInstance])

  const value = useMemo<InstancesValue>(
    () => ({
      instances: registry.items,
      active,
      status: active.status,
      generation,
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
    [registry.items, active, generation, client, activeToken, booted, boot.redirectPath, addOpen, switchInstance, addInstance, removeInstance, retry],
  )
  return <InstancesContext.Provider value={value}>{children}</InstancesContext.Provider>
}

export function useInstances(): InstancesValue {
  const value = useContext(InstancesContext)
  if (!value) throw new Error("useInstances must be used within InstanceProvider")
  return value
}
