import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, type ContextPayload, type ContextSuggestion, type DecisionItem, type RuleItem, type RulesPayload, type SignalItem, type StatsPayload } from "@openboard/api"
import { useInstances } from "../instances/context"
import { notifyRecovered, registerRecoveryJob, subscribeBoardLive } from "../instances/recovery"
import { actionResultError, buildStatsSummary, normalizeStatsSince, summarizeContextRules, type ProductScreen, type StatsSince, type StatsSummary } from "./model"

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed"
}

function ignored(error: unknown): boolean {
  return error instanceof ApiError && error.kind === "aborted"
}

export type ProductData = {
  loading: boolean
  error: string | null
  writeMode: boolean
  signals: SignalItem[]
  signalCounts: Record<string, number>
  decisions: DecisionItem[]
  decisionCounts: Record<string, number>
  context: ContextPayload | null
  rules: RuleItem[]
  ruleSuggestions: ContextSuggestion[]
  ruleRefused: ContextSuggestion[]
  pendingCount: number
  busyId: string | null
  actionError: string | null
  refresh: () => void
  decide: (id: string, action: "suggestion.approve" | "suggestion.refuse") => Promise<void>
  deleteNote: (id: string) => Promise<void>
  postSignal: (id: string, body: Record<string, unknown>) => Promise<void>
}

export function useProductData(screen: ProductScreen, signalStatus: string, decisionStatus: string): ProductData {
  const { client, booted } = useInstances()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [writeMode, setWriteMode] = useState(false)
  const [signals, setSignals] = useState<SignalItem[]>([])
  const [signalCounts, setSignalCounts] = useState<Record<string, number>>({})
  const [decisions, setDecisions] = useState<DecisionItem[]>([])
  const [decisionCounts, setDecisionCounts] = useState<Record<string, number>>({})
  const [context, setContext] = useState<ContextPayload | null>(null)
  const [rules, setRules] = useState<RuleItem[]>([])
  const [ruleSuggestions, setRuleSuggestions] = useState<ContextSuggestion[]>([])
  const [ruleRefused, setRuleRefused] = useState<ContextSuggestion[]>([])
  const [pendingCount, setPendingCount] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown> | undefined) | null>(null)
  const busyRef = useRef<string | null>(null)
  const contextHold = useRef<ContextPayload | null>(null)
  const rulesHold = useRef<RulesPayload | null>(null)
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
      const jobs: Promise<void>[] = [
        client.getSnapshot({ signal }).then((snapshot) => {
          if (!live || id !== reqId) return
          setWriteMode(snapshot.write === true)
        }),
      ]
      const contextJob = client.getContext({ signal }).then((body) => {
        if (!live || id !== reqId) return
        contextHold.current = body
        setContext(body)
        setPendingCount(summarizeContextRules(body, rulesHold.current).pendingSuggestionCount)
      })
      if (screen === "context") {
        jobs.push(contextJob.catch((reason: unknown) => {
          if (!live || id !== reqId || ignored(reason)) throw reason
          contextHold.current = null
          setContext(null)
          throw reason instanceof Error && reason.message ? reason : new Error("Could not load context.")
        }))
      } else {
        jobs.push(contextJob.catch((reason: unknown) => {
          if (ignored(reason)) throw reason
        }))
      }
      if (screen === "signals") {
        jobs.push(client.getSignals({ status: signalStatus, signal }).then((body) => {
          if (!live || id !== reqId) return
          setSignals(body.items ?? [])
          setSignalCounts(body.counts ?? {})
        }))
      }
      if (screen === "decisions") {
        jobs.push(client.getDecisions({ status: decisionStatus === "all" ? undefined : decisionStatus, signal }).then((body) => {
          if (!live || id !== reqId) return
          setDecisions(body.items ?? [])
          setDecisionCounts(body.counts ?? {})
        }))
      }
      if (screen === "context") {
        jobs.push(client.getRules({ signal }).then((body: RulesPayload) => {
          if (!live || id !== reqId) return
          rulesHold.current = body
          setRules(body.rules ?? [])
          setRuleSuggestions(body.suggestions ?? [])
          setRuleRefused(body.refused ?? [])
          setPendingCount(summarizeContextRules(contextHold.current ?? {}, body).pendingSuggestionCount)
        }))
      }
      return Promise.all(jobs).then(() => {
        if (!live || id !== reqId) return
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
      if (event.type === "changed" || event.type === "poll" || event.type === "inbox") void loadRef.current?.()
    })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
      off()
      job()
    }
  }, [client, booted, screen, signalStatus, decisionStatus])

  const postBody = useCallback(async (id: string, body: Record<string, unknown>) => {
    if (busyRef.current) return
    busyRef.current = id
    setBusyId(id)
    setActionError(null)
    try {
      const result = await client.postAction(body)
      const failed = actionResultError(result)
      if (failed) {
        setActionError(failed)
        return
      }
      loadRef.current?.()
    } catch (reason: unknown) {
      setActionError(message(reason))
    } finally {
      busyRef.current = null
      setBusyId(null)
    }
  }, [client])

  const decide = useCallback(async (id: string, action: "suggestion.approve" | "suggestion.refuse") => {
    await postBody(id, { action, id })
  }, [postBody])

  const deleteNote = useCallback(async (id: string) => {
    await postBody(id, { action: "note_delete", id })
  }, [postBody])

  return { loading, error, writeMode, signals, signalCounts, decisions, decisionCounts, context, rules, ruleSuggestions, ruleRefused, pendingCount, busyId, actionError, refresh, decide, deleteNote, postSignal: postBody }
}

export type StatsData = {
  loading: boolean
  error: string | null
  since: StatsSince
  summary: StatsSummary | null
}

export function useStatsData(since: StatsSince): StatsData {
  const { client, booted } = useInstances()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<StatsSummary | null>(null)
  const loadRef = useRef<(() => void) | null>(null)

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
      client.getStats({ since: normalizeStatsSince(since), signal: request.signal }).then((body: StatsPayload) => {
        if (!live || id !== reqId) return
        setSummary(buildStatsSummary(body))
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
  }, [client, booted, since])

  return { loading, error, since, summary }
}
