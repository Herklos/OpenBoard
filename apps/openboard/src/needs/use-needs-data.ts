import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ApiError } from "@openboard/api"
import { actionErrorMessage, createActionGuard } from "../board/card-model"
import { useInstances } from "../instances/context"
import { canDecide, showsData, type BoardInstance } from "../instances/store"
import { aborted, errMsg, notifyRecovered, refreshShellMeta, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import { shouldKeepClickId } from "./model"
import {
  fetchMergedNeeds,
  includedBoardsPending,
  mergeInstanceNeeds,
  mergedNeedKey,
  NEEDS_IDLE_REFRESH_MS,
  resolveReadOnlyReason,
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
  decideModeOf: (instanceId: string) => boolean
}

const boardKey = (instance: BoardInstance, token: string) =>
  `${instance.id}:${instance.baseUrl}:${instance.ended ?? ""}:${token}`

export function useNeedsData(): NeedsData {
  const { instances, active, sessionBooted: booted, activeVerified, clientFor, reportInstanceOk, reportInstanceError, tokens, generation } = useInstances()
  const [dataGen, setDataGen] = useState(-1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [slices, setSlices] = useState<InstanceNeedsSlice[]>([])
  const slicesRef = useRef<Map<string, InstanceNeedsSlice>>(new Map())
  const readyRef = useRef(new Set<string>())
  const instancesRef = useRef(instances)
  instancesRef.current = instances
  const activeIdRef = useRef(active.id)
  activeIdRef.current = active.id
  const activeVerifiedRef = useRef(activeVerified)
  activeVerifiedRef.current = activeVerified
  const tokensRef = useRef(tokens)
  tokensRef.current = tokens
  const loadAllRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const loadOneRef = useRef<((instance: BoardInstance, asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const boardCtl = useRef(new Map<string, AbortController>())
  const boardReq = useRef(new Map<string, number>())
  const boardKeys = useRef(new Map<string, string>())
  const jobIdRef = useRef(0)
  const clickIds = useRef<Map<string, string>>(new Map())
  const guard = useRef(createActionGuard())
  const epochRef = useRef(0)
  const liveRef = useRef(false)
  const genRef = useRef(generation)
  const dataGenRef = useRef(dataGen)
  genRef.current = generation
  dataGenRef.current = dataGen
  const refresh = useCallback(() => { void loadAllRef.current?.() }, [])
  const activeWritesReady = useCallback((instanceId: string) => {
    if (instanceId !== activeIdRef.current) return true
    const board = instancesRef.current.find((row) => row.id === instanceId)
    return !board || board.kind === "local" || activeVerifiedRef.current
  }, [])

  const instanceSig = useMemo(
    () => instances.map((i) => boardKey(i, tokens[i.id] ?? "")).join("|"),
    [instances, tokens],
  )

  useEffect(() => {
    epochRef.current += 1
    clickIds.current.clear()
    setBusyKey(null)
    setActionError(null)
    setError(null)
    setSlices([])
    slicesRef.current.clear()
    readyRef.current.clear()
    setDataGen(-1)
    if (!booted) { loadOneRef.current = null; loadAllRef.current = null; setLoading(false); return }
    setLoading(true)
    liveRef.current = true
    const publish = (slice: InstanceNeedsSlice) => {
      if (!liveRef.current) return
      slicesRef.current.set(slice.instance.id, slice)
      readyRef.current.add(slice.instance.id)
      const ordered = instancesRef.current.map((inst) =>
        slicesRef.current.get(inst.id) ?? { instance: inst, writeMode: false, items: [], queued: [], refused: [], settled: null, suggestions: null, error: null },
      )
      setSlices(ordered)
      const included = instancesRef.current.filter((inst) => showsData(inst.status))
      setError(included.length === 1 ? (slicesRef.current.get(included[0]!.id)?.error ?? null) : null)
      setLoading(includedBoardsPending(included.map((inst) => inst.id), readyRef.current))
      setDataGen(generation)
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
        onSlice: (slice) => { if (liveRef.current && boardReq.current.get(id) === req) publish(slice) },
      }).then((nextSlices) => {
        if (!liveRef.current || boardReq.current.get(id) !== req) { staleRecovery(asRecovery); return }
        const slice = nextSlices[0]
        if (slice) {
          slicesRef.current.set(slice.instance.id, slice)
          publish(slice)
        }
        if (slice?.error) {
          if (id === activeIdRef.current && asRecovery) throw Object.assign(new Error(slice.error), { kind: "needs_refresh" })
          return
        }
        if (id === activeIdRef.current) notifyRecovered(jobIdRef.current)
      }).catch((reason: unknown) => {
        if (!liveRef.current || boardReq.current.get(id) !== req || aborted(reason)) { staleRecovery(asRecovery, reason); return }
        setError(errMsg(reason))
        setLoading(false)
        setDataGen(generation)
        if (asRecovery) throw reason
      })
    }
    const loadAll = (asRecovery = false) => {
      const list = instancesRef.current
      const loads = list.map((inst) => loadOne(inst, asRecovery))
      if (!asRecovery) return Promise.all(loads)
      const activeLoad = loads[list.findIndex((inst) => inst.id === activeIdRef.current)] ?? Promise.resolve()
      void Promise.all(loads.map((p) => p.catch(() => undefined)))
      return activeLoad.then(() => {
        if (liveRef.current) notifyRecovered(jobIdRef.current)
      })
    }
    loadOneRef.current = loadOne
    loadAllRef.current = loadAll
    boardKeys.current = new Map(instancesRef.current.map((inst) => [inst.id, boardKey(inst, tokensRef.current[inst.id] ?? "")]))
    void loadAll()
    return () => {
      liveRef.current = false
      loadOneRef.current = null
      loadAllRef.current = null
      for (const ctl of boardCtl.current.values()) ctl.abort()
      boardCtl.current.clear()
      boardKeys.current.clear()
    }
  }, [booted, clientFor, reportInstanceOk, reportInstanceError, generation])

  useEffect(() => {
    if (!booted || !loadOneRef.current) return
    const prev = boardKeys.current
    const next = new Map(instances.map((inst) => [inst.id, boardKey(inst, tokens[inst.id] ?? "")]))
    for (const id of prev.keys()) {
      if (next.has(id)) continue
      boardCtl.current.get(id)?.abort()
      boardCtl.current.delete(id)
      boardReq.current.delete(id)
      slicesRef.current.delete(id)
      readyRef.current.delete(id)
    }
    boardKeys.current = next
    for (const inst of instances) {
      const key = next.get(inst.id)!
      if (prev.get(inst.id) === key) continue
      epochRef.current += 1
      readyRef.current.delete(inst.id)
      if (showsData(inst.status)) setLoading(true)
      void loadOneRef.current(inst)
    }
  }, [booted, instanceSig, instances, tokens])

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

  const run = useCallback(async (instanceId: string, key: string, work: () => Promise<unknown>, expectedToken?: string): Promise<boolean> => {
    const composite = mergedNeedKey(instanceId, key)
    const started = guard.current.start(composite)
    if (!started) return false
    const epoch = epochRef.current
    setBusyKey(composite)
    setActionError(null)
    try {
      const result = await work()
      if (result && typeof result === "object" && "status" in result) {
        const action = result as { status: number; sentence?: string; outcome: string; code?: string }
        const failed = actionErrorMessage(action)
        if (failed) {
          const kind = action.code === "expired" || action.outcome === "expired" ? "expired"
            : action.code === "revoked" || action.outcome === "revoked" ? "revoked" : null
          if (action.status === 401 && kind) reportInstanceError(instanceId, new ApiError(kind, false, failed, 401), expectedToken)
          if (epochRef.current !== epoch) return false
          setActionError(failed)
          return false
        }
      }
      if (epochRef.current !== epoch) return false
      const source = instancesRef.current.find((row) => row.id === instanceId)
      if (source) await loadOneRef.current?.(source)
      else await loadAllRef.current?.()
      if (epochRef.current !== epoch) return false
      refreshShellMeta()
      return true
    } catch (reason) {
      if (aborted(reason)) return false
      const authStop = reason instanceof ApiError && (reason.kind === "revoked" || reason.kind === "expired")
      if (authStop || epochRef.current === epoch) {
        reportInstanceError(instanceId, reason, expectedToken)
        if (epochRef.current === epoch) setActionError(errMsg(reason))
      }
      return false
    } finally {
      guard.current.finish(started, composite)
      setBusyKey((current) => current === composite ? null : current)
    }
  }, [reportInstanceError])

  const decideModeOf = useCallback((instanceId: string) => {
    const instance = instancesRef.current.find((row) => row.id === instanceId)
    if (!instance) return false
    if (!activeWritesReady(instanceId)) return false
    const slice = syncNeedsSlice(instance, slicesRef.current.get(instanceId))
    const board = slice.instance
    const readOnlyReason = resolveReadOnlyReason(board, board.kind === "local" && slice.writeMode)
    if (readOnlyReason) return false
    if (board.kind === "local") return slice.writeMode
    return canDecide(board.status)
  }, [activeWritesReady])

  const resolveClient = useCallback(async (instanceId: string) => {
    const expectedToken = tokensRef.current[instanceId] ?? ""
    try {
      const target = await clientFor(instanceId)
      if (!target) setActionError("Instance is not connected.")
      return target ? { client: target, token: expectedToken } : null
    } catch (reason) {
      if (!aborted(reason)) {
        reportInstanceError(instanceId, reason, expectedToken)
        setActionError(errMsg(reason))
      }
      return null
    }
  }, [clientFor, reportInstanceError])

  const runAction = useCallback(async (instanceId: string, key: string, payload: Record<string, unknown>, channel?: "pause") => {
    if (dataGenRef.current !== genRef.current) return Promise.resolve(false)
    if (!activeWritesReady(instanceId)) return false
    const resolved = await resolveClient(instanceId)
    if (!resolved || !activeWritesReady(instanceId)) return false
    const { client: targetClient, token: expectedToken } = resolved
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
      }, expectedToken)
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
    }, expectedToken)
  }, [activeWritesReady, resolveClient, run])

  const retryRejected = useCallback(async (instanceId: string, id: string) => {
    if (!activeWritesReady(instanceId)) return
    const resolved = await resolveClient(instanceId)
    if (!resolved || !activeWritesReady(instanceId)) return
    await run(instanceId, `retry:${id}`, () => resolved.client.retryRejected(id), resolved.token)
  }, [activeWritesReady, resolveClient, run])

  const dismissRejected = useCallback(async (instanceId: string, id: string) => {
    if (!activeWritesReady(instanceId)) return
    const resolved = await resolveClient(instanceId)
    if (!resolved || !activeWritesReady(instanceId)) return
    await run(instanceId, `dismiss:${id}`, () => resolved.client.dismissRejected(id), resolved.token)
  }, [activeWritesReady, resolveClient, run])

  const cancelQueued = useCallback(async (instanceId: string, id: string) => {
    if (!activeWritesReady(instanceId)) return
    const resolved = await resolveClient(instanceId)
    if (!resolved || !activeWritesReady(instanceId)) return
    await run(instanceId, `cancel:${id}`, () => resolved.client.cancelQueued(id), resolved.token)
  }, [activeWritesReady, resolveClient, run])

  const syncedSlices = useMemo(
    () => instances.map((instance) => {
      const slice = syncNeedsSlice(instance, slices.find((s) => s.instance.id === instance.id))
      if (instance.id === active.id && instance.kind === "remote" && !activeVerified && canDecide(slice.instance.status)) {
        return { ...slice, instance: { ...slice.instance, status: "connecting" as const } }
      }
      return slice
    }),
    [instances, slices, active.id, activeVerified],
  )

  const merged = useMemo(() => mergeInstanceNeeds(syncedSlices), [syncedSlices])
  const locked = () => guard.current.locked()
  const stale = dataGen !== generation || !booted
  return stale
    ? { loading: true, error: null, busyKey: null, actionError: null, multiInstance: false, slices: [], merged: { items: [], excluded: [], refused: [], settled: [], suggestions: [], errors: [] }, refresh, runAction, retryRejected, dismissRejected, cancelQueued, actionsLocked: locked, decideModeOf }
    : { loading, error, busyKey, actionError, multiInstance: instances.filter((i) => showsData(i.status)).length > 1, slices: syncedSlices, merged, refresh, runAction, retryRejected, dismissRejected, cancelQueued, actionsLocked: locked, decideModeOf }
}
