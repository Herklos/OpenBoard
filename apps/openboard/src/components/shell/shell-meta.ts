import { useEffect, useState } from "react"
import { useInstances } from "../../instances/context"
import { noteShellWrite, readShellWrite, refreshShellMeta, subscribeBoardLive, subscribeShellRefresh, subscribeShellWrite } from "../../instances/recovery"
import { classifyNeedSection, extractNeedsView, extractQueuedItems } from "../../needs/model"
import type { Inbox, Snapshot } from "@openboard/api"

const skippedNeeds = new Set<string>()
const skipEars = new Set<() => void>()

export type NeedsBreakdown = {
  stuckNow: number
  approvals: number
  rejected: number
  unacked: number
  cards: number
  suggestions: number
  badgeCount: number
}

const emptyNeeds: NeedsBreakdown = {
  stuckNow: 0,
  approvals: 0,
  rejected: 0,
  unacked: 0,
  cards: 0,
  suggestions: 0,
  badgeCount: 0,
}

export function skipShellNeed(id: string) {
  if (!id || skippedNeeds.has(id)) return
  skippedNeeds.add(id)
  for (const fn of skipEars) fn()
  refreshShellMeta()
}

function needsBreakdown(snapshot: Snapshot, inbox: Inbox): NeedsBreakdown {
  const view = extractNeedsView(snapshot)
  const items = view.items ?? []
  const queued = new Set(extractQueuedItems(inbox).map((row) => row.targetId).filter((id): id is string => Boolean(id)))
  const itemIds = new Set(items.map((item) => item.id))
  const active = items.filter((item) => !queued.has(item.id) && !skippedNeeds.has(item.id)).length
  for (const id of [...skippedNeeds]) {
    if (queued.has(id) || !itemIds.has(id)) skippedNeeds.delete(id)
  }
  const stuckNow = items.filter((item) => classifyNeedSection(item) === "stuck").length
  const approvals = items.filter((item) => classifyNeedSection(item) === "approval").length
  const rejected = inbox.items.filter((item) => item.state === "refused").length
  const unacked = view.settled?.unacked ?? 0
  const cards = items.length
  const suggestions = view.suggestions?.count ?? 0
  return {
    stuckNow,
    approvals,
    rejected,
    unacked,
    cards,
    suggestions,
    badgeCount: active + rejected,
  }
}

export function useShellMeta(): NeedsBreakdown & { needs: number; write: boolean } {
  const { client, booted, token, active, generation } = useInstances()
  const [meta, setMeta] = useState<NeedsBreakdown>(emptyNeeds)
  const [dataGen, setDataGen] = useState(-1)
  const [write, setWrite] = useState(() => readShellWrite() === true)
  useEffect(() => subscribeShellWrite(setWrite), [])
  useEffect(() => {
    skippedNeeds.clear()
  }, [active.id, generation])
  useEffect(() => {
    setDataGen(-1)
    if (!booted || !token) {
      setMeta(emptyNeeds)
      noteShellWrite(false)
      return
    }
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const load = (attempt = 0) => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      void client.getSnapshot({ signal: request.signal }).then((snapshot) => {
        if (!live || id !== reqId) return
        noteShellWrite(snapshot.write === true)
        return client.getInbox({ signal: request.signal }).then((inbox) => {
          if (!live || id !== reqId) return
          setMeta(needsBreakdown(snapshot, inbox))
          setDataGen(generation)
        })
      }).catch((reason: unknown) => {
        if (!live || id !== reqId) return
        if ((reason as { kind?: string } | null)?.kind === "network" && attempt < 3) {
          load(attempt + 1)
          return
        }
        noteShellWrite(false)
      })
    }
    load()
    const offLive = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "reset" || event.type === "inbox" || event.type === "poll") load()
    })
    const onSkip = () => setMeta((current) => ({
      ...current,
      cards: Math.max(0, current.cards - 1),
      badgeCount: Math.max(0, current.badgeCount - 1),
    }))
    skipEars.add(onSkip)
    const offLocal = subscribeShellRefresh(load)
    return () => {
      live = false
      inFlight?.abort()
      offLive()
      offLocal()
      skipEars.delete(onSkip)
    }
  }, [booted, client, token, generation])
  const stale = dataGen !== generation || !booted || !token
  const shown = stale ? emptyNeeds : meta
  return { ...shown, needs: shown.badgeCount, write: stale ? false : write }
}
