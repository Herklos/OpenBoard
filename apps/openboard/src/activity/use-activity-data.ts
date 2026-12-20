import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, subscribeLive, type ActivityPayload, type ActivityRow, type BoardSessionLog, type SessionLogLine, type SessionLogPage } from "@openboard/api"
import { useInstances } from "../instances/context"
import { beginLoad, beginLoadMore, createActivityLoadState, finishLoadMore, mergeFetchedSessionLog, mergeSessionLogLines, type ActivityQueryState } from "./model"

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed"
}

function ignored(error: unknown): boolean {
  return error instanceof ApiError && error.kind === "aborted"
}

export type ActivityData = {
  page: ActivityPayload | null
  rows: ActivityRow[]
  cursor: string | null
  loading: boolean
  loadingMore: boolean
  error: string | null
  refresh: () => void
  loadMore: () => void
}

export function useActivityData(query: ActivityQueryState): ActivityData {
  const { client, token, active, booted } = useInstances()
  const [page, setPage] = useState<ActivityPayload | null>(null)
  const [rows, setRows] = useState<ActivityRow[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<(() => void) | null>(null)
  const loadState = useRef(createActivityLoadState())
  const moreAbort = useRef<AbortController | null>(null)
  const lastKeyRef = useRef("")
  const { range, filter, q } = query
  const refresh = useCallback(() => { loadRef.current?.() }, [])

  useEffect(() => {
    if (!booted) return
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const load = () => {
      const id = ++reqId
      loadState.current = beginLoad(loadState.current)
      moreAbort.current?.abort()
      moreAbort.current = null
      setLoadingMore(false)
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      const key = `${range}|${filter}|${q}`
      if (lastKeyRef.current !== key) {
        lastKeyRef.current = key
        setRows([])
        setPage(null)
        setCursor(null)
      }
      setLoading(true)
      client.getActivity({ range, filter, q: q || undefined, signal: request.signal }).then((next) => {
        if (!live || id !== reqId) return
        setPage(next)
        setRows(next.rows)
        setCursor(next.cursor ?? null)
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
  }, [client, booted, range, filter, q])

  useEffect(() => {
    if (!token) return
    const ctrl = new AbortController()
    void subscribeLive({
      baseUrl: active.baseUrl,
      token,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type === "changed" || event.type === "reset" || event.type === "activity") loadRef.current?.()
      },
      onPoll: () => { loadRef.current?.() },
    })
    return () => { ctrl.abort() }
  }, [active.baseUrl, token])

  const loadMore = useCallback(() => {
    if (!cursor || loading || loadingMore) return
    const nextState = beginLoadMore(loadState.current)
    if (!nextState || nextState.moreToken == null) return
    loadState.current = nextState
    const token = nextState.moreToken
    moreAbort.current?.abort()
    const request = new AbortController()
    moreAbort.current = request
    setLoadingMore(true)
    client.getActivity({ range, filter, q: q || undefined, cursor, signal: request.signal }).then((next) => {
      if (token !== loadState.current.generation || loadState.current.moreToken !== token) return
      setRows((prev) => [...prev, ...next.rows])
      setCursor(next.cursor ?? null)
      setPage((prev) => prev ? { ...prev, cursor: next.cursor } : next)
      setError(null)
    }).catch((reason: unknown) => {
      if (token !== loadState.current.generation || loadState.current.moreToken !== token || ignored(reason)) return
      setError(message(reason))
    }).finally(() => {
      if (moreAbort.current === request) moreAbort.current = null
      loadState.current = finishLoadMore(loadState.current, token)
      setLoadingMore(loadState.current.loadingMore)
    })
  }, [client, cursor, filter, loading, loadingMore, q, range])

  return { page, rows, cursor, loading, loadingMore, error, refresh, loadMore }
}

export type SessionLogData = {
  page: SessionLogPage | null
  lines: SessionLogLine[]
  status: "idle" | "loading" | "ready" | "missing" | "error"
  error: string | null
  more: boolean
  loading: boolean
  loadingMore: boolean
  refresh: () => void
  loadMore: () => void
}

export function useSessionLog(sessionId: string | null): SessionLogData {
  const { client, token, active } = useInstances()
  const [page, setPage] = useState<SessionLogPage | null>(null)
  const [lines, setLines] = useState<SessionLogLine[]>([])
  const [status, setStatus] = useState<SessionLogData["status"]>(sessionId ? "loading" : "idle")
  const [error, setError] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(Boolean(sessionId))
  const [loadingMore, setLoadingMore] = useState(false)
  const afterRef = useRef(0)
  const genRef = useRef<string | undefined>(undefined)
  const pageRef = useRef<SessionLogPage | null>(null)
  const linesRef = useRef<SessionLogLine[]>([])
  const pendingRef = useRef<BoardSessionLog[]>([])
  const fbRef = useRef<number | undefined>(undefined)
  const reqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const seenRef = useRef(sessionId)
  if (seenRef.current !== sessionId) {
    seenRef.current = sessionId
    reqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    pageRef.current = null
    linesRef.current = []
    pendingRef.current = []
    afterRef.current = 0
    genRef.current = undefined
    setPage(null)
    setLines([])
    setError(null)
    setMore(false)
    setLoading(Boolean(sessionId))
    setLoadingMore(false)
    setStatus(sessionId ? "loading" : "idle")
  }

  const pull = useCallback((session: string, mode: "replace" | "more") => {
    const id = ++reqRef.current
    abortRef.current?.abort()
    const request = new AbortController()
    abortRef.current = request
    const from = mode === "more" ? afterRef.current : 0
    if (mode === "replace") {
      pageRef.current = null
      pendingRef.current = []
      afterRef.current = 0
      genRef.current = undefined
      fbRef.current = undefined
      setMore(false)
      setLoading(true)
      setLoadingMore(false)
      setStatus("loading")
    } else {
      setLoadingMore(true)
    }
    const drain = () => {
      const queued = pendingRef.current
      pendingRef.current = []
      if (queued.some((event) => event.gen && genRef.current && event.gen !== genRef.current)) {
        pull(session, "replace")
        return
      }
      let needMore = false
      for (const event of queued) {
        if (event.from === afterRef.current) {
          linesRef.current = mergeSessionLogLines(linesRef.current, event.lines, false)
          afterRef.current = event.next
          continue
        }
        if (event.next > afterRef.current) needMore = true
      }
      setLines(linesRef.current)
      if (needMore) pull(session, "more")
    }
    client.getSessionLog(session, {
      after: mode === "more" ? from : undefined,
      gen: genRef.current,
      fb: fbRef.current,
      signal: request.signal,
    }).then((next) => {
      if (id !== reqRef.current) return
      const merged = mergeFetchedSessionLog(afterRef.current, linesRef.current, from, next, mode === "replace", genRef.current ?? "")
      linesRef.current = merged.lines
      afterRef.current = merged.cursor
      genRef.current = next.gen
      fbRef.current = next.fb
      pageRef.current = next
      setLines(merged.lines)
      setPage(next)
      setMore(next.more === true)
      setError(null)
      setStatus("ready")
      setLoading(false)
      setLoadingMore(false)
      if (mode === "replace") drain()
      else if (merged.retryMore) pull(session, "more")
    }).catch((reason: unknown) => {
      if (id !== reqRef.current || ignored(reason)) return
      setLoading(false)
      setLoadingMore(false)
      if (reason instanceof ApiError && (reason.kind === "not_found" || reason.status === 404)) {
        setStatus("missing")
        pageRef.current = null
        linesRef.current = []
        pendingRef.current = []
        setPage(null)
        setLines([])
        setMore(false)
        setError(null)
        return
      }
      setError(message(reason))
      setStatus((prev) => (prev === "ready" ? prev : "error"))
    })
    return () => { request.abort() }
  }, [client])

  useEffect(() => {
    if (!sessionId) return
    const stop = pull(sessionId, "replace")
    return () => {
      reqRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
      stop()
    }
  }, [pull, sessionId])

  const refresh = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setMore(false)
    setLoading(true)
    setLoadingMore(false)
    if (sessionId) pull(sessionId, "replace")
  }, [pull, sessionId])

  useEffect(() => {
    if (!sessionId || !token) return
    const ctrl = new AbortController()
    const session = sessionId
    void subscribeLive({
      baseUrl: active.baseUrl,
      token,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type !== "log" || event.session !== session) return
        if (event.gen && genRef.current && event.gen !== genRef.current) {
          refresh()
          return
        }
        if (!pageRef.current) {
          pendingRef.current.push(event)
          return
        }
        const genOk = !genRef.current || !event.gen || event.gen === genRef.current
        if (genOk && event.from === afterRef.current) {
          linesRef.current = mergeSessionLogLines(linesRef.current, event.lines, false)
          setLines(linesRef.current)
          afterRef.current = event.next
          return
        }
        pull(session, "more")
      },
      onPoll: () => {
        const state = pageRef.current?.head.state
        const ended = Boolean(state && state !== "running")
        if (pageRef.current && !ended) pull(session, "more")
      },
    })
    return () => { ctrl.abort() }
  }, [active.baseUrl, pull, refresh, sessionId, token])

  const loadMore = useCallback(() => {
    if (!sessionId || !more || loading || loadingMore) return
    pull(sessionId, "more")
  }, [loading, loadingMore, more, pull, sessionId])

  return { page, lines, status, error, more, loading, loadingMore, refresh, loadMore }
}
