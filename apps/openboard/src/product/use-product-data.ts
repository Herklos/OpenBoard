import { useCallback, useEffect, useRef, useState } from "react"
import type { ContextPayload, ContextSuggestion, DecisionItem, RuleItem, RulesPayload, SignalItem, StatsPayload } from "@openboard/api"
import { waitForAction } from "../board/card-model"
import { useInstances } from "../instances/context"
import { aborted, errMsg, notifyRecovered, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import type { ContextScan } from "./context-model"
import { actionResultError, buildStatsSummary, normalizeStatsSince, summarizeContextRules, type ProductScreen, type StatsSince, type StatsSummary } from "./model"

const dropped = (error: unknown) => Boolean(error && typeof error === "object" && (error as { kind?: string }).kind === "network")

type RulesBody = RulesPayload & { scan?: ContextScan; otherScanBusy?: boolean }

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
  rulesScan: ContextScan
  rulesOtherBusy: boolean
  pendingCount: number
  busyId: string | null
  actionError: string | null
  rowErrors: Record<string, string>
  contextVersion: number
  rulesVersion: number
  rulesRev: string
  refresh: () => void
  decide: (id: string, action: string, body?: Record<string, unknown>) => Promise<boolean>
  deleteNote: (id: string) => Promise<void>
  postSignal: (id: string, body: Record<string, unknown>) => Promise<boolean>
}

export function useProductData(screen: ProductScreen, signalStatus: string, decisionStatus: string): ProductData {
  const { client, booted, generation } = useInstances()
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
  const [rulesScan, setRulesScan] = useState<ContextScan>({ state: "idle" })
  const [rulesOtherBusy, setRulesOtherBusy] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [contextVersion, setContextVersion] = useState(0)
  const [rulesVersion, setRulesVersion] = useState(0)
  const [rulesRev, setRulesRev] = useState("0")
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown> | undefined) | null>(null)
  const jobIdRef = useRef(0)
  const busyRef = useRef<string | null>(null)
  const contextHold = useRef<ContextPayload | null>(null)
  const rulesHold = useRef<RulesPayload | null>(null)
  const lastGenRef = useRef(generation)
  const refresh = useCallback(() => { loadRef.current?.() }, [])

  useEffect(() => {
    if (lastGenRef.current !== generation) {
      lastGenRef.current = generation
      contextHold.current = null
      rulesHold.current = null
      setSignals([]); setSignalCounts({}); setDecisions([]); setDecisionCounts({})
      setContext(null); setRules([]); setRuleSuggestions([]); setRuleRefused([])
      setRulesScan({ state: "idle" }); setRulesOtherBusy(false); setPendingCount(0)
      setError(null); setActionError(null); setRowErrors({}); setLoading(true)
    }
    if (!booted) return
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    let retries = 0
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
        setContextVersion(body.version ?? 0)
        setPendingCount(summarizeContextRules(body, rulesHold.current).pendingSuggestionCount)
      })
      jobs.push(contextJob.catch((reason: unknown) => {
        if (aborted(reason) || !live || id !== reqId) throw reason
        if (screen === "context") {
          contextHold.current = null
          setContext(null)
          throw reason instanceof Error && reason.message ? reason : new Error("Could not load context.")
        }
      }))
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
        jobs.push(client.getRules({ signal }).then((body: RulesBody) => {
          if (!live || id !== reqId) return
          rulesHold.current = body
          setRules(body.rules ?? [])
          setRuleSuggestions(body.suggestions ?? [])
          setRuleRefused(body.refused ?? [])
          setRulesScan(body.scan ?? { state: "idle" })
          setRulesOtherBusy(body.otherScanBusy === true)
          setRulesVersion(body.versionNum ?? 0)
          setRulesRev(body.version ?? "0")
          setPendingCount(summarizeContextRules(contextHold.current ?? {}, body).pendingSuggestionCount)
        }))
      }
      return Promise.all(jobs).then(() => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        retries = 0
        setError(null)
        setLoading(false)
        notifyRecovered(jobIdRef.current)
      }).catch((reason: unknown) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery, reason); return }
        if (aborted(reason) && signal.aborted) { staleRecovery(asRecovery, reason); return }
        if ((aborted(reason) || dropped(reason)) && retries < 3) { retries += 1; void load(asRecovery); return }
        if (aborted(reason)) { staleRecovery(asRecovery, reason); return }
        setError(errMsg(reason))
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
    jobIdRef.current = job.id
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
      off()
      job.stop()
    }
  }, [generation, client, booted, screen, signalStatus, decisionStatus])

  const postBody = useCallback(async (id: string, body: Record<string, unknown>, row = false) => {
    if (busyRef.current) return false
    busyRef.current = id
    setBusyId(id)
    setActionError(null)
    if (row) setRowErrors((prev) => (prev[id] ? { ...prev, [id]: "" } : prev))
    try {
      const result = await client.postAction(body)
      const failed = actionResultError(result)
      if (failed) {
        const stale = result.code === "stale" || /stale|changed since/i.test(`${result.outcome || ""}${failed}`)
        const target = String((body.expect as { target?: string } | undefined)?.target || "")
        const msg = stale ? `${target === "rule" ? "Rules" : "Context"} changed since you opened this. Reload` : failed
        if (row) setRowErrors((prev) => ({ ...prev, [id]: msg }))
        else setActionError(msg)
        return false
      }
      if (row && result.requestId) {
        const o = await waitForAction(() => client.getInbox(), result.requestId)
        if (!o.ok && o.code !== "pending" && o.code !== "timeout") {
          setRowErrors((prev) => ({ ...prev, [id]: o.reason || "Action failed" }))
          return false
        }
      }
      if (row) setRowErrors((prev) => { if (!prev[id]) return prev; const next = { ...prev }; delete next[id]; return next })
      loadRef.current?.()
      return true
    } catch (reason: unknown) {
      const msg = errMsg(reason)
      if (row) setRowErrors((prev) => ({ ...prev, [id]: msg }))
      else setActionError(msg)
      return false
    } finally {
      busyRef.current = null
      setBusyId(null)
    }
  }, [client])

  const decide = useCallback(async (id: string, action: string, body: Record<string, unknown> = {}) => {
    const ok = await postBody(id, { action, id, ...body }, true)
    if (!ok) return false
    const target = String((body.expect as { target?: string } | undefined)?.target || "")
    const kind = action === "suggestion.note" ? "note" : action === "suggestion.cancel_revision" ? "cancel" : action === "suggestion.restore" ? "restore" : "gone"
    const pendingOf = async (): Promise<ContextSuggestion[]> => {
      if (target === "rule" || (!target && [...(rulesHold.current?.suggestions ?? []), ...(rulesHold.current?.refused ?? [])].some((row) => row.id === id))) {
        return (await client.getRules()).suggestions ?? []
      }
      return (await client.getContext()).suggestions ?? []
    }
    for (let i = 0; i < 20; i++) {
      const left = await pendingOf()
      const hit = left.find((row) => row.id === id)
      const ready = kind === "note" || kind === "cancel" ? hit?.status === (kind === "note" ? "revising" : "pending") : kind === "restore" ? Boolean(hit) : !hit
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    loadRef.current?.()
    return true
  }, [postBody, client])

  const deleteNote = useCallback(async (id: string) => {
    await postBody(id, { action: "note_delete", id })
  }, [postBody])

  const stale = lastGenRef.current !== generation
  return stale
    ? { loading: true, error: null, writeMode: false, signals: [], signalCounts: {}, decisions: [], decisionCounts: {}, context: null, rules: [], ruleSuggestions: [], ruleRefused: [], rulesScan: { state: "idle" }, rulesOtherBusy: false, pendingCount: 0, busyId: null, actionError: null, rowErrors: {}, contextVersion: 0, rulesVersion: 0, rulesRev: "0", refresh, decide, deleteNote, postSignal: postBody }
    : { loading, error, writeMode, signals, signalCounts, decisions, decisionCounts, context, rules, ruleSuggestions, ruleRefused, rulesScan, rulesOtherBusy, pendingCount, busyId, actionError, rowErrors, contextVersion, rulesVersion, rulesRev, refresh, decide, deleteNote, postSignal: postBody }
}

export type StatsData = {
  loading: boolean
  error: string | null
  since: StatsSince
  summary: StatsSummary | null
}

export function useStatsData(since: StatsSince): StatsData {
  const { client, booted, generation } = useInstances()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<StatsSummary | null>(null)
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  const lastGenRef = useRef(generation)

  useEffect(() => {
    if (lastGenRef.current !== generation) {
      lastGenRef.current = generation
      setSummary(null); setError(null); setLoading(true)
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
      return client.getStats({ since: normalizeStatsSince(since), signal: request.signal }).then((body: StatsPayload) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        setSummary(buildStatsSummary(body))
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
      if (event.type === "changed" || event.type === "poll" || event.type === "inbox") void loadRef.current?.()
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
  }, [generation, client, booted, since])

  const stale = lastGenRef.current !== generation
  return { loading: stale || loading, error: stale ? null : error, since, summary: stale ? null : summary }
}
