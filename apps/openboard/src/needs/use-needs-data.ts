import { useCallback, useEffect, useRef, useState } from "react"
import type { InboxItem, NeedItem, NeedsSuggestions, SettledView } from "@openboard/api"
import { actionErrorMessage, createActionGuard } from "../board/card-model"
import { useInstances } from "../instances/context"
import { canDecide } from "../instances/store"
import { aborted, errMsg, notifyRecovered, refreshShellMeta, registerRecoveryJob, staleRecovery, subscribeBoardLive } from "../instances/recovery"
import { extractNeedsView, extractQueuedItems, extractRefusedItems, shouldKeepClickId, type RefusedItem } from "./model"

export type NeedsData = {
  writeMode: boolean
  decideMode: boolean
  loading: boolean
  error: string | null
  busyKey: string | null
  actionError: string | null
  items: NeedItem[]
  suggestions: NeedsSuggestions | null
  settled: SettledView | null
  queued: InboxItem[]
  refused: RefusedItem[]
  refresh: () => void
  runAction: (key: string, payload: Record<string, unknown>, channel?: "pause") => Promise<boolean>
  retryRejected: (id: string) => Promise<void>
  dismissRejected: (id: string) => Promise<void>
  cancelQueued: (id: string) => Promise<void>
  actionsLocked: () => boolean
}

export function useNeedsData(): NeedsData {
  const { client, booted, active, status, generation } = useInstances()
  const [dataGen, setDataGen] = useState(-1)
  const [writeMode, setWriteMode] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [items, setItems] = useState<NeedItem[]>([])
  const [suggestions, setSuggestions] = useState<NeedsSuggestions | null>(null)
  const [settled, setSettled] = useState<SettledView | null>(null)
  const [queued, setQueued] = useState<InboxItem[]>([])
  const [refused, setRefused] = useState<RefusedItem[]>([])
  const loadRef = useRef<((asRecovery?: boolean) => Promise<unknown>) | null>(null)
  const jobIdRef = useRef(0)
  const clickIds = useRef<Map<string, string>>(new Map())
  const guard = useRef(createActionGuard())
  const epochRef = useRef(0)
  const genRef = useRef(generation)
  const dataGenRef = useRef(dataGen)
  genRef.current = generation
  dataGenRef.current = dataGen
  const refresh = useCallback(() => { void loadRef.current?.() }, [])

  useEffect(() => {
    epochRef.current += 1
    clickIds.current.clear()
    setBusyKey(null)
    setWriteMode(false)
    setItems([])
    setSuggestions(null)
    setSettled(null)
    setQueued([])
    setRefused([])
    setError(null)
    setActionError(null)
    setDataGen(-1)
    if (!booted) { loadRef.current = null; setLoading(false); return }
    setLoading(true)
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const load = (asRecovery = false) => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      return Promise.all([
        client.getSnapshot({ signal: request.signal }),
        client.getInbox({ signal: request.signal }),
      ]).then(([snapshot, inbox]) => {
        if (!live || id !== reqId) { staleRecovery(asRecovery); return }
        const view = extractNeedsView(snapshot)
        const fullWrite = snapshot.write === true
        setWriteMode(fullWrite)
        setItems(view.items ?? [])
        setSuggestions(view.suggestions ?? null)
        setSettled(view.settled ?? null)
        setQueued(extractQueuedItems(inbox))
        setRefused(extractRefusedItems(inbox))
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
    return () => {
      live = false
      loadRef.current = null
      inFlight?.abort()
    }
  }, [client, booted, active.id, active.kind, generation])

  useEffect(() => {
    const off = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "reset" || event.type === "inbox" || event.type === "poll") void loadRef.current?.()
    })
    const job = registerRecoveryJob(() => loadRef.current?.(true) ?? Promise.resolve())
    jobIdRef.current = job.id
    return () => { off(); job.stop() }
  }, [])

  const run = useCallback(async (key: string, work: () => Promise<unknown>): Promise<boolean> => {
    const started = guard.current.start(key)
    if (!started) return false
    const epoch = epochRef.current
    setBusyKey(key)
    setActionError(null)
    try {
      const result = await work()
      if (epochRef.current !== epoch) return false
      if (result && typeof result === "object" && "status" in result) {
        const failed = actionErrorMessage(result as { status: number; sentence?: string; outcome: string })
        if (failed) {
          setActionError(failed)
          return false
        }
      }
      loadRef.current?.()
      refreshShellMeta()
      return true
    } catch (reason) {
      if (epochRef.current === epoch && !aborted(reason)) setActionError(errMsg(reason))
      return false
    } finally {
      guard.current.finish(started, key)
      if (epochRef.current === epoch) setBusyKey(null)
    }
  }, [])

  const runAction = useCallback((key: string, payload: Record<string, unknown>, channel?: "pause") => {
    if (dataGenRef.current !== genRef.current) return Promise.resolve(false)
    if (channel === "pause") {
      return run(key, async () => {
        const pause = await client.postSettingsPause({ paused: false })
        const settings = await client.getSettings()
        const record = settings && typeof settings === "object" ? settings as { path?: string; version?: string; values?: Record<string, unknown> } : null
        if (record?.values?.["runner.enabled"] !== false) return pause
        await client.putSettings({
          files: { [record.path ?? ""]: record.version ?? "" },
          changes: [{ key: "runner.enabled", value: true }],
        })
        return pause
      })
    }
    const action = typeof payload.action === "string" ? payload.action : ""
    const idempotent = action === "approve" || action === "reject" || action === "choose"
    return run(key, async () => {
      const epoch = epochRef.current
      let body = payload
      if (idempotent) {
        const given = typeof payload.clickId === "string" && payload.clickId ? payload.clickId : ""
        const clickId = given || clickIds.current.get(key) || (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)
        clickIds.current.set(key, clickId)
        if (!given) body = { ...payload, clickId }
      }
      try {
        const result = await client.postAction(body)
        if (epochRef.current === epoch && idempotent && !shouldKeepClickId(result.status)) clickIds.current.delete(key)
        return result
      } catch (error) {
        if (epochRef.current === epoch && idempotent && !shouldKeepClickId(error)) clickIds.current.delete(key)
        throw error
      }
    })
  }, [client, run])
  const retryRejected = useCallback(async (id: string) => { await run(`retry:${id}`, () => client.retryRejected(id)) }, [client, run])
  const dismissRejected = useCallback(async (id: string) => { await run(`dismiss:${id}`, () => client.dismissRejected(id)) }, [client, run])
  const cancelQueued = useCallback(async (id: string) => { await run(`cancel:${id}`, () => client.cancelQueued(id)) }, [client, run])

  const decideMode = writeMode || (active.kind === "remote" && canDecide(status) && active.serverCanDecide !== false)
  const stale = dataGen !== generation || !booted
  const locked = () => guard.current.locked()
  return stale
    ? { writeMode: false, decideMode: false, loading: true, error: null, busyKey: null, actionError: null, items: [], suggestions: null, settled: null, queued: [], refused: [], refresh, runAction, retryRejected, dismissRejected, cancelQueued, actionsLocked: locked }
    : { writeMode, decideMode, loading, error, busyKey, actionError, items, suggestions, settled, queued, refused, refresh, runAction, retryRejected, dismissRejected, cancelQueued, actionsLocked: locked }
}
