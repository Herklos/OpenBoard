import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, type BoardPayload, type BoardQuery, type CardEvent, type RoadmapPayload } from "@openboard/api"
import { notifyRecovered, registerRecoveryJob, subscribeBoardLive } from "../instances/recovery"
import { actionErrorMessage, createActionGuard, fetchOlderCardEvents, mergeCardEvents, timelineAfterEventsPage } from "./card-model"
import { useInstances } from "../instances/context"

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed"
}

function ignored(error: unknown): boolean {
  return error instanceof ApiError && error.kind === "aborted"
}

function liveCardEvent(value: unknown, cardId: string): CardEvent | null {
  if (!value || typeof value !== "object") return null
  const row = value as { card?: unknown; seq?: unknown }
  if (row.card !== cardId || typeof row.seq !== "number") return null
  return value as CardEvent
}

export function useBoardData(query: Required<BoardQuery>): { data: BoardPayload | null; loading: boolean; error: string | null; refresh: () => void } {
  const { client, token, booted } = useInstances()
  const [data, setData] = useState<BoardPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => void | Promise<unknown>) | null>(null)
  const refresh = useCallback(() => { loadRef.current?.() }, [])
  const { scope, q, epic, agent, type, blocked, done } = query
  const key = `${scope}|${q}|${epic}|${agent}|${type}|${blocked ? 1 : 0}|${done}`
  const lastKeyRef = useRef(key)

  useEffect(() => {
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    if (lastKeyRef.current !== key) {
      lastKeyRef.current = key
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
      return client.getBoard({ scope, q, epic, agent, type, blocked, done, signal: request.signal }).then((next) => {
        if (!live || id !== reqId) return
        setData(next)
        setError(null)
        setLoading(false)
        notifyRecovered()
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || ignored(reason)) return
        setError(message(reason))
        setLoading(false)
        if (asRecovery) throw reason
      })
    }
    loadRef.current = load
    load()
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
    }
  }, [client, token, booted, scope, q, epic, agent, type, blocked, done, key])

  useEffect(() => subscribeBoardLive((event) => {
    if (event.type === "changed" || event.type === "poll") void loadRef.current?.()
  }), [])
  useEffect(() => registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve()), [])

  return { data, loading, error, refresh }
}

export function useRoadmapData(): { data: RoadmapPayload | null; loading: boolean; error: string | null; refresh: () => void } {
  const { client, token, active, booted } = useInstances()
  const [data, setData] = useState<RoadmapPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => void | Promise<unknown>) | null>(null)
  const refresh = useCallback(() => { loadRef.current?.() }, [])

  useEffect(() => {
    const ctrl = new AbortController()
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    if (!booted) {
      setLoading(true)
      loadRef.current = null
      return () => {
        live = false
        ctrl.abort()
      }
    }
    if (!token) {
      setData(null)
      setError("This link has expired")
      setLoading(false)
      loadRef.current = null
      return () => {
        live = false
        ctrl.abort()
      }
    }
    setLoading(true)
    const load = (asRecovery = false) => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      return client.getRoadmap({ signal: request.signal }).then((next) => {
        if (!live || id !== reqId) return
        setData(next)
        setError(null)
        setLoading(false)
        notifyRecovered()
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || ignored(reason)) return
        setError(message(reason))
        setLoading(false)
        if (asRecovery) throw reason
      })
    }
    loadRef.current = load
    load()
    const offLive = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "poll") void load()
    })
    const offJob = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    return () => {
      live = false
      loadRef.current = null
      ctrl.abort()
      inFlight?.abort()
      offLive()
      offJob()
    }
  }, [client, token, booted])

  return { data, loading, error, refresh }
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
  runAction: (payload: Record<string, unknown>) => Promise<boolean>
}

export function useCardDetail(cardId: string | null): CardDetailModel {
  const { client, token } = useInstances()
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
  const actionGuard = useRef(createActionGuard(cardId))
  const activeCardRef = useRef(cardId)
  eventsRef.current = events
  truncatedRef.current = truncated
  errorRef.current = error
  const loadRef = useRef<((initial?: boolean) => void) | null>(null)
  activeCardRef.current = cardId
  const seenCardRef = useRef(cardId)
  if (seenCardRef.current !== cardId) {
    seenCardRef.current = cardId
    actionGuard.current.align(cardId)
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
    if (actionGuard.current.align(cardId)) {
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
    const ctrl = new AbortController()
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const load = (initial?: boolean) => {
      const id = ++reqId
      inFlight?.abort()
      const reqCtrl = new AbortController()
      inFlight = reqCtrl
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
      client.getRecord(cardId, { signal: reqCtrl.signal }).then((nextRecord) => {
        if (!live || id !== reqId) return
        recordDone = true
        setRecord(nextRecord)
        setStatus("ready")
        settleError()
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || ignored(reason)) return
        recordDone = true
        if (reason instanceof ApiError && (reason.kind === "not_found" || reason.status === 404)) {
          hideEventsError = true
          setStatus("missing")
          setRecord(null)
          setError(null)
          settleError()
          return
        }
        recordMsg = message(reason)
        setError(recordMsg)
        if (initial) setStatus((prev) => (prev === "ready" ? prev : "error"))
        settleError()
        if (initial && live && id === reqId) window.setTimeout(() => { if (live && id === reqId) load(false) }, 250)
      })
      client.getCardEvents(cardId, { signal: reqCtrl.signal }).then((page) => {
        if (!live || id !== reqId) return
        eventsDone = true
        const nextTimeline = timelineAfterEventsPage(
          { events: eventsRef.current, truncated: truncatedRef.current, error: errorRef.current },
          page,
          Boolean(initial),
        )
        setEvents(nextTimeline.events)
        setTruncated(nextTimeline.truncated)
        settleError()
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || ignored(reason)) return
        eventsDone = true
        eventsMsg = message(reason)
        if (initial) setTruncated(false)
        if (!hideEventsError) setError((prev) => recordMsg ?? prev ?? eventsMsg)
        settleError()
      })
    }
    loadRef.current = load
    load(true)
    const offLive = token ? subscribeBoardLive((event) => {
      if (event.type === "event") {
        const row = liveCardEvent(event.event, cardId)
        if (row) setEvents((prev) => mergeCardEvents(prev, [row]))
        return
      }
      if (event.type === "poll" || (event.type === "changed" && (event.ids.length === 0 || event.ids.includes(cardId)))) load(false)
    }) : () => {}
    const offJob = token ? registerRecoveryJob(() => loadRef.current?.(false) ?? Promise.resolve()) : () => {}
    return () => {
      live = false
      loadRef.current = null
      ctrl.abort()
      inFlight?.abort()
      olderCtrlRef.current?.abort()
      offLive()
      offJob()
    }
  }, [client, token, cardId])

  const refresh = useCallback(() => { loadRef.current?.(status !== "ready") }, [status])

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
    void fetchOlderCardEvents((after) => client.getCardEvents(cardId, { after, signal: ctrl.signal }), minSeq, 20, olderAfterRef.current).then((result) => {
      if (ctrl.signal.aborted || activeCardRef.current !== cardId) return
      setEvents((prev) => mergeCardEvents(prev, result.events))
      setTruncated(result.hasMore)
      olderAfterRef.current = result.nextAfter ?? 0
    }).catch((reason: unknown) => {
      if (ctrl.signal.aborted || activeCardRef.current !== cardId) return
      if (ignored(reason)) return
      setActionError(message(reason))
    })
  }, [client, cardId, truncated])

  const runAction = useCallback(async (payload: Record<string, unknown>) => {
    const startedFor = actionGuard.current.start(activeCardRef.current)
    if (!startedFor) return false
    setBusy(typeof payload.action === "string" ? payload.action : "action")
    setActionError(null)
    const current = () => activeCardRef.current === startedFor
    try {
      const result = await client.postAction(payload)
      if (!current()) return false
      const failed = actionErrorMessage(result)
      if (failed) {
        setActionError(failed)
        return false
      }
      loadRef.current?.(false)
      return true
    } catch (reason) {
      if (!current()) return false
      setActionError(message(reason))
      return false
    } finally {
      actionGuard.current.finish(startedFor, activeCardRef.current)
      if (current()) setBusy(null)
    }
  }, [client])

  return { status, record, events, truncated, error, actionError, busy, refresh, loadOlder, runAction }
}
