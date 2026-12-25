import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import type { InboxItem } from "@openboard/api"
import { useInstances } from "../../instances/context"
import { subscribeBoardLive } from "../../instances/recovery"
import { extractQueuedItems, extractRefusedItems, type RefusedItem } from "../../needs/model"
import { mapDecisionFault, type DecisionFault } from "./fault"
import { decisionOf, type DecisionAction, type DecisionKind } from "./state"

export type DecisionCallout = {
  tone: "accent" | "danger" | "ok" | "warn"
  alert: boolean
  title: string
  body: string
  command: boolean
  undo?: boolean
  action?: DecisionFault["action"]
  actionLabel?: string
  details?: string
}
export type DecisionHold = { action: DecisionAction; offline: boolean }
export type DecisionView = {
  live: string
  pill: { text: string; tone: "accent" | "neutral" | "warn" | "ok" | "danger" } | null
  callout: DecisionCallout | null
  hold: DecisionHold | null
  retry: { id: string; label: string } | null
  fault: DecisionFault | null
  mark: (action: DecisionAction) => void
  noteQueued: (requestId: string) => void
  fail: (input: { status?: number; code?: string; outcome?: string; message?: string; sentence?: string }) => void
  clearFault: () => void
  undo: () => void
}

type Stamp = { requestId: string; age: number; at: number }
const NR = "Needs review"
const holding = (k: DecisionKind) => k === "queued" || k === "slow" || k === "offline"
const isAct = (a?: string): a is DecisionAction => a === "approve" || a === "reject"
const ok = (a: DecisionAction) => a === "approve"
const noun = (a: DecisionAction) => (ok(a) ? "Approval" : "Rejection")
const done = (a: DecisionAction) => (ok(a) ? "Approved" : "Rejected")
const moved = (a: DecisionAction, b: string) => (ok(a) ? `Moved to ${b}.` : `Moved back to ${b}.`)
const call = (tone: DecisionCallout["tone"], alert: boolean, title: string, body: string, extra: Partial<DecisionCallout> = {}): DecisionCallout =>
  ({ tone, alert, title, body, command: false, ...extra })
const grow = (id: string, items: InboxItem[], stamp: { current: Stamp | null }): InboxItem[] => items.map((row) => {
  if (row.state !== "queued" || row.targetId !== id || !isAct(row.action)) return row
  const age = row.ageMs ?? 0, now = Date.now(), prev = stamp.current
  if (!prev || prev.requestId !== row.requestId || age > prev.age + (now - prev.at)) stamp.current = { requestId: String(row.requestId), age, at: now }
  const base = stamp.current!
  return { ...row, ageMs: base.age + (now - base.at) }
})

export function useDecision(id: string, badge: string): DecisionView {
  const { client, token } = useInstances()
  const [items, setItems] = useState<InboxItem[]>([])
  const [refused, setRefused] = useState<RefusedItem[]>([])
  const [alive, setAlive] = useState(true)
  const [sent, setSent] = useState<{ action: DecisionAction; at: number } | null>(null)
  const [applied, setApplied] = useState<{ action: DecisionAction; badge: string } | null>(null)
  const [fault, setFault] = useState<DecisionFault | null>(null)
  const [live, setLive] = useState("")
  const [tick, setTick] = useState(0)
  const prev = useRef<{ kind: DecisionKind; action: DecisionAction }>({ kind: "idle", action: "approve" })
  const pending = useRef<{ action: DecisionAction; at: number } | null>(null)
  const stamp = useRef<Stamp | null>(null)
  const queuedId = useRef<string | null>(null)
  const undoWanted = useRef(false)
  const card = useRef(id)
  const switched = card.current !== id
  if (switched) { card.current = id; pending.current = null; queuedId.current = null; undoWanted.current = false }
  const sentNow = switched ? null : sent
  const appliedNow = switched ? null : applied
  const liveNow = switched ? "" : live
  const faultNow = switched ? null : fault

  useEffect(() => {
    stamp.current = null
    queuedId.current = null
    undoWanted.current = false
    prev.current = { kind: "idle", action: "approve" }
    pending.current = null
    setSent(null); setApplied(null); setLive(""); setFault(null)
  }, [id])

  useEffect(() => {
    if (!token || !id) return
    let stop = false
    const load = () => {
      void client.getInbox().then((inbox) => {
        if (stop) return
        setItems(extractQueuedItems(inbox).concat(inbox.items.filter((row) => row.state === "done" || row.state === "applied")))
        setRefused(extractRefusedItems(inbox))
        setAlive((inbox as { writer?: { alive?: boolean } }).writer?.alive === true)
      }).catch(() => {})
    }
    load()
    const off = subscribeBoardLive((e) => {
      if (e.type === "changed" || e.type === "inbox" || e.type === "poll" || e.type === "reset") load()
    })
    return () => { stop = true; off() }
  }, [client, token, id])

  const raw = decisionOf({ id, items: grow(id, items, stamp), refused, writerAlive: alive, sentAt: sentNow?.at, awaiting: badge === NR, now: Date.now() })
  let kind = raw.kind
  let action = raw.kind === "idle" ? (sentNow?.action ?? raw.action) : raw.action
  if (sentNow && raw.kind === "idle" && badge === NR && Date.now() - sentNow.at < 5000) {
    kind = alive ? "queued" : "offline"
    action = sentNow.action
  }
  void tick
  useEffect(() => {
    if (!sentNow) return
    if (badge !== NR || raw.kind === "refused") { setSent(null); return }
    if (raw.kind !== "idle") return
    const timer = setTimeout(() => setSent(null), Math.max(0, 5000 - (Date.now() - sentNow.at)))
    return () => clearTimeout(timer)
  }, [sentNow, badge, raw.kind, id])
  useEffect(() => {
    const row = items.find((item) => item.state === "queued" && item.targetId === id && isAct(item.action))
    if (!row || !alive) return
    const st = stamp.current
    const age = st && st.requestId === row.requestId ? st.age + (Date.now() - st.at) : (row.ageMs ?? 0)
    if (age >= 10000) return
    const timer = setTimeout(() => setTick((v) => v + 1), 10000 - age)
    return () => clearTimeout(timer)
  }, [id, items, alive, tick])
  useEffect(() => {
    if (holding(kind)) pending.current = { action, at: sentNow?.at ?? pending.current?.at ?? Date.now() }
    else if (kind === "refused" && pending.current) {
      const sentAge = Date.now() - pending.current.at
      if (refused.some((row) => row.target === id && isAct(row.action) && row.ageMs <= 600000 && row.ageMs <= sentAge)) pending.current = null
    }
    const was = prev.current, remembered = pending.current
    if (remembered && kind === "idle" && badge !== NR) {
      pending.current = null
      setApplied({ action: remembered.action, badge })
      setLive(`${done(remembered.action)}. ${moved(remembered.action, badge)}`)
    } else if (kind === "queued" && was.kind !== "queued" && was.kind !== "slow") setLive(`${noun(action)} sent.`)
    else if (kind === "offline" && was.kind !== "offline") setLive(`${noun(action)} saved. It applies when the board server starts.`)
    else if (kind === "refused" && was.kind !== "refused") setLive(`${noun(action)} didn\u2019t apply. ${raw.reason ?? ""}`)
    prev.current = { kind, action }
  }, [kind, action, badge, raw.reason, id, sentNow, refused])
  const hold = holding(kind)
  useLayoutEffect(() => {
    if (!appliedNow || hold) return
    if (Platform.OS !== "web" || typeof document === "undefined") return
    let stop = false
    const place = () => {
      if (stop) return
      const root = document.querySelector?.(".drawer")
      const active = document.activeElement
      const inside = active instanceof Node && Boolean(root?.contains(active))
      const foot = inside && typeof (active as Element).closest === "function" && Boolean((active as Element).closest(".drawer-foot"))
      if (!inside || foot) document.getElementById?.("card-title")?.focus({ preventScroll: true })
    }
    place()
    let inner = 0
    const raf = typeof requestAnimationFrame === "function"
    const outer = raf ? requestAnimationFrame(() => { place(); inner = requestAnimationFrame(place) }) : 0
    let tries = 0
    const timer = typeof window !== "undefined" ? window.setInterval(() => {
      tries += 1; place()
      if (document.activeElement?.id === "card-title" || tries >= 25) window.clearInterval(timer)
    }, 40) : 0
    return () => {
      stop = true
      if (raf) { cancelAnimationFrame(outer); cancelAnimationFrame(inner) }
      if (typeof window !== "undefined") window.clearInterval(timer)
    }
  }, [appliedNow, hold])
  const showApplied = Boolean(appliedNow) && kind === "idle" && !faultNow
  const pill = faultNow
    ? { text: faultNow.code === "already_queued" ? "Rejected" : badge || "Needs me", tone: faultNow.tone === "warn" ? "warn" as const : faultNow.tone === "danger" ? "danger" as const : "neutral" as const }
    : kind === "queued" || kind === "slow"
      ? { text: "Needs me", tone: "warn" as const }
      : kind === "offline"
        ? { text: `${done(action)} · waiting`, tone: "warn" as const }
        : showApplied && appliedNow
          ? { text: "Done", tone: "ok" as const }
          : null
  const callout = faultNow
    ? call(faultNow.tone, true, faultNow.title, faultNow.body, {
      action: faultNow.action,
      actionLabel: faultNow.actionLabel,
      details: faultNow.details,
    })
    : kind === "queued" || kind === "slow"
      ? null
      : kind === "offline"
        ? call("accent", false, `${noun(action)} saved · waiting for the board server`, "It applies when the server starts.", { command: true, undo: true })
        : kind === "refused"
          ? call("danger", true, `${noun(action)} didn\u2019t apply`, raw.reason ?? "")
          : showApplied && appliedNow
            ? call("ok", false, `${done(appliedNow.action)} by you`, moved(appliedNow.action, appliedNow.badge))
            : null
  const clearLocal = () => {
    pending.current = null
    stamp.current = null
    queuedId.current = null
    undoWanted.current = false
    setSent(null)
    setFault(null)
  }
  const cancelId = (requestId: string) => {
    void client.cancelQueued(requestId).then(() => {
      setItems((cur) => cur.filter((item) => String(item.requestId) !== requestId))
      clearLocal()
      setLive("Decision undone.")
    }, () => { setLive("Could not undo.") })
  }
  const queuedRequestId = () => {
    const row = items.find((item) => item.state === "queued" && item.targetId === id && isAct(item.action))
    return row ? String(row.requestId) : (queuedId.current ?? stamp.current?.requestId ?? null)
  }
  useEffect(() => {
    if (!undoWanted.current) return
    const requestId = queuedRequestId()
    if (!requestId) return
    undoWanted.current = false
    cancelId(requestId)
  })
  const noteQueued = (requestId: string) => {
    queuedId.current = requestId
    if (undoWanted.current) {
      undoWanted.current = false
      cancelId(requestId)
    }
  }
  const undo = () => {
    const requestId = queuedRequestId()
    if (requestId) {
      cancelId(requestId)
      return
    }
    undoWanted.current = true
  }
  return {
    live: liveNow,
    pill,
    callout,
    hold: faultNow ? null : hold && kind !== "offline" ? { action, offline: false } : null,
    retry: faultNow ? null : kind === "refused" ? { id: action, label: `Retry ${ok(action) ? "approval" : "rejection"}` } : null,
    fault: faultNow,
    mark: (next) => { setFault(null); setSent({ action: next, at: Date.now() }) },
    noteQueued,
    fail: (input) => { setSent(null); pending.current = null; setFault(mapDecisionFault(input)) },
    clearFault: () => setFault(null),
    undo,
  }
}
