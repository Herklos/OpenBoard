import { useCallback, useEffect, useRef, useState } from "react"
import type { LiveAgent, Snapshot } from "@openboard/api"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import { useInstances } from "../instances/context"
import { extractAgentsSummary, fallbackCountsFor, formatRunnerEvents, type AgentsSummary, type RunnerEventLine } from "./model"

const EMPTY: AgentsSummary = { runningCount: 0, waitingCount: 0, failedToday: null, runnerOn: false, capText: "n/a", failureNote: "", runningRoles: [], waitingRoles: [] }

export function useAgentsData() {
  const { client, booted, generation } = useInstances()
  const [dataGen, setDataGen] = useState(-1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [agents, setAgents] = useState<LiveAgent[]>([])
  const [avatarSeed, setAvatarSeed] = useState("v1-0000000000000000")
  const [summary, setSummary] = useState<AgentsSummary>(EMPTY)
  const [fallbacks, setFallbacks] = useState<Record<string, number> | null>(null)
  const [overrides, setOverrides] = useState<{ role: string; until?: string }[]>([])
  const [runnerEvents, setRunnerEvents] = useState<RunnerEventLine[]>([])
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  const refresh = useCallback(() => { void loadRef.current?.() }, [])

  useEffect(() => {
    setAvatarSeed("v1-0000000000000000")
    setAgents([])
    setSummary(EMPTY)
    setFallbacks(null)
    setOverrides([])
    setRunnerEvents([])
    setError(null)
    setLoading(true)
    setDataGen(-1)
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
        client.getAgents({ signal }),
        client.getSnapshot({ signal }),
        client.getSettings({ signal }).catch(() => null),
        client.getModels({ signal }).catch(() => null),
      ]).then(([agentsBody, snapshot, settings, models]) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        const snap = snapshot as Snapshot & { shellStatus?: { overrides?: { role: string; until?: string }[] }; views: Snapshot["views"] & { agents?: { roles?: { role?: string; name?: string; dailyLimit?: number | null; startsToday?: number | null }[] }; todayFacts?: { failures?: number; failureNote?: string }; activity?: { events?: { verb?: string; ts?: string; t?: string; sentence?: string; detail?: string }[] } } }
        const rows = agentsBody.agents ?? []
        const facts = snap.views.todayFacts
        setAgents(rows)
        setAvatarSeed(agentsBody.avatarSeed || "v1-0000000000000000")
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
        setDataGen(generation)
        notifyRecovered(jobIdRef.current)
      }).catch((reason: unknown) => {
        if (!live || id !== reqId || aborted(reason)) { staleRecovery(asRecovery, reason); return }
        setError(errMsg(reason))
        setLoading(false)
        setDataGen(generation)
        if (asRecovery) throw reason
      })
    }
    loadRef.current = load
    void load()
    return () => { live = false; loadRef.current = null; inFlight?.abort() }
  }, [client, booted, generation])

  useEffect(() => {
    const off = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "activity" || event.type === "poll") void loadRef.current?.()
    })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    return () => { off(); job.stop() }
  }, [])

  const stale = dataGen !== generation || !booted
  return stale ? { loading: true, error: null, agents: [], avatarSeed: "v1-0000000000000000", summary: EMPTY, fallbacks: null, overrides: [], runnerEvents: [], refresh } : { loading, error, agents, avatarSeed, summary, fallbacks, overrides, runnerEvents, refresh }
}
