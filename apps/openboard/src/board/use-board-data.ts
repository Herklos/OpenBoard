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
    const ctrl = new AbortController()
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
  }, [client, token, active.baseUrl, scope, q, epic, agent, type, blocked, done, key])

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
  runAction: (payload: Record<string, unknown>) => Promise<void>
}

export function useCardDetail(cardId: string | null): CardDetailModel {
  const { client } = useInstances()
  const [status, setStatus] = useState<CardDetailModel["status"]>(cardId ? "loading" : "idle")
  const [record, setRecord] = useState<Record<string, unknown> | null>(null)
  const [events, setEvents] = useState<CardEvent[]>([])
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const olderCtrlRef = useRef<AbortController | null>(null)
  const olderAfterRef = useRef(0)
  const olderMinRef = useRef<number | null>(null)
  const activeCardRef = useRef(cardId)
  activeCardRef.current = cardId

  useEffect(() => {
    olderCtrlRef.current?.abort()
    olderCtrlRef.current = null
    olderAfterRef.current = 0
    olderMinRef.current = null
    if (!cardId) {
      setStatus("idle")
      setRecord(null)
      setEvents([])
      setTruncated(false)
      setError(null)
      return
    }
    const ctrl = new AbortController()
    let live = true
    setStatus("loading")
    setActionError(null)
    Promise.all([
      client.getRecord(cardId, { signal: ctrl.signal }),
      client.getCardEvents(cardId, { signal: ctrl.signal }),
    ]).then(([nextRecord, page]) => {
      if (!live) return
      setRecord(nextRecord)
      setEvents(page.events)
      setTruncated(page.truncated === true)
      setError(null)
      setStatus("ready")
    }).catch((reason: unknown) => {
      if (!live || ignored(reason)) return
      if (reason instanceof ApiError && (reason.kind === "not_found" || reason.status === 404)) {
        setStatus("missing")
        setRecord(null)
        setError(null)
        return
      }
      setError(message(reason))
      setStatus("error")
    })
    return () => {
      live = false
      ctrl.abort()
      olderCtrlRef.current?.abort()
    }
  }, [client, cardId, tick])

  const refresh = useCallback(() => setTick((value) => value + 1), [])

  const loadOlder = useCallback(() => {
    if (!cardId || !truncated) return
    if (olderMinRef.current === null) {
      const minSeq = events.reduce((low, event) => Math.min(low, event.seq), Infinity)
      if (!Number.isFinite(minSeq)) return
      olderMinRef.current = minSeq
    }
    const minSeq = olderMinRef.current
    olderCtrlRef.current?.abort()
    const ctrl = new AbortController()
    olderCtrlRef.current = ctrl
    void fetchOlderCardEvents((after) => client.getCardEvents(cardId, { after, signal: ctrl.signal }), minSeq, 20, olderAfterRef.current).then((result) => {
      if (ctrl.signal.aborted || activeCardRef.current !== cardId) return
      setEvents((prev) => {
        const bySeq = new Map(prev.map((event) => [event.seq, event]))
        for (const event of result.events) bySeq.set(event.seq, event)
        return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
      })
      setTruncated(result.hasMore)
      olderAfterRef.current = result.nextAfter ?? 0
    }).catch((reason: unknown) => {
      if (ctrl.signal.aborted || activeCardRef.current !== cardId) return
      if (ignored(reason)) return
      setActionError(message(reason))
    })
  }, [client, cardId, truncated, events])

  const runAction = useCallback(async (payload: Record<string, unknown>) => {
    setBusy(typeof payload.action === "string" ? payload.action : "action")
    setActionError(null)
    try {
      const result = await client.postAction(payload)
      const failed = actionErrorMessage(result)
      if (failed) {
        setActionError(failed)
        return
      }
      setTick((value) => value + 1)
    } catch (reason) {
      setActionError(message(reason))
    } finally {
      setBusy(null)
    }
  }, [client])

  return { status, record, events, truncated, error, actionError, busy, refresh, loadOlder, runAction }
}
