import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { actionErrorMessage, createActionGuard } from "../board/card-model"
import { useInstances } from "../instances/context"
import { showsData, type BoardInstance } from "../instances/store"
import { aborted, errMsg, notifyRecovered, refreshShellMeta, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import { shouldKeepClickId } from "./model"
import {
  fetchMergedNeeds,
  mergeInstanceNeeds,
  mergedNeedKey,
  NEEDS_IDLE_REFRESH_MS,
  syncNeedsSlice,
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
  const { instances, active, sessionBooted: booted, clientFor, reportInstanceOk, reportInstanceError, tokens } = useInstances()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [slices, setSlices] = useState<InstanceNeedsSlice[]>([])
  const slicesRef = useRef<Map<string, InstanceNeedsSlice>>(new Map())
  const instancesRef = useRef(instances)
  instancesRef.current = instances
  const activeIdRef = useRef(active.id)
  activeIdRef.current = active.id
  const tokensRef = useRef(tokens)
  tokensRef.current = tokens
  const loadAllRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const loadOneRef = useRef<((instance: BoardInstance, asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const boardCtl = useRef(new Map<string, AbortController>())
  const boardReq = useRef(new Map<string, number>())
  const jobIdRef = useRef(0)
  const clickIds = useRef<Map<string, string>>(new Map())
  const guard = useRef(createActionGuard())
  const epochRef = useRef(0)
  const refresh = useCallback(() => { void loadAllRef.current?.() }, [])

  const instanceSig = useMemo(
    () => instances.map((i) => `${i.id}:${i.baseUrl}:${i.ended ?? ""}:${i.scope}:${i.allowHttpDecisions ? 1 : 0}:${tokens[i.id] ?? ""}`).join("|"),
    [instances, tokens],
  )

  useEffect(() => {
    if (!booted) return
    epochRef.current += 1
    let live = true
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
    const tokenFor = (id: string) => tokensRef.current[id]
    const loadOne = (instance: BoardInstance, asRecovery = false) => {
      const id = instance.id
      const req = (boardReq.current.get(id) ?? 0) + 1
      boardReq.current.set(id, req)
      boardCtl.current.get(id)?.abort()
      const request = new AbortController()
      boardCtl.current.set(id, request)
      return fetchMergedNeeds({
        instances: [instance],
        clientFor,
        signal: request.signal,
        previousSlices: slicesRef.current,
        tokenFor,
        onInstanceOk: reportInstanceOk,
        onInstanceError: reportInstanceError,
        onSlice: (slice) => { if (live && boardReq.current.get(id) === req) publish(slice) },
      }).then((nextSlices) => {
        if (!live || boardReq.current.get(id) !== req) { staleRecovery(asRecovery); return }
        const slice = nextSlices[0]
        if (slice) {
          slicesRef.current.set(slice.instance.id, slice)
          publish(slice)
        }
        if (!asRecovery) notifyRecovered(jobIdRef.current)
      }).catch((reason: unknown) => {
        if (!live || boardReq.current.get(id) !== req || aborted(reason)) { staleRecovery(asRecovery, reason); return }
        setError(errMsg(reason))
        setLoading(false)
        if (asRecovery) throw reason
      })
    }
    const loadAll = (asRecovery = false) =>
      Promise.all(instancesRef.current.map((inst) => loadOne(inst, asRecovery))).then(() => {
        if (live && asRecovery) notifyRecovered(jobIdRef.current)
      })
    loadOneRef.current = loadOne
    loadAllRef.current = loadAll
    void loadAll()
    return () => {
      live = false
      loadOneRef.current = null
      loadAllRef.current = null
      for (const ctl of boardCtl.current.values()) ctl.abort()
      boardCtl.current.clear()
    }
  }, [booted, clientFor, instanceSig, reportInstanceOk, reportInstanceError])

  useEffect(() => {
    const off = subscribeBoardLive((event) => {
      if (event.type !== "changed" && event.type !== "reset" && event.type !== "inbox" && event.type !== "poll") return
      const inst = instancesRef.current.find((row) => row.id === activeIdRef.current)
      if (inst) void loadOneRef.current?.(inst)
    })
    const job = registerRecoveryJob(() => loadAllRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    const tick = setInterval(() => { void loadAllRef.current?.() }, NEEDS_IDLE_REFRESH_MS)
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
      loadAllRef.current?.()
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

  const syncedSlices = useMemo(
    () => instances.map((instance) => syncNeedsSlice(instance, slices.find((s) => s.instance.id === instance.id))),
    [instances, slices],
  )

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
