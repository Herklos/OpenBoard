import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createActionGuard } from "../board/card-model"
import { useInstances } from "../instances/context"
import { canDecide, showsData, type BoardInstance } from "../instances/store"
import { aborted, errMsg, notifyRecovered, refreshShellMeta, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import {
  emptySlice,
  fetchMergedNeeds,
  includedBoardsPending,
  mergeInstanceNeeds,
  NEEDS_IDLE_REFRESH_MS,
  resolveReadOnlyReason,
  syncNeedsSlice,
  type InstanceNeedsSlice,
  type MergedNeedsResult,
} from "./merged"
import {
  applyBoardInvalidation,
  createLatestRequests,
  runNeedsAction,
  runNeedsInboxAction,
  type NeedsActionHost,
} from "./needs-actions"
import { isActionAllowed } from "./model"

const boardKey = (i: { id: string; baseUrl: string; ended?: string }, token: string) =>
  `${i.id}:${i.baseUrl}:${i.ended ?? ""}:${token}`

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

export function useNeedsData(): NeedsData {
  const { instances, active, sessionBooted: booted, activeVerified, clientFor, reportInstanceOk, reportInstanceError, tokens, generation } = useInstances()
  const [dataGen, setDataGen] = useState(generation)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [slices, setSlices] = useState<InstanceNeedsSlice[]>([])
  const slicesRef = useRef(new Map<string, InstanceNeedsSlice>())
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
  const latestReq = useRef(createLatestRequests())
  const jobIdRef = useRef(0)
  const clickIds = useRef(new Map<string, string>())
  const guard = useRef(createActionGuard())
  const epochRef = useRef(0)
  const liveRef = useRef(false)
  const genRef = useRef(generation)
  const dataGenRef = useRef(dataGen)
  const prevGenRef = useRef(generation)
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

  const syncPublishState = useCallback((gen: number) => {
    setSlices(instancesRef.current.map((inst) => slicesRef.current.get(inst.id) ?? emptySlice(inst)))
    const included = instancesRef.current.filter((inst) => showsData(inst.status))
    setError(included.length === 1 ? (slicesRef.current.get(included[0]!.id)?.error ?? null) : null)
    setLoading(includedBoardsPending(included.map((inst) => inst.id), readyRef.current))
    setDataGen(gen)
  }, [])

  const dropBoards = useCallback((ids: string[]) => {
    for (const id of ids) {
      boardCtl.current.get(id)?.abort()
      boardCtl.current.delete(id)
      boardReq.current.delete(id)
      latestReq.current.clear(id)
      boardKeys.current.delete(id)
    }
    const next = applyBoardInvalidation({ slices: slicesRef.current, ready: readyRef.current }, ids)
    slicesRef.current = next.slices
    readyRef.current = next.ready
  }, [])
  const dropAndSync = useCallback((ids: string[], gen = genRef.current) => {
    dropBoards(ids)
    syncPublishState(gen)
  }, [dropBoards, syncPublishState])

  useEffect(() => {
    if (!booted) {
      loadOneRef.current = null
      loadAllRef.current = null
      setLoading(false)
      return
    }
    liveRef.current = true
    const publish = (slice: InstanceNeedsSlice, key: string) => {
      if (!liveRef.current) return
      slicesRef.current.set(slice.instance.id, slice)
      readyRef.current.add(slice.instance.id)
      boardKeys.current.set(slice.instance.id, key)
      syncPublishState(genRef.current)
    }
    const tokenFor = (id: string) => tokensRef.current[id]
    const loadOne = (instance: BoardInstance, asRecovery = false) => {
      const id = instance.id
      const keyAtStart = boardKey(instance, tokensRef.current[id] ?? "")
      const finish = (work: Promise<InstanceNeedsSlice | undefined>) => work.then((slice) => {
        if (!liveRef.current || slice === undefined) { staleRecovery(asRecovery); return }
        if (slice.error) {
          if (asRecovery) throw Object.assign(new Error(slice.error), { kind: "needs_refresh" })
          return
        }
        if (id === activeIdRef.current) notifyRecovered(jobIdRef.current)
      }).catch((reason: unknown) => {
        if (!liveRef.current || aborted(reason)) { staleRecovery(asRecovery, reason); return }
        if (asRecovery) throw reason
      })
      if (id === activeIdRef.current && instance.kind === "remote" && !activeVerifiedRef.current) {
        const slice = instance.status.startsWith("connect") ? undefined : emptySlice(instance, instance.error ?? null)
        if (slice) publish(slice, keyAtStart)
        return finish(Promise.resolve(slice))
      }
      return finish(latestReq.current.track(id, async () => {
        const req = (boardReq.current.get(id) ?? 0) + 1
        boardReq.current.set(id, req)
        boardCtl.current.get(id)?.abort()
        const request = new AbortController()
        boardCtl.current.set(id, request)
        try {
          const nextSlices = await fetchMergedNeeds({
            instances: [instance], clientFor, signal: request.signal, previousSlices: slicesRef.current, tokenFor,
            onInstanceOk: reportInstanceOk, onInstanceError: reportInstanceError,
            onSlice: (slice) => { if (liveRef.current && boardReq.current.get(id) === req) publish(slice, keyAtStart) },
          })
          if (!liveRef.current || boardReq.current.get(id) !== req) return undefined
          const slice = nextSlices[0]
          if (slice) publish(slice, keyAtStart)
          return slice
        } catch (reason: unknown) {
          if (!liveRef.current || boardReq.current.get(id) !== req || aborted(reason)) throw reason
          setError(errMsg(reason)); setLoading(false); setDataGen(genRef.current)
          throw reason
        }
      }))
    }
    const loadAll = (asRecovery = false) => {
      const list = instancesRef.current
      const loads = list.map((inst) => loadOne(inst, asRecovery))
      if (!asRecovery) return Promise.all(loads)
      const activeLoad = loads[list.findIndex((inst) => inst.id === activeIdRef.current)] ?? Promise.resolve()
      void Promise.all(loads.map((p) => p.catch(() => undefined)))
      return activeLoad
    }
    loadOneRef.current = loadOne
    loadAllRef.current = loadAll
    const nextKeys = new Map(instancesRef.current.map((inst) => [inst.id, boardKey(inst, tokensRef.current[inst.id] ?? "")]))
    const stale = [...boardKeys.current].filter(([id, key]) => nextKeys.get(id) !== key).map(([id]) => id)
    if (stale.length) dropAndSync(stale)
    void loadAll()
    return () => {
      liveRef.current = false
      loadOneRef.current = null
      loadAllRef.current = null
      latestReq.current.clear()
      for (const ctl of boardCtl.current.values()) ctl.abort()
      boardCtl.current.clear()
    }
  }, [booted, clientFor, reportInstanceOk, reportInstanceError, syncPublishState, dropAndSync])

  useEffect(() => {
    if (!booted || !loadOneRef.current) return
    if (prevGenRef.current === generation) return
    prevGenRef.current = generation
    const activeId = activeIdRef.current
    epochRef.current += 1
    clickIds.current.clear()
    setBusyKey(null)
    setActionError(null)
    dropAndSync([activeId], generation)
    const inst = instancesRef.current.find((row) => row.id === activeId)
    if (inst) void loadOneRef.current(inst)
  }, [booted, generation, dropAndSync])

  useEffect(() => {
    if (!booted || !activeVerified || !loadOneRef.current) return
    const inst = instancesRef.current.find((row) => row.id === activeIdRef.current)
    if (inst?.kind === "remote") void loadOneRef.current(inst)
  }, [booted, activeVerified, active.id])

  useEffect(() => {
    if (!booted || !loadOneRef.current) return
    const next = new Map(instances.map((inst) => [inst.id, boardKey(inst, tokens[inst.id] ?? "")]))
    const removed = [...boardKeys.current.keys()].filter((id) => !next.has(id))
    if (removed.length) dropAndSync(removed)
    for (const inst of instances) {
      if (boardKeys.current.get(inst.id) === next.get(inst.id)) continue
      epochRef.current += 1
      dropAndSync([inst.id])
      if (showsData(inst.status)) setLoading(true)
      void loadOneRef.current(inst)
    }
  }, [booted, instanceSig, instances, tokens, dropAndSync])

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

  const decideModeOf = useCallback((instanceId: string) => {
    const instance = instancesRef.current.find((row) => row.id === instanceId)
    if (!instance || !activeWritesReady(instanceId)) return false
    const key = boardKey(instance, tokensRef.current[instanceId] ?? "")
    if (boardKeys.current.has(instanceId) && boardKeys.current.get(instanceId) !== key) return false
    const slice = syncNeedsSlice(instance, slicesRef.current.get(instanceId))
    const board = slice.instance
    const readOnlyReason = resolveReadOnlyReason(board, board.kind === "local" && slice.writeMode)
    if (readOnlyReason) return false
    return board.kind === "local" ? slice.writeMode : canDecide(board.status)
  }, [activeWritesReady])

  const actionHost = useMemo<NeedsActionHost>(() => ({
    guard: guard.current,
    setBusyKey,
    setActionError,
    resolveClient,
    tokenOf: (instanceId) => tokensRef.current[instanceId] ?? "",
    canAct: (instanceId, action) => {
      const kind = instancesRef.current.find((row) => row.id === instanceId)?.kind ?? "local"
      return isActionAllowed(kind, action) && decideModeOf(instanceId)
    },
    isStillCurrent: (instanceId, epoch, token) => (
      dataGenRef.current === genRef.current
      && epochRef.current === epoch
      && (tokensRef.current[instanceId] ?? "") === token
      && activeWritesReady(instanceId)
    ),
    refreshAfter: async (instanceId) => {
      const source = instancesRef.current.find((row) => row.id === instanceId)
      if (source) await loadOneRef.current?.(source)
      else await loadAllRef.current?.()
    },
    refreshShellMeta,
    reportInstanceError,
    clickIds: clickIds.current,
    epochRef,
  }), [activeWritesReady, resolveClient, reportInstanceError, decideModeOf])

  const runAction = useCallback((instanceId: string, key: string, payload: Record<string, unknown>, channel?: "pause") =>
    runNeedsAction(actionHost, instanceId, key, payload, channel), [actionHost])
  const retryRejected = useCallback(async (instanceId: string, id: string) => {
    await runNeedsInboxAction(actionHost, instanceId, `retry:${id}`, (client) => client.retryRejected(id))
  }, [actionHost])
  const dismissRejected = useCallback(async (instanceId: string, id: string) => {
    await runNeedsInboxAction(actionHost, instanceId, `dismiss:${id}`, (client) => client.dismissRejected(id))
  }, [actionHost])
  const cancelQueued = useCallback(async (instanceId: string, id: string) => {
    await runNeedsInboxAction(actionHost, instanceId, `cancel:${id}`, (client) => client.cancelQueued(id))
  }, [actionHost])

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
