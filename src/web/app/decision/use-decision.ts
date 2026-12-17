import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { inboxItems, inboxRefused, refresh, writerAlive, type InboxItem } from "../data.ts"
import { decisionOf, type DecisionAction, type DecisionKind } from "./state.ts"

export type DecisionCallout = { tone: "accent" | "danger" | "ok"; alert: boolean; title: string; body: string; command: boolean }
export type DecisionHold = { action: DecisionAction; offline: boolean }
export type DecisionView = {
  live: string
  pill: { text: string; tone: "accent" | "neutral" } | null
  callout: DecisionCallout | null
  hold: DecisionHold | null
  retry: { id: string; label: string } | null
  mark: (action: DecisionAction) => void
}

const pendingKind = (kind: DecisionKind) => kind === "queued" || kind === "slow" || kind === "offline"

function grown(id: string, items: InboxItem[], stamp: { current: { requestId: string; age: number; at: number } | null }): InboxItem[] {
  return items.map((row) => {
    if (row.state !== "queued" || row.targetId !== id || (row.action !== "approve" && row.action !== "reject")) return row
    const age = row.ageMs ?? 0
    const now = Date.now()
    const prev = stamp.current
    if (!prev || prev.requestId !== row.requestId || age > prev.age + (now - prev.at)) stamp.current = { requestId: row.requestId, age, at: now }
    const base = stamp.current!
    return { ...row, ageMs: base.age + (now - base.at) }
  })
}

export function useDecision(id: string, badge: string): DecisionView {
  const [sent, setSent] = useState<{ action: DecisionAction; at: number } | null>(null)
  const [applied, setApplied] = useState<{ action: DecisionAction; badge: string } | null>(null)
  const [live, setLive] = useState("")
  const [tick, setTick] = useState(0)
  const prev = useRef<{ kind: DecisionKind; action: DecisionAction }>({ kind: "idle", action: "approve" })
  const pending = useRef<{ action: DecisionAction; at: number } | null>(null)
  const stamp = useRef<{ requestId: string; age: number; at: number } | null>(null)
  const card = useRef(id)
  const switched = card.current !== id
  if (switched) {
    card.current = id
    pending.current = null
  }
  const sentNow = switched ? null : sent
  const appliedNow = switched ? null : applied
  const liveNow = switched ? "" : live
  useEffect(() => {
    stamp.current = null
    prev.current = { kind: "idle", action: "approve" }
    pending.current = null
    setSent(null)
    setApplied(null)
    setLive("")
  }, [id])
  const alive = writerAlive.value
  const raw = decisionOf({
    id,
    items: grown(id, inboxItems.value, stamp),
    refused: inboxRefused.value,
    writerAlive: alive,
    sentAt: sentNow?.at,
    awaiting: badge === "Needs review",
    now: Date.now(),
  })
  let kind = raw.kind
  let action = raw.kind === "idle" ? (sentNow?.action ?? raw.action) : raw.action
  if (sentNow && raw.kind === "idle" && badge === "Needs review" && Date.now() - sentNow.at < 5000) {
    kind = alive ? "queued" : "offline"
    action = sentNow.action
  }
  void tick
  useEffect(() => {
    if (!sentNow) return
    if (badge !== "Needs review" || raw.kind === "refused") { setSent(null); return }
    if (raw.kind !== "idle") return
    const left = 5000 - (Date.now() - sentNow.at)
    const timer = setTimeout(() => setSent(null), Math.max(0, left))
    return () => clearTimeout(timer)
  }, [sentNow, badge, raw.kind, id])
  useEffect(() => {
    const row = inboxItems.value.find((item) => item.state === "queued" && item.targetId === id && (item.action === "approve" || item.action === "reject"))
    if (!row || !writerAlive.value) return
    const age = stamp.current && stamp.current.requestId === row.requestId ? stamp.current.age + (Date.now() - stamp.current.at) : (row.ageMs ?? 0)
    if (age >= 10000) return
    const timer = setTimeout(() => setTick((value) => value + 1), 10000 - age)
    return () => clearTimeout(timer)
  }, [id, inboxItems.value, writerAlive.value, tick])
  useEffect(() => {
    if (pendingKind(kind)) {
      pending.current = { action, at: sentNow?.at ?? pending.current?.at ?? Date.now() }
    } else if (kind === "refused" && pending.current) {
      const sentAge = Date.now() - pending.current.at
      const newer = inboxRefused.value.some((row) => row.target === id && (row.action === "approve" || row.action === "reject") && row.ageMs <= 600000 && row.ageMs <= sentAge)
      if (newer) pending.current = null
    }
    const was = prev.current
    const remembered = pending.current
    if (remembered && kind === "idle" && badge !== "Needs review") {
      pending.current = null
      setApplied({ action: remembered.action, badge })
      setLive(remembered.action === "approve" ? `Approved. Moved to ${badge}.` : `Rejected. Moved back to ${badge}.`)
    } else if (kind === "queued" && was.kind !== "queued" && was.kind !== "slow") {
      setLive(action === "approve" ? "Approval sent." : "Rejection sent.")
    } else if (kind === "offline" && was.kind !== "offline") {
      setLive(action === "approve" ? "Approval saved. It applies when the board server starts." : "Rejection saved. It applies when the board server starts.")
    } else if (kind === "refused" && was.kind !== "refused") {
      const reason = raw.reason ?? ""
      setLive(action === "approve" ? `Approval didn\u2019t apply. ${reason}` : `Rejection didn\u2019t apply. ${reason}`)
    }
    prev.current = { kind, action }
  }, [kind, action, badge, raw.reason, id, sentNow, inboxRefused.value])
  const mark = (next: DecisionAction) => {
    setSent({ action: next, at: Date.now() })
    void refresh()
  }
  const word = action === "approve" ? "Approv" : "Reject"
  const hold = kind === "queued" || kind === "slow" || kind === "offline"
  useLayoutEffect(() => {
    if (!appliedNow || hold) return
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
    const outer = typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => {
      place()
      inner = requestAnimationFrame(place)
    }) : 0
    return () => {
      stop = true
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(outer)
        cancelAnimationFrame(inner)
      }
    }
  }, [appliedNow, hold])
  const showApplied = Boolean(appliedNow) && kind === "idle"
  const pill = kind === "queued" || kind === "slow"
    ? { text: action === "approve" ? "Approving\u2026" : "Rejecting\u2026", tone: "accent" as const }
    : kind === "offline"
      ? { text: action === "approve" ? "Approval saved" : "Rejection saved", tone: "neutral" as const }
      : null
  const callout: DecisionCallout | null = kind === "queued" || kind === "slow"
    ? { tone: "accent", alert: false, title: action === "approve" ? "Approval sent" : "Rejection sent", body: kind === "slow" ? "Taking longer than usual. No need to click again." : "It applies in a few seconds.", command: false }
    : kind === "offline"
      ? { tone: "accent", alert: false, title: "Waiting for the board server", body: "Your decision is saved and applies when it starts. Run openboard up in the project folder.", command: true }
      : kind === "refused"
        ? { tone: "danger", alert: true, title: action === "approve" ? "Approval didn\u2019t apply" : "Rejection didn\u2019t apply", body: raw.reason ?? "", command: false }
        : showApplied && appliedNow
          ? { tone: "ok", alert: false, title: appliedNow.action === "approve" ? "Approved" : "Rejected", body: appliedNow.action === "approve" ? `Moved to ${appliedNow.badge}.` : `Moved back to ${appliedNow.badge}.`, command: false }
          : null
  return {
    live: liveNow,
    pill,
    callout,
    hold: hold ? { action, offline: kind === "offline" } : null,
    retry: kind === "refused" ? { id: action, label: action === "approve" ? "Retry approval" : "Retry rejection" } : null,
    mark,
  }
}
