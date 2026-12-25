import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, type BoardPayload, type BoardQuery, type CardEvent, type RoadmapPayload } from "@openboard/api"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import { actionErrorMessage, createActionGuard, fetchOlderCardEvents, mergeCardEvents, timelineAfterEventsPage } from "./card-model"
import { useInstances } from "../instances/context"

function liveCardEvent(value: unknown, cardId: string): CardEvent | null {
  if (!value || typeof value !== "object") return null
  const row = value as { card?: unknown; seq?: unknown }
  if (row.card !== cardId || typeof row.seq !== "number") return null
  return value as CardEvent
}

type Resource<T> = { data: T | null; loading: boolean; error: string | null; refresh: () => void }

function useTokenResource<T>(
  booted: boolean,
  token: string | null | undefined,
  loadFn: (signal: AbortSignal) => Promise<T>,
  deps: unknown[],
  resetKey?: string,
): Resource<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => void | Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  const refresh = useCallback(() => { loadRef.current?.() }, [])
  const lastKeyRef = useRef(resetKey)

  useEffect(() => {
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    if (resetKey !== undefined && lastKeyRef.current !== resetKey) {
      lastKeyRef.current = resetKey
      setData(null)
    }
    if (!booted) {
      setLoading(true)
      loadRef.current = null
      return () => { live = false }
    }
    if (!token) {
      setData(null)
      setError("This link has expired")
      setLoading(false)
      loadRef.current = null
      return () => { live = false }
    }
    setLoading(true)
    const load = (asRecovery = false) => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      return loadFn(request.signal).then((next) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        setData(next)
        setError(null)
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
    load()
    return () => { live = false; loadRef.current = null; inFlight?.abort() }
  }, [booted, token, resetKey, ...deps])

  useEffect(() => subscribeBoardLive((event) => {
    if (event.type === "changed" || event.type === "poll") void loadRef.current?.()
  }), [])
  useEffect(() => {
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    return () => job.stop()
  }, [])

  const stale = resetKey !== undefined && lastKeyRef.current !== resetKey
  return { data: stale ? null : data, loading: stale || loading, error: stale ? null : error, refresh }
}

export function useBoardData(query: Required<BoardQuery>): Resource<BoardPayload> {
  const { client, token, booted, active } = useInstances()
  const { scope, q, epic, agent, type, blocked, done, archived } = query
  const key = `${active.id}|${scope}|${q}|${epic}|${agent}|${type}|${blocked ? 1 : 0}|${done}|${archived ? 1 : 0}`
  return useTokenResource(booted, token, (signal) => client.getBoard({ scope, q, epic, agent, type, blocked, done, archived, signal }), [client, active.id, scope, q, epic, agent, type, blocked, done, archived, key], key)
}

export function useRoadmapData(): Resource<RoadmapPayload> {
  const { client, token, booted, active } = useInstances()
  return useTokenResource(booted, token, (signal) => client.getRoadmap({ signal }), [client, active.id], active.id)
}

export type CardDetailModel = {
  status: "idle" | "loading" | "missing" | "error" | "ready"
  record: Record<string, unknown> | null
  events: CardEvent[]
  truncated: boolean
  error: string | null
  actionError: string | null
  busy: string | null
  refresh: () => void
  loadOlder: () => void
  runAction: (payload: Record<string, unknown>) => Promise<{ ok: boolean; status?: number; requestId?: string; code?: string; outcome?: string; sentence?: string; message?: string }>
}

export function useCardDetail(cardId: string | null): CardDetailModel {
  const { client, token, generation } = useInstances()
  const scopedCardKey = cardId ? `${generation}:${cardId}` : null
  const [status, setStatus] = useState<CardDetailModel["status"]>(cardId ? "loading" : "idle")
  const [record, setRecord] = useState<Record<string, unknown> | null>(null)
  const [events, setEvents] = useState<CardEvent[]>([])
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const olderCtrlRef = useRef<AbortController | null>(null)
  const olderAfterRef = useRef(0)
  const olderMinRef = useRef<number | null>(null)
  const eventsRef = useRef(events)
  const truncatedRef = useRef(truncated)
  const errorRef = useRef(error)
  const actionGuard = useRef(createActionGuard(scopedCardKey))
  const activeCardRef = useRef(scopedCardKey)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  const seenCardRef = useRef(scopedCardKey)
  eventsRef.current = events
  truncatedRef.current = truncated
  errorRef.current = error
  activeCardRef.current = scopedCardKey
  if (seenCardRef.current !== scopedCardKey) {
    seenCardRef.current = scopedCardKey
    actionGuard.current.align(scopedCardKey)
    setStatus(cardId ? "loading" : "idle")
    setRecord(null)
    setEvents([])
    setTruncated(false)
    setError(null)
    setActionError(null)
    setBusy(null)
  }

  useEffect(() => {
    olderCtrlRef.current?.abort()
    olderCtrlRef.current = null
    olderAfterRef.current = 0
    olderMinRef.current = null
    if (actionGuard.current.align(scopedCardKey)) {
      setBusy(null)
      setActionError(null)
    }
    setTruncated(false)
    if (!cardId) {
      loadRef.current = null
      setStatus("idle")
      setRecord(null)
      setEvents([])
      setError(null)
      return
    }
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    let first = true
    const load = (asRecovery = false) => {
      const id = ++reqId
      inFlight?.abort()
      const reqCtrl = new AbortController()
      inFlight = reqCtrl
      const initial = first && !asRecovery
      first = false
      if (initial) {
        setStatus("loading")
        setActionError(null)
        setEvents([])
        setTruncated(false)
      }
      let recordDone = false
      let eventsDone = false
      let recordMsg: string | null = null
      let eventsMsg: string | null = null
      let hideEventsError = false
      const settleError = () => {
        if (!live || id !== reqId || !recordDone || !eventsDone) return
        setError(hideEventsError ? recordMsg : recordMsg ?? eventsMsg)
      }
      type Part = { ok?: 1; miss?: 1; err?: unknown }
      const skip: Part = {}
      const recordP = client.getRecord(cardId, { signal: reqCtrl.signal }).then((nextRecord): Part => {
        if (!live || id !== reqId) return skip
        recordDone = true
        setRecord(nextRecord)
        setStatus("ready")
        settleError()
        return { ok: 1 }
      }).catch((reason: unknown): Part => {
        if (!live || id !== reqId || aborted(reason)) return skip
        recordDone = true
        if (reason instanceof ApiError && (reason.kind === "not_found" || reason.status === 404)) {
          hideEventsError = true
          setStatus("missing")
          setRecord(null)
          setError(null)
          settleError()
          return { miss: 1 }
        }
        recordMsg = errMsg(reason)
        setError(recordMsg)
        setStatus((prev) => (prev === "ready" ? prev : "error"))
        settleError()
        if (initial && live && id === reqId) window.setTimeout(() => { if (live && id === reqId) void load(false) }, 250)
        return { err: reason }
      })
      const eventsP = client.getCardEvents(cardId, { signal: reqCtrl.signal }).then((page): Part => {
        if (!live || id !== reqId) return skip
        eventsDone = true
        const nextTimeline = timelineAfterEventsPage(
          { events: eventsRef.current, truncated: truncatedRef.current, error: errorRef.current },
          page,
          Boolean(initial),
        )
        setEvents(nextTimeline.events)
        setTruncated(nextTimeline.truncated)
        settleError()
        return { ok: 1 }
      }).catch((reason: unknown): Part => {
        if (!live || id !== reqId || aborted(reason)) return skip
        eventsDone = true
        eventsMsg = errMsg(reason)
        if (initial) setTruncated(false)
        if (!hideEventsError) setError((prev) => recordMsg ?? prev ?? eventsMsg)
        settleError()
        return { err: reason }
      })
      return Promise.all([recordP, eventsP]).then(([rec, ev]) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        settleError()
        if (rec.miss || (rec.ok && ev.ok)) { notifyRecovered(jobIdRef.current); return }
        if (asRecovery) throw rec.err ?? ev.err ?? new Error("recovery failed")
      })
    }
    loadRef.current = load
    void load(false)
    const offLive = token ? subscribeBoardLive((event) => {
      if (event.type === "event") {
        const row = liveCardEvent(event.event, cardId)
        if (row) setEvents((prev) => mergeCardEvents(prev, [row]))
        return
      }
      if (event.type === "poll" || (event.type === "changed" && (event.ids.length === 0 || event.ids.includes(cardId)))) void load(false)
    }) : () => {}
    const job = token ? registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve()) : null
    if (job) jobIdRef.current = job.id
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
      olderCtrlRef.current?.abort()
      offLive()
      job?.stop()
    }
  }, [client, token, cardId])

  const refresh = useCallback(() => { void loadRef.current?.(false) }, [])

  const loadOlder = useCallback(() => {
    if (!cardId || !truncated) return
    if (olderMinRef.current === null) {
      const minSeq = eventsRef.current.reduce((low, event) => Math.min(low, event.seq), Infinity)
      if (!Number.isFinite(minSeq)) return
      olderMinRef.current = minSeq
    }
    const minSeq = olderMinRef.current
    olderCtrlRef.current?.abort()
    const ctrl = new AbortController()
    olderCtrlRef.current = ctrl
    const wantKey = scopedCardKey
    void fetchOlderCardEvents((after) => client.getCardEvents(cardId, { after, signal: ctrl.signal }), minSeq, 20, olderAfterRef.current).then((result) => {
      if (ctrl.signal.aborted || activeCardRef.current !== wantKey) return
      setEvents((prev) => mergeCardEvents(prev, result.events))
      setTruncated(result.hasMore)
      olderAfterRef.current = result.nextAfter ?? 0
    }).catch((reason: unknown) => {
      if (ctrl.signal.aborted || activeCardRef.current !== wantKey || aborted(reason)) return
      setActionError(errMsg(reason))
    })
  }, [client, cardId, scopedCardKey, truncated])

  const runAction = useCallback(async (payload: Record<string, unknown>) => {
    const startedFor = actionGuard.current.start(activeCardRef.current)
    if (!startedFor) return { ok: false }
    setBusy(typeof payload.action === "string" ? payload.action : "action")
    setActionError(null)
    const current = () => activeCardRef.current === startedFor
    try {
      const result = await client.postAction(payload)
      if (!current()) return { ok: false }
      const failed = actionErrorMessage(result)
      if (failed) {
        setActionError(failed)
        return { ok: false, status: result.status, code: result.code, outcome: result.outcome, sentence: result.sentence }
      }
      loadRef.current?.(false)
      return { ok: true, status: result.status, ...(result.requestId ? { requestId: result.requestId } : {}) }
    } catch (reason) {
      if (!current()) return { ok: false }
      const message = errMsg(reason)
      setActionError(message)
      return { ok: false, message }
    } finally {
      actionGuard.current.finish(startedFor, activeCardRef.current)
      if (current()) setBusy(null)
    }
  }, [client])

  return { status, record, events, truncated, error, actionError, busy, refresh, loadOlder, runAction }
}
