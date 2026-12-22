import { useCallback, useEffect, useRef, useState } from "react"
import type { ModelsPayload, SettingsPayload, StoragePayload } from "@openboard/api"
import { useInstances } from "../instances/context"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import { buildFallbackRoleRows, buildRoutingSummary, buildRunnerLimitSummary, buildStorageSummary, runnerIsPaused, type FallbackRoleRow, type RoutingSummary, type RunnerLimitSummary, type StorageSummary } from "./model"

export type SettingsData = {
  loading: boolean
  error: string | null
  writeMode: boolean
  file: { path: string; version: string } | null
  routing: RoutingSummary
  limit: RunnerLimitSummary
  chains: FallbackRoleRow[]
  storage: StorageSummary | null
  refresh: () => void
}

const EMPTY_ROUTING: RoutingSummary = { mode: "", label: "Not set", threshold: null }
const EMPTY_LIMIT: RunnerLimitSummary = { dailyLimit: null, cost: null, startsToday: 0, paused: false }

export function useSettingsData(): SettingsData {
  const { client, booted, active } = useInstances()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [writeMode, setWriteMode] = useState(false)
  const [file, setFile] = useState<{ path: string; version: string } | null>(null)
  const [routing, setRouting] = useState<RoutingSummary>(EMPTY_ROUTING)
  const [limit, setLimit] = useState<RunnerLimitSummary>(EMPTY_LIMIT)
  const [chains, setChains] = useState<FallbackRoleRow[]>([])
  const [storage, setStorage] = useState<StorageSummary | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown> | undefined) | null>(null)
  const jobIdRef = useRef(0)
  const lastInstanceRef = useRef(active.id)
  const refresh = useCallback(() => { loadRef.current?.() }, [])

  useEffect(() => {
    if (lastInstanceRef.current !== active.id) {
      lastInstanceRef.current = active.id
      setWriteMode(false)
      setFile(null)
      setRouting(EMPTY_ROUTING)
      setLimit(EMPTY_LIMIT)
      setChains([])
      setStorage(null)
      setError(null)
      setLoading(true)
    }
    if (!booted) return
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const load = (asRecovery = false) => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      const signal = request.signal
      return Promise.all([
        client.getSettings({ signal }),
        client.getModels({ signal }).catch(() => null as ModelsPayload | null),
        client.getAttachmentStorage({ signal }).catch(() => null as StoragePayload | null),
        client.getSnapshot({ signal }),
      ]).then(([settings, models, store, snapshot]) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        const facts = snapshot.views.todayFacts as { sessions?: number } | undefined
        setWriteMode(snapshot.write === true || settings.write === true)
        setFile(settings.path && settings.version ? { path: settings.path, version: String(settings.version) } : null)
        setRouting(buildRoutingSummary(settings))
        setLimit(buildRunnerLimitSummary({
          values: settings.values,
          defaults: settings.defaults,
          paused: runnerIsPaused(settings, snapshot.runner),
          startsToday: typeof facts?.sessions === "number" ? facts.sessions : 0,
        }))
        setChains(buildFallbackRoleRows(settings, models))
        setStorage(store ? buildStorageSummary(store) : null)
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
    const off = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "poll") void loadRef.current?.()
    })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
      off()
      job.stop()
    }
  }, [active.id, client, booted])

  const stale = lastInstanceRef.current !== active.id
  return {
    loading: stale || loading,
    error: stale ? null : error,
    writeMode: stale ? false : writeMode,
    file: stale ? null : file,
    routing: stale ? EMPTY_ROUTING : routing,
    limit: stale ? EMPTY_LIMIT : limit,
    chains: stale ? [] : chains,
    storage: stale ? null : storage,
    refresh,
  }
}
