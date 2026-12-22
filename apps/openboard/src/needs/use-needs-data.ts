import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { actionErrorMessage, createActionGuard } from "../board/card-model"
import { useInstances } from "../instances/context"
import { showsData } from "../instances/store"
import { aborted, errMsg, notifyRecovered, refreshShellMeta, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import { shouldKeepClickId } from "./model"
import {
  fetchMergedNeeds,
  mergeInstanceNeeds,
  mergedNeedKey,
  NEEDS_IDLE_REFRESH_MS,
  type InstanceNeedsSlice,
  type MergedNeedsResult,
} from "./merged"

export type NeedsData = {
  loading: boolean
  error: string | null
  busyKey: string | null
  actionError: string | null
  multiInstance: boolean
  slices: InstanceNeedsSlice[]
  merged: MergedNeedsResult
  refresh: () => void
  runAction: (instanceId: string, key: string, payload: Record<string, unknown>, channel?: "pause") => Promise<boolean>
  retryRejected: (instanceId: string, id: string) => Promise<void>
  dismissRejected: (instanceId: string, id: string) => Promise<void>
  cancelQueued: (instanceId: string, id: string) => Promise<void>
  actionsLocked: () => boolean
}

export function useNeedsData(): NeedsData {
  const { instances, sessionBooted: booted, clientFor, reportInstanceOk, reportInstanceError } = useInstances()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [slices, setSlices] = useState<InstanceNeedsSlice[]>([])
  const slicesRef = useRef<Map<string, InstanceNeedsSlice>>(new Map())
  const instancesRef = useRef(instances)
  instancesRef.current = instances
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  const clickIds = useRef<Map<string, string>>(new Map())
  const guard = useRef(createActionGuard())
  const epochRef = useRef(0)
  const refresh = useCallback(() => { void loadRef.current?.() }, [])

  const instanceSig = useMemo(
    () => instances.map((i) => `${i.id}:${i.baseUrl}:${i.ended ?? ""}:${i.scope}:${i.allowHttpDecisions ? 1 : 0}`).join("|"),
    [instances],
  )

  useEffect(() => {
    if (!booted) return
    epochRef.current += 1
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const publish = (slice: InstanceNeedsSlice) => {
      if (!live) return
      slicesRef.current.set(slice.instance.id, slice)
      const ordered = instancesRef.current.map((inst) =>
        slicesRef.current.get(inst.id) ?? { instance: inst, writeMode: false, items: [], queued: [], refused: [], settled: null, suggestions: null, error: null },
      )
      setSlices(ordered)
      const included = ordered.filter((row) => showsData(row.instance.status))
      setError(included.length === 1 ? included[0]!.error : null)
      setLoading(false)
    }
    const load = (asRecovery = false) => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      return fetchMergedNeeds({
        instances: instancesRef.current,
        clientFor,
        signal: request.signal,
        previousSlices: slicesRef.current,
        onInstanceOk: reportInstanceOk,
        onInstanceError: reportInstanceError,
        onSlice: (slice) => { if (live && id === reqId) publish(slice) },
      }).then((nextSlices) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        const cache = new Map<string, InstanceNeedsSlice>()
        for (const slice of nextSlices) cache.set(slice.instance.id, slice)
        slicesRef.current = cache
        setSlices(nextSlices)
        const included = nextSlices.filter((slice) => showsData(slice.instance.status))
        setError(included.length === 1 ? included[0]!.error : null)
        setLoading(false)
        notifyRecovered(jobIdRef.current)
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || aborted(reason)) { staleRecovery(asRecovery, reason); return }
        setError(errMsg(reason))
        setLoading(false)
        if (asRecovery) throw reason
      })
    }
    loadRef.current = load
    void load()
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
    }
  }, [booted, clientFor, instanceSig, reportInstanceOk, reportInstanceError])

  useEffect(() => {
    const off = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "reset" || event.type === "inbox" || event.type === "poll") void loadRef.current?.()
    })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    const tick = setInterval(() => { void loadRef.current?.() }, NEEDS_IDLE_REFRESH_MS)
    return () => { off(); job.stop(); clearInterval(tick) }
  }, [])

  const run = useCallback(async (instanceId: string, key: string, work: () => Promise<unknown>): Promise<boolean> => {
    const composite = mergedNeedKey(instanceId, key)
    const started = guard.current.start(composite)
    if (!started) return false
    const epoch = epochRef.current
    setBusyKey(composite)
    setActionError(null)
    try {
      const result = await work()
      if (epochRef.current !== epoch) return false
      if (result && typeof result === "object" && "status" in result) {
        const failed = actionErrorMessage(result as { status: number; sentence?: string; outcome: string })
        if (failed) {
          setActionError(failed)
          return false
        }
      }
      loadRef.current?.()
      refreshShellMeta()
      return true
    } catch (reason) {
      if (epochRef.current === epoch && !aborted(reason)) {
        reportInstanceError(instanceId, reason)
        setActionError(errMsg(reason))
      }
      return false
    } finally {
      guard.current.finish(started, composite)
      setBusyKey((current) => current === composite ? null : current)
    }
  }, [reportInstanceError])

  const resolveClient = useCallback(async (instanceId: string) => {
    try {
      const target = await clientFor(instanceId)
      if (!target) setActionError("Instance is not connected.")
      return target
    } catch (reason) {
      if (!aborted(reason)) {
        reportInstanceError(instanceId, reason)
        setActionError(errMsg(reason))
      }
      return null
    }
  }, [clientFor, reportInstanceError])

  const runAction = useCallback(async (instanceId: string, key: string, payload: Record<string, unknown>, channel?: "pause") => {
    const targetClient = await resolveClient(instanceId)
    if (!targetClient) return false
    if (channel === "pause") {
      return run(instanceId, key, async () => {
        const pause = await targetClient.postSettingsPause({ paused: false })
        const settings = await targetClient.getSettings()
        const record = settings && typeof settings === "object" ? settings as { path?: string; version?: string; values?: Record<string, unknown> } : null
        if (record?.values?.["runner.enabled"] !== false) return pause
        await targetClient.putSettings({
          files: { [record.path ?? ""]: record.version ?? "" },
          changes: [{ key: "runner.enabled", value: true }],
        })
        return pause
      })
    }
    const action = typeof payload.action === "string" ? payload.action : ""
    const idempotent = action === "approve" || action === "reject" || action === "choose"
    const clickKey = mergedNeedKey(instanceId, key)
    return run(instanceId, key, async () => {
      const epoch = epochRef.current
      let body = payload
      if (idempotent) {
        const given = typeof payload.clickId === "string" && payload.clickId ? payload.clickId : ""
        const clickId = given || clickIds.current.get(clickKey) || (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)
        clickIds.current.set(clickKey, clickId)
        if (!given) body = { ...payload, clickId }
      }
      try {
        const result = await targetClient.postAction(body)
        if (epochRef.current === epoch && idempotent && !shouldKeepClickId(result.status)) clickIds.current.delete(clickKey)
        return result
      } catch (error) {
        if (epochRef.current === epoch && idempotent && !shouldKeepClickId(error)) clickIds.current.delete(clickKey)
        throw error
      }
    })
  }, [resolveClient, run])

  const retryRejected = useCallback(async (instanceId: string, id: string) => {
    const targetClient = await resolveClient(instanceId)
    if (!targetClient) return
    await run(instanceId, `retry:${id}`, () => targetClient.retryRejected(id))
  }, [resolveClient, run])

  const dismissRejected = useCallback(async (instanceId: string, id: string) => {
    const targetClient = await resolveClient(instanceId)
    if (!targetClient) return
    await run(instanceId, `dismiss:${id}`, () => targetClient.dismissRejected(id))
  }, [resolveClient, run])

  const cancelQueued = useCallback(async (instanceId: string, id: string) => {
    const targetClient = await resolveClient(instanceId)
    if (!targetClient) return
    await run(instanceId, `cancel:${id}`, () => targetClient.cancelQueued(id))
  }, [resolveClient, run])

  const syncedSlices = useMemo(() => {
    const byId = new Map(slices.map((s) => [s.instance.id, s]))
    return instances.map((instance) => {
      const existing = byId.get(instance.id)
      return existing
        ? { ...existing, instance }
        : { instance, writeMode: false, items: [], queued: [], refused: [], settled: null, suggestions: null, error: null }
    })
  }, [instances, slices])

  const merged = useMemo(() => mergeInstanceNeeds(syncedSlices), [syncedSlices])

  return {
    loading,
    error,
    busyKey,
    actionError,
    multiInstance: instances.filter((i) => showsData(i.status)).length > 1,
    slices: syncedSlices,
    merged,
    refresh,
    runAction,
    retryRejected,
    dismissRejected,
    cancelQueued,
    actionsLocked: () => guard.current.locked(),
  }
}
