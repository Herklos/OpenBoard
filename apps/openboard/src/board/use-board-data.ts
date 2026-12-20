import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, subscribeLive, type BoardPayload, type BoardQuery, type CardEvent, type RoadmapPayload } from "@openboard/api"
import { actionErrorMessage, fetchOlderCardEvents } from "./card-model"
import { useInstances } from "../instances/context"

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed"
}

function ignored(error: unknown): boolean {
  return error instanceof ApiError && error.kind === "aborted"
}

function mergeBySeq(prev: CardEvent[], incoming: CardEvent[]): CardEvent[] {
  const bySeq = new Map(prev.map((event) => [event.seq, event]))
  for (const event of incoming) bySeq.set(event.seq, event)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

function liveCardEvent(value: unknown, cardId: string): CardEvent | null {
  if (!value || typeof value !== "object") return null
  const row = value as { card?: unknown; seq?: unknown }
  if (row.card !== cardId || typeof row.seq !== "number") return null
  return value as CardEvent
}

export function useBoardData(query: Required<BoardQuery>): { data: BoardPayload | null; loading: boolean; error: string | null; refresh: () => void } {
  const { client, token, active } = useInstances()
  const [data, setData] = useState<BoardPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<(() => void) | null>(null)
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
    setLoading(true)
    const load = () => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      client.getBoard({ scope, q, epic, agent, type, blocked, done, signal: request.signal }).then((next) => {
        if (!live || id !== reqId) return
        setData(next)
        setError(null)
        setLoading(false)
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || ignored(reason)) return
        setError(message(reason))
        setLoading(false)
      })
    }
    loadRef.current = load
    load()
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
    }
  }, [client, scope, q, epic, agent, type, blocked, done, key])

  useEffect(() => {
    const ctrl = new AbortController()
    void subscribeLive({
      baseUrl: active.baseUrl,
      token,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type === "changed" || event.type === "reset") loadRef.current?.()
      },
      onPoll: () => {
        loadRef.current?.()
      },
    })
    return () => {
      ctrl.abort()
    }
  }, [active.baseUrl, token])

  return { data, loading, error, refresh }
}

export function useRoadmapData(): { data: RoadmapPayload | null; loading: boolean; error: string | null; refresh: () => void } {
  const { client, token, active } = useInstances()
  const [data, setData] = useState<RoadmapPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<(() => void) | null>(null)
  const refresh = useCallback(() => { loadRef.current?.() }, [])

  useEffect(() => {
    const ctrl = new AbortController()
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    setLoading(true)
    const load = () => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      client.getRoadmap({ signal: request.signal }).then((next) => {
        if (!live || id !== reqId) return
        setData(next)
        setError(null)
        setLoading(false)
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || ignored(reason)) return
        setError(message(reason))
        setLoading(false)
      })
    }
    loadRef.current = load
    load()
    void subscribeLive({
      baseUrl: active.baseUrl,
      token,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type === "changed" || event.type === "reset") load()
      },
      onPoll: () => {
        load()
      },
    })
    return () => {
      live = false
      loadRef.current = null
      ctrl.abort()
      inFlight?.abort()
    }
  }, [client, token, active.baseUrl])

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
  const { client, token, active } = useInstances()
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
  const actionLock = useRef(false)
  const actionCardRef = useRef(cardId)
  const activeCardRef = useRef(cardId)
  eventsRef.current = events
  const loadRef = useRef<((initial?: boolean) => void) | null>(null)
  activeCardRef.current = cardId
  const seenCardRef = useRef(cardId)
  if (seenCardRef.current !== cardId) {
    seenCardRef.current = cardId
    actionCardRef.current = cardId
    actionLock.current = false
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
    if (actionCardRef.current !== cardId) {
      actionCardRef.current = cardId
      actionLock.current = false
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
      })
      client.getCardEvents(cardId, { signal: reqCtrl.signal }).then((page) => {
        if (!live || id !== reqId) return
        eventsDone = true
        setEvents((prev) => initial ? page.events : mergeBySeq(prev, page.events))
        if (initial) setTruncated(page.truncated === true)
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
    void subscribeLive({
      baseUrl: active.baseUrl,
      token,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type === "event") {
          const row = liveCardEvent(event.event, cardId)
          if (row) setEvents((prev) => mergeBySeq(prev, [row]))
          return
        }
        if (event.type === "reset" || (event.type === "changed" && (event.ids.length === 0 || event.ids.includes(cardId)))) load(false)
      },
      onPoll: () => { load(false) },
    })
    return () => {
      live = false
      loadRef.current = null
      ctrl.abort()
      inFlight?.abort()
      olderCtrlRef.current?.abort()
    }
  }, [client, token, active.baseUrl, cardId])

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
      setEvents((prev) => mergeBySeq(prev, result.events))
      setTruncated(result.hasMore)
      olderAfterRef.current = result.nextAfter ?? 0
    }).catch((reason: unknown) => {
      if (ctrl.signal.aborted || activeCardRef.current !== cardId) return
      if (ignored(reason)) return
      setActionError(message(reason))
    })
  }, [client, cardId, truncated])

  const runAction = useCallback(async (payload: Record<string, unknown>) => {
    const startedFor = activeCardRef.current
    if (!startedFor || actionLock.current) return false
    actionLock.current = true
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
      if (current()) {
        actionLock.current = false
        setBusy(null)
      }
    }
  }, [client])

  return { status, record, events, truncated, error, actionError, busy, refresh, loadOlder, runAction }
}
