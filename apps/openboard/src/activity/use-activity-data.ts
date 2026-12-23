import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, type ActivityPayload, type ActivityRow, type BoardSessionLog, type SessionLogLine, type SessionLogPage } from "@openboard/api"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import { useInstances } from "../instances/context"
import { beginLoad, beginLoadMore, createActivityLoadState, finishLoadMore, mergeFetchedSessionLog, mergeSessionLogLines, type ActivityQueryState } from "./model"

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
  const { client, booted, active } = useInstances()
  const [page, setPage] = useState<ActivityPayload | null>(null)
  const [rows, setRows] = useState<ActivityRow[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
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
    const load = (asRecovery = false) => {
      const id = ++reqId
      loadState.current = beginLoad(loadState.current)
      moreAbort.current?.abort()
      moreAbort.current = null
      setLoadingMore(false)
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      const key = `${active.id}|${range}|${filter}|${q}`
      if (lastKeyRef.current !== key) {
        lastKeyRef.current = key
        setRows([])
        setPage(null)
        setCursor(null)
        setError(null)
      }
      setLoading(true)
      return client.getActivity({ range, filter, q: q || undefined, signal: request.signal }).then((next) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        setPage(next)
        setRows(next.rows)
        setCursor(next.cursor ?? null)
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
    void load()
    return () => { live = false; loadRef.current = null; inFlight?.abort() }
  }, [active.id, client, booted, range, filter, q])

  useEffect(() => {
    const off = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "activity" || event.type === "poll") void loadRef.current?.()
    })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    return () => { off(); job.stop() }
  }, [])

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
      if (token !== loadState.current.generation || loadState.current.moreToken !== token || aborted(reason)) return
      setError(errMsg(reason))
    }).finally(() => {
      if (moreAbort.current === request) moreAbort.current = null
      loadState.current = finishLoadMore(loadState.current, token)
      setLoadingMore(loadState.current.loadingMore)
    })
  }, [client, cursor, filter, loading, loadingMore, q, range])

  const currentKey = `${active.id}|${range}|${filter}|${q}`
  const stale = lastKeyRef.current !== currentKey
  return {
    page: stale ? null : page,
    rows: stale ? [] : rows,
    cursor: stale ? null : cursor,
    loading: stale || loading,
    loadingMore: stale ? false : loadingMore,
    error: stale ? null : error,
    refresh,
    loadMore,
  }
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
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  const seenKey = `${active.id}:${sessionId ?? ""}`
  const seenRef = useRef(seenKey)
  if (seenRef.current !== seenKey) {
    seenRef.current = seenKey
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

  const pull = useCallback((session: string, mode: "replace" | "more", asRecovery = false) => {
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
    } else setLoadingMore(true)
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
    const done = client.getSessionLog(session, {
      after: mode === "more" ? from : undefined,
      gen: genRef.current,
      fb: fbRef.current,
      signal: request.signal,
    }).then((next) => {
      if (id !== reqRef.current) { staleRecovery(asRecovery); return }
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
      notifyRecovered(jobIdRef.current)
      if (mode === "replace") drain()
      else if (merged.retryMore) pull(session, "more")
    }).catch((reason: unknown) => {
      if (id !== reqRef.current || aborted(reason)) { staleRecovery(asRecovery, reason); return }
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
        notifyRecovered(jobIdRef.current)
        return
      }
      setError(errMsg(reason))
      setStatus((prev) => (prev === "ready" ? prev : "error"))
      if (asRecovery) throw reason
    })
    return { abort: () => { request.abort() }, done }
  }, [client])

  useEffect(() => {
    if (!sessionId) return
    const { abort } = pull(sessionId, "replace")
    return () => { reqRef.current += 1; abortRef.current?.abort(); abortRef.current = null; abort() }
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
    const session = sessionId
    loadRef.current = (asRecovery = false) => pull(session, "replace", asRecovery).done
    const off = subscribeBoardLive((event) => {
      if (event.type === "hello") {
        if (pageRef.current) pull(session, "more")
        return
      }
      if (event.type === "reset") return
      if (event.type === "poll") {
        const state = pageRef.current?.head.state
        if (pageRef.current && !(state && state !== "running")) pull(session, "more")
        return
      }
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
    })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    return () => { off(); job.stop(); loadRef.current = null }
  }, [pull, refresh, sessionId, token])

  const loadMore = useCallback(() => {
    if (!sessionId || !more || loading || loadingMore) return
    pull(sessionId, "more")
  }, [loading, loadingMore, more, pull, sessionId])

  return { page, lines, status, error, more, loading, loadingMore, refresh, loadMore }
}
