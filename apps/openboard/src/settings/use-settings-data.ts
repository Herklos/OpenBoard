import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, type ModelsPayload, type SettingsPayload, type StoragePayload } from "@openboard/api"
import { useInstances } from "../instances/context"
import { notifyRecovered, registerRecoveryJob, subscribeBoardLive } from "../instances/recovery"
import { buildFallbackRoleRows, buildRoutingSummary, buildRunnerLimitSummary, buildStorageSummary, runnerIsPaused, type FallbackRoleRow, type RoutingSummary, type RunnerLimitSummary, type StorageSummary } from "./model"

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed"
}

function ignored(error: unknown): boolean {
  return error instanceof ApiError && error.kind === "aborted"
}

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
  const { client, booted } = useInstances()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [writeMode, setWriteMode] = useState(false)
  const [file, setFile] = useState<{ path: string; version: string } | null>(null)
  const [routing, setRouting] = useState<RoutingSummary>(EMPTY_ROUTING)
  const [limit, setLimit] = useState<RunnerLimitSummary>(EMPTY_LIMIT)
  const [chains, setChains] = useState<FallbackRoleRow[]>([])
  const [storage, setStorage] = useState<StorageSummary | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown> | undefined) | null>(null)
  const refresh = useCallback(() => { loadRef.current?.() }, [])

  useEffect(() => {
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
        if (!live || id !== reqId) return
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
        notifyRecovered()
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || ignored(reason)) return
        setError(message(reason))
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
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
      off()
      job()
    }
  }, [client, booted])

  return { loading, error, writeMode, file, routing, limit, chains, storage, refresh }
}
