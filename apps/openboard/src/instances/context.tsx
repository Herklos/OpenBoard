import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ApiError, subscribeLive, type ApiClient } from "@openboard/api"
import { bootWebSession, subscribeSessionToken, type WebBoot } from "../auth/hash-boot"
import { setRailStorage } from "../team/rail-pref"
import { isNative, platformStorage, tokenStorage } from "./kv-storage"
import { normalizeFingerprint } from "./pairing"
import { applyInstanceProbe, applyRemoteFailure, identityMatches, isAuthStop, isEndedError, isMissingEndpointError, verifyRemoteIdentity } from "./probe-helpers"
import { useInstanceAccess, type InstanceAccess } from "./use-instance-access"
import { noteRecoveryToken, noteStreamReset, noteShellWrite, publishLive } from "./recovery"
import { addRemoteInstance, createRegistry, loadRegistry, reconcileSharedRemotes, REGISTRY_STORAGE_KEY, forNative, removeRemoteInstance, saveActiveInstanceId, saveRegistry, setRegistryStorage, setTokenStorage, switchActiveInstance, type InstanceRegistry } from "./registry"
import { APP_VERSION, createLocalClient, createProbeClient, createRemoteClient, createUnverifiedClient, mapStatusFromError, nextTryMs, onFailure, stateOf, type BoardInstance, type InstanceMeta, type InstanceStatus } from "./store"

export type InstancesValue = {
  instances: BoardInstance[]
  active: BoardInstance
  status: InstanceStatus
  generation: number
  client: ApiClient
  token: string
  tokens: Record<string, string>
  booted: boolean
  sessionBooted: boolean
  redirectPath: string | null
  addOpen: boolean
  setAddOpen: (open: boolean) => void
  switchInstance: (id: string) => void
  addInstance: (meta: InstanceMeta, token: string, force?: boolean) => Promise<{ ok: boolean; error?: string; warning?: string }>
  removeInstance: (id: string, force?: boolean, expectedToken?: string) => Promise<{ ok: boolean; error?: string; failedToken?: string }>
  retry: () => void
} & InstanceAccess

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
  const [verifiedConnKey, setVerifiedConnKey] = useState<string | null>(null)
  const localVersionRef = useRef(APP_VERSION)
  const registryRef = useRef(registry)
  const opQueueRef = useRef<Promise<unknown>>(Promise.resolve())

  const runSerialized = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = opQueueRef.current.catch(() => undefined).then(fn)
    opQueueRef.current = next
    return next
  }, [])

  const commitRegistry = useCallback((updater: (cur: InstanceRegistry) => InstanceRegistry, persistOpts?: Parameters<typeof saveRegistry>[3]): InstanceRegistry => {
    const next = forNative(updater(registryRef.current), isNative)
    if (persistOpts) saveRegistry(next, undefined, undefined, persistOpts)
    registryRef.current = next
    setRegistry(next)
    return next
  }, [])

  useLayoutEffect(() => {
    const next = bootWebSession()
    setBoot(next)
    setBooted(true)
    const loaded = forNative(loadRegistry(""), isNative)
    if (!isNative && !next.token) {
      loaded.items = loaded.items.map((item) => item.id === "local" ? { ...item, status: "expired", error: "This link has expired" } : item)
    }
    registryRef.current = loaded
    setRegistry(loaded)
  }, [])

  useEffect(() => {
    if (typeof window?.addEventListener !== "function") return
    const onStorage = (e: StorageEvent) => {
      if (e.key === REGISTRY_STORAGE_KEY) commitRegistry((prev) => reconcileSharedRemotes(prev))
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [])

  const active = useMemo(
    () => registry.items.find((i) => i.id === registry.activeId) ?? registry.items[0]!,
    [registry],
  )
  const activeToken = active.kind === "local" ? boot.token : (registry.tokens[active.id] ?? "")
  const terminal = active.status === "revoked" || active.status === "expired"
  const connKey = `${active.id}:${active.baseUrl}:${activeToken}:${terminal ? "end" : "ok"}`
  const activationKey = `${connKey}#${generation}`
  const prevConnRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!booted) return
    if (prevConnRef.current === null) { prevConnRef.current = connKey; return }
    if (prevConnRef.current !== connKey) {
      prevConnRef.current = connKey
      noteShellWrite(false)
      noteRecoveryToken("")
      setVerifiedConnKey(null)
      setGeneration((g) => g + 1)
    }
  }, [booted, connKey])

  const remoteVerified = active.kind === "local" || verifiedConnKey === activationKey
  const effectiveToken = remoteVerified ? activeToken : ""
  const effectiveBooted = booted && remoteVerified
  const client = useMemo(
    () => active.kind === "local" ? createLocalClient("", activeToken) : remoteVerified ? createRemoteClient(active.baseUrl, activeToken) : createUnverifiedClient(active.baseUrl),
    [active.kind, active.baseUrl, activeToken, remoteVerified],
  )

  const updateInstance = useCallback((targetId: string, patch: Partial<BoardInstance>, persist = false) => {
    commitRegistry((prev) => ({ ...prev, items: prev.items.map((item) => item.id === targetId ? { ...item, ...patch } : item) }), persist ? { upsertId: targetId } : undefined)
  }, [commitRegistry])

  const invalidateConnection = useCallback((id: string) => {
    if (registryRef.current.activeId !== id) return
    noteRecoveryToken("")
    setVerifiedConnKey(null)
    setGeneration((g) => g + 1)
  }, [])
  const access = useInstanceAccess({ registryRef, bootToken: boot.token, versionRef: localVersionRef, commitRegistry, updateInstance, invalidateConnection })
  const switchInstance = useCallback((id: string) => {
    setVerifiedConnKey(null)
    noteRecoveryToken("")
    const next = commitRegistry((prev) => switchActiveInstance(prev, id))
    saveActiveInstanceId(next.activeId)
  }, [commitRegistry])

  const addInstance = useCallback((meta: InstanceMeta, token: string, force = false): Promise<{ ok: boolean; error?: string; warning?: string }> => {
    if (!meta.id || meta.id === "local" || !token) return Promise.resolve({ ok: false, error: "Invalid instance response." })
    return runSerialized(async () => {
      const cur = registryRef.current
      const existing = cur.items.find((i) => i.id === meta.id)
      const oldToken = cur.tokens[meta.id]
      if (existing) {
        const oldFp = normalizeFingerprint(existing.fingerprint), newFp = normalizeFingerprint(meta.fingerprint)
        if (oldFp && newFp && oldFp !== newFp) {
          try { await createProbeClient(meta.baseUrl, token).postRevokeSelf() } catch { /* best-effort */ }
          return { ok: false, error: "Board fingerprint does not match the saved instance." }
        }
      }
      try { commitRegistry((prev) => addRemoteInstance(prev, meta, token), { upsertId: meta.id, strictTokens: true }) }
      catch {
        try { await createProbeClient(meta.baseUrl, token).postRevokeSelf() } catch { /* best-effort */ }
        return { ok: false, error: "Could not securely store device credential." }
      }
      let warning: string | undefined
      if (existing && oldToken && oldToken !== token && !force) {
        const oldOk = await verifyRemoteIdentity(existing.baseUrl, existing.id, normalizeFingerprint(existing.fingerprint)).catch(() => false)
        if (!oldOk) warning = "Paired new device, but could not verify the previous endpoint to revoke the old credential."
        else {
          try { await createProbeClient(existing.baseUrl, oldToken).postRevokeSelf() }
          catch (err) { if (!isEndedError(err)) warning = "Paired new device, but could not revoke the previous device credential on the server." }
        }
        if (warning) updateInstance(meta.id, { error: warning })
      }
      return warning ? { ok: true, warning } : { ok: true }
    })
  }, [commitRegistry, runSerialized, updateInstance])

  const removeInstance = useCallback((id: string, force = false, expectedToken?: string): Promise<{ ok: boolean; error?: string; failedToken?: string }> => {
    if (id === "local") return Promise.resolve({ ok: false, error: "Cannot remove local board." })
    return runSerialized(async () => {
      const cur = registryRef.current
      const target = cur.items.find((i) => i.id === id)
      const tok = cur.tokens[id] ?? ""
      if (force && expectedToken !== undefined && tok !== expectedToken) {
        return { ok: false, error: "Board credential changed. Try removing again." }
      }
      if (target && !force) {
        if (!tok) {
          return { ok: false, error: "No active session credential for this board. Confirm local-only removal to forget it here.", failedToken: "" }
        }
        const idOk = await verifyRemoteIdentity(target.baseUrl, target.id, normalizeFingerprint(target.fingerprint)).catch(() => false)
        if (!idOk) return { ok: false, error: "Could not verify board identity before revoking device. Confirm local-only removal to forget it here.", failedToken: tok }
        try { await createProbeClient(target.baseUrl, tok).postRevokeSelf() }
        catch (error) { if (!isEndedError(error)) return { ok: false, error: "Could not revoke device on server. Retry or remove locally.", failedToken: tok } }
      }
      commitRegistry((prev) => removeRemoteInstance(prev, id, expectedToken ?? tok), { removeId: id })
      return { ok: true }
    })
  }, [commitRegistry, runSerialized])

  const retry = useCallback(() => {
    updateInstance(active.id, { status: "connecting", misses: 0, error: undefined })
    setRetryTick((n) => n + 1)
  }, [active.id, updateInstance])

  useEffect(() => subscribeSessionToken((token) => {
    setBoot((prev) => prev.token === token ? prev : { ...prev, token })
    commitRegistry((prev) => ({ ...prev, items: prev.items.map((item) => item.id === "local" && item.status !== "connected" ? { ...item, status: "connecting", error: undefined } : item) }))
  }), [])

  useEffect(() => {
    if (!booted) return
    const targetId = active.id
    const targetKind = active.kind
    const expectedFp = normalizeFingerprint(active.fingerprint)
    const probeKey = activationKey
    const authedProbe = createProbeClient(active.baseUrl, activeToken)
    noteRecoveryToken(targetKind === "local" ? activeToken : (verifiedConnKey === probeKey ? activeToken : ""))
    if (!activeToken) {
      updateInstance(targetId, { status: "expired", error: targetKind !== "local" ? undefined : isNative ? "Pair a board to get started" : "This link has expired" })
      return
    }
    if (targetKind === "remote" && active.ended) {
      updateInstance(targetId, { status: active.ended })
      return
    }
    const ctrl = new AbortController()
    let live = true
    let authFailed = false
    let verified = targetKind === "local"
    let identityOk = targetKind === "local"
    let selfAccess: InstanceMeta["scope"] | undefined
    let nextIdentityAfter = 0
    let streamStarted = false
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
    const stopAuth = isAuthStop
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
      let changedEnded = false
      const nextReg = commitRegistry((prev) => { const r = applyRemoteFailure(prev, targetId, error, localVersionRef.current); changedEnded = r.changedEnded; return r.next })
      if (changedEnded) saveRegistry(nextReg, undefined, undefined, { skipShared: true })
      if (!stopAuth(error) && nextDelay !== null) scheduleRetry(nextDelay)
    }
    const startLiveStream = () => {
      if (streamStarted || !live || authFailed || ctrl.signal.aborted) return
      streamStarted = true
      void subscribeLive({
        baseUrl: active.baseUrl,
        token: activeToken,
        signal: ctrl.signal,
        onEvent: (event) => {
          if (!verified) return
          recoverLive()
          if (event.type === "reset") { noteStreamReset(); void runProbe() }
          publishLive(event)
        },
        onPoll: () => {
          if (!verified) return
          publishLive({ type: "poll" })
          if (!pollProbing && live && !authFailed) {
            pollProbing = true
            void runProbe().finally(() => { pollProbing = false })
          }
        },
        onError: (error) => { void handleProbeError(error); if (!stopAuth(error)) return },
      })
    }
    const applyProbeSuccess = (snapshot: { write?: boolean }, info: Awaited<ReturnType<ApiClient["getInstance"]>> | null) => {
      if (!live || authFailed || ctrl.signal.aborted) return
      if (targetKind === "remote") {
        if (!identityMatches(info, targetId, expectedFp)) {
          verified = false; authFailed = true; clearRetry(); ctrl.abort(); setVerifiedConnKey((k) => k === probeKey ? null : k); apply("unreachable", "Instance identity mismatch"); return
        }
        verified = true
        noteRecoveryToken(activeToken)
        setVerifiedConnKey(probeKey)
      }
      clearRetry()
      const recovered = localMisses > 0 || retryTick > 0
      localMisses = 0
      noteShellWrite(snapshot.write === true)
      if (recovered) publishLive({ type: "poll" })
      if (targetKind === "local" && info?.version) localVersionRef.current = info.version
      commitRegistry((prev) => applyInstanceProbe(prev, targetId, targetKind, info, localVersionRef.current, selfAccess), targetKind === "remote" ? { upsertId: targetId, onlyIfPresent: true } : undefined)
      startLiveStream()
    }
    const handleProbeError = async (error: unknown) => {
      if (!live || authFailed) return
      if (error instanceof ApiError && error.kind === "aborted") return
      let resolved: unknown = error
      if (targetKind === "remote" && identityOk && !stopAuth(error)) {
        try { await authedProbe.getSelfStatus({ signal: ctrl.signal }) }
        catch (statusErr) { if (stopAuth(statusErr)) resolved = statusErr }
      }
      if (!live || authFailed) return
      recordFailure(resolved)
      if (stopAuth(resolved)) { authFailed = true; verified = false; setVerifiedConnKey((k) => k === probeKey ? null : k); clearRetry(); ctrl.abort() }
    }
    const runProbe = async () => {
      try {
        if (targetKind === "remote") {
          if (!identityOk || Date.now() >= nextIdentityAfter) {
            try {
              if (!(await verifyRemoteIdentity(active.baseUrl, targetId, expectedFp, ctrl.signal))) {
                identityOk = false; verified = false; authFailed = true; clearRetry(); ctrl.abort(); noteRecoveryToken(""); setVerifiedConnKey((k) => k === probeKey ? null : k); apply("unreachable", "Instance identity mismatch"); return
              }
              identityOk = true; nextIdentityAfter = Date.now() + 60_000
            } catch (idErr) {
              if (identityOk && idErr instanceof ApiError && idErr.status === 429) nextIdentityAfter = Date.now() + 60_000
              else if (isMissingEndpointError(idErr)) {
                identityOk = false; verified = false; clearRetry(); noteRecoveryToken(""); setVerifiedConnKey((k) => k === probeKey ? null : k); apply("version_mismatch", "Board needs an update to connect"); return
              } else {
                if (!(idErr instanceof ApiError && idErr.kind === "aborted")) {
                  identityOk = false; verified = false; noteRecoveryToken(""); setVerifiedConnKey((k) => k === probeKey ? null : k)
                }
                throw idErr instanceof ApiError && idErr.kind === "aborted" ? idErr : new ApiError("network", true, idErr instanceof Error ? idErr.message : "Identity check failed")
              }
            }
          }
          if (!verified) {
            try {
              const st = await authedProbe.getSelfStatus({ signal: ctrl.signal })
              selfAccess = st.access
            } catch (stErr) {
              if (isMissingEndpointError(stErr)) {
                verified = false; clearRetry(); noteRecoveryToken(""); setVerifiedConnKey((k) => k === probeKey ? null : k); apply("version_mismatch", "Board needs an update to connect"); return
              }
              throw stErr
            }
          }
          await authedProbe.getHealth({ signal: ctrl.signal })
          const info = await authedProbe.getInstance({ signal: ctrl.signal })
          if (!identityMatches(info, targetId, expectedFp)) { applyProbeSuccess({}, info); return }
          applyProbeSuccess(await authedProbe.getSnapshot({ signal: ctrl.signal }), info)
          return
        }
        await authedProbe.getHealth({ signal: ctrl.signal })
        const [snapshot, info] = await Promise.all([
          authedProbe.getSnapshot({ signal: ctrl.signal }),
          authedProbe.getInstance({ signal: ctrl.signal }).catch(() => null),
        ])
        applyProbeSuccess(snapshot, info)
      } catch (error: unknown) {
        await handleProbeError(error)
      }
    }
    void runProbe()
    if (targetKind === "local") startLiveStream()
    const recoverLive = () => {
      if (!verified) return
      clearRetry()
      localMisses = 0
      commitRegistry((prev) => {
        const cur = prev.items.find((i) => i.id === targetId)
        if (!cur || (cur.status !== "reconnecting" && cur.status !== "unreachable")) return prev
        const healed: InstanceMeta = { ...cur, misses: 0 }
        const nextStatus = cur.kind === "local" ? "connected" : stateOf(healed, localVersionRef.current)
        return { ...prev, items: prev.items.map((item) => item.id === targetId ? { ...healed, status: nextStatus, error: undefined } : item) }
      })
    }
    return () => { live = false; clearRetry(); ctrl.abort() }
  }, [booted, activationKey, activeToken, active.id, active.baseUrl, active.kind, active.fingerprint, retryTick, updateInstance])

  const value = useMemo<InstancesValue>(() => ({
    instances: registry.items, active, status: active.status, generation, client, token: effectiveToken,
    tokens: { ...registry.tokens, ...(boot.token ? { local: boot.token } : {}) },
    booted: effectiveBooted, sessionBooted: booted, redirectPath: boot.redirectPath, addOpen, setAddOpen,
    switchInstance, addInstance, removeInstance, retry, ...access,
  }), [registry.items, active, generation, client, effectiveToken, registry.tokens, boot.token, effectiveBooted, boot.redirectPath, addOpen, switchInstance, addInstance, removeInstance, retry, booted, access])
  return <InstancesContext.Provider value={value}>{children}</InstancesContext.Provider>
}

export function useInstances(): InstancesValue {
  const value = useContext(InstancesContext)
  if (!value) throw new Error("useInstances must be used within InstanceProvider")
  return value
}
