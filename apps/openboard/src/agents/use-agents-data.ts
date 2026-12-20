import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, subscribeLive, type LiveAgent, type Snapshot } from "@openboard/api"
import { useInstances } from "../instances/context"
import { extractAgentsSummary, fallbackCountsFor, formatRunnerEvents, type AgentsSummary, type RunnerEventLine } from "./model"

const EMPTY: AgentsSummary = { runningCount: 0, waitingCount: 0, failedToday: null, runnerOn: false, capText: "n/a", failureNote: "", runningRoles: [], waitingRoles: [] }

export function useAgentsData() {
  const { client, token, active, booted } = useInstances()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [agents, setAgents] = useState<LiveAgent[]>([])
  const [summary, setSummary] = useState<AgentsSummary>(EMPTY)
  const [fallbacks, setFallbacks] = useState<Record<string, number> | null>(null)
  const [overrides, setOverrides] = useState<{ role: string; until?: string }[]>([])
  const [runnerEvents, setRunnerEvents] = useState<RunnerEventLine[]>([])
  const loadRef = useRef<(() => void) | null>(null)
  const refresh = useCallback(() => { loadRef.current?.() }, [])

  useEffect(() => {
    if (!booted) return
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const load = () => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      const signal = request.signal
      Promise.all([
        client.getAgents({ signal }),
        client.getSnapshot({ signal }),
        client.getSettings({ signal }).catch(() => null),
        client.getModels({ signal }).catch(() => null),
      ]).then(([agentsBody, snapshot, settings, models]) => {
        if (!live || id !== reqId) return
        const snap = snapshot as Snapshot & { shellStatus?: { overrides?: { role: string; until?: string }[] }; views: Snapshot["views"] & { agents?: { roles?: { role?: string; name?: string; dailyLimit?: number | null; startsToday?: number | null }[] }; todayFacts?: { failures?: number; failureNote?: string }; activity?: { events?: { verb?: string; ts?: string; t?: string; sentence?: string; detail?: string }[] } } }
        const rows = agentsBody.agents ?? []
        const facts = snap.views.todayFacts
        setAgents(rows)
        setSummary(extractAgentsSummary({
          live: rows,
          runner: snap.runner,
          roles: (snap.views.agents?.roles ?? []).map((row) => ({ name: row.name || row.role, dailyLimit: row.dailyLimit, startsToday: row.startsToday })),
          failuresToday: facts?.failures,
          failureNote: facts?.failureNote,
        }))
        setFallbacks(fallbackCountsFor(settings, models))
        setOverrides(snap.shellStatus?.overrides ?? models?.overrides ?? [])
        const activity = (snap.views.activity?.events ?? []).filter((row) => (row.verb ?? "").startsWith("runner_")).slice(-8)
        setRunnerEvents(formatRunnerEvents(activity.map((row) => ({ verb: row.verb, t: row.t || row.ts, sentence: row.sentence, detail: row.detail }))))
        setError(null)
        setLoading(false)
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || reason instanceof ApiError && reason.kind === "aborted") return
        setError(reason instanceof Error ? reason.message : "Request failed")
        setLoading(false)
      })
    }
    loadRef.current = load
    load()
    return () => { live = false; loadRef.current = null; inFlight?.abort() }
  }, [client, booted])

  useEffect(() => {
    if (!token) return
    const ctrl = new AbortController()
    void subscribeLive({
      baseUrl: active.baseUrl,
      token,
      signal: ctrl.signal,
      onEvent: (event) => { if (event.type === "changed" || event.type === "reset" || event.type === "activity") loadRef.current?.() },
      onPoll: () => { loadRef.current?.() },
    })
    return () => { ctrl.abort() }
  }, [active.baseUrl, token])

  return { loading, error, agents, summary, fallbacks, overrides, runnerEvents, refresh }
}
