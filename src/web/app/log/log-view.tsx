import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { getJson, offline, revision } from "../data.ts"
import { Drawer, logBones } from "../ui/drawer.tsx"
import { logHello, onLog, type LogBusEvent } from "./bus.ts"
import { copyText, el } from "./copy.ts"
import { applyLog, deletedNote, elapsedMs, exportMarkdown, freshToolFails, gateNote, headerMeta, liveOutcome, LOG_ERR, LOG_LEG, LOG_RO, mergeFetched, mergeSse } from "./log-state.ts"
import { backLog } from "./open.ts"
import { LogBlocks } from "./parts.tsx"
import { BTN, DIV, ERR, FAIL, formatMs, LOAD, MISS, READY, RUN, SP } from "./tools.ts"

import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"
import { AH } from "./dom.tsx"

const MARK = "openboard-log-view"
const SEC = "btn btn-secondary"
const GHOST = "btn btn-ghost "
type Page = { id: string; head: TranscriptHead; gates: { text: boolean; reasoning: boolean; output: boolean }; readOnly: boolean; lines: LogLine[]; next: number; legacy: boolean; capped: boolean; more?: boolean; reset?: boolean }
const note = (text: string) => el("p", "sln", text)
const press = (cls: string, onClick: () => void, label: string, ...kids: (string | number)[]) => h(BTN, { type: BTN, class: cls, "aria-label": label || undefined, onClick }, ...kids)

export function LogView(props: { session: string; card: string; onClose: () => void }) {
  const [phase, setPhase] = useState<typeof LOAD | typeof ERR | typeof MISS | typeof READY>(LOAD)
  const [page, setPage] = useState<Page | null>(null)
  const [lines, setLines] = useState<LogLine[]>([])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [live, setLive] = useState("")
  const [keep, setKeep] = useState(14)
  const [follow, setFollow] = useState(true)
  const [unread, setUnread] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [when, setWhen] = useState("")
  const box = useRef<HTMLDivElement>(null)
  const z = useRef({ n: 0, l: [] as LogLine[], f: null as Set<string> | null, b: true, t: 0, p: LOAD as string, d: [] as LogBusEvent[], s: false, v: 0, i: props.session, q: 0, leg: false, said: false }).current
  z.i = props.session
  const stale = () => z.s || z.i !== props.session
  const go = (next: typeof phase) => { z.p = next; setPhase(next) }
  const boom = (error: unknown) => {
    if (stale()) return
    if (error instanceof Error && error.message === "404") {
      const days = (error as { keepDays?: number }).keepDays
      setKeep(typeof days === "number" ? days : 14)
      setWhen(new Date().toISOString().slice(0, 10))
      go(MISS)
      return
    }
    if (z.l.length || z.p === READY) return
    go(ERR)
  }
  const applyEvent = (event: LogBusEvent) => {
    const merged = mergeSse(z.n, z.l, event)
    if (merged.refetch) return true
    z.l = merged.lines
    z.n = merged.cursor
    return false
  }
  const take = async (after: number, replace: boolean) => {
    const mine = ++z.q
    let from = after
    for (let hop = 0; hop < 32; hop++) {
      const body = await getJson(`/api/session/${encodeURIComponent(props.session)}/log?after=${from}`) as Page
      if (stale() || mine !== z.q) return
      setPage(body)
      const merged = mergeFetched(z.n, z.l, from, body, hop === 0 && replace, z.leg)
      z.leg = body.legacy
      if (merged.retry) { from = merged.cursor; continue }
      z.l = merged.lines
      z.n = merged.cursor
      if (z.d.splice(0).some(applyEvent)) { from = z.n; continue }
      setLines(z.l)
      go(READY)
      if (merged.stop || !body.more || body.next === from) break
      from = body.next
    }
  }
  useEffect(() => {
    z.s = false
    z.b = true
    z.f = null
    z.said = false
    z.leg = false
    go(LOAD)
    z.d = []
    z.l = []; setLines([]); setPage(null); z.n = 0
    const unlisten = onLog((ev) => {
      if (ev.session !== z.i) return
      if (z.p !== READY) { z.d.push(ev); return }
      if (applyEvent(ev)) { void take(z.n, false).catch(boom); return }
      setLines(z.l)
    })
    void take(0, true).catch(boom)
    return () => { z.s = true; unlisten() }
  }, [props.session])
  useEffect(() => {
    if (z.b) { z.b = false; return }
    if (phase !== READY) return
    void take(z.n, false).catch(boom)
  }, [logHello.value, revision.value, phase])
  const head = page?.head
  const state = head?.state
  const ended = Boolean(state && state !== RUN)
  const parts = applyLog(lines, ended)
  const running = state === RUN && !offline.value
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [running])
  const onKeyDown = (event: { key: string }) => {
    if (event.key !== "End") return
    const node = box.current
    if (!node) return
    node.scrollTop = node.scrollHeight
    z.t = node.scrollTop
    setFollow(true)
    box.current?.focus()
  }
  const onScroll = () => {
    const node = box.current
    if (!node) return
    const top = node.scrollTop
    if (node.scrollHeight - top - node.clientHeight <= 48) setFollow(true)
    else if (top + 1 < z.t) setFollow(false)
    z.t = top
  }
  const shown = page?.gates.text === false ? parts.filter((part) => part.k !== "text") : parts
  useEffect(() => {
    const delta = shown.length - z.v
    z.v = shown.length
    if (follow) {
      setUnread(0)
      const pin = () => { const live = box.current; if (live) live.scrollTop = live.scrollHeight }
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(pin)
      else pin()
      return
    }
    if (delta > 0) setUnread((n) => n + delta)
  }, [shown.length, follow])
  useEffect(() => {
    if (phase !== READY) return
    const hit = freshToolFails(z.f, shown)
    z.f = new Set(hit.ids)
    if (hit.text) { if (state !== RUN) z.said = true; setLive(hit.text); return }
    if (head && state !== RUN && !z.said) {
      z.said = true
      let how = ""
      for (const part of shown) if (part.k === "milestone") {
        if (part.x.startsWith("Submitted")) how = "submit"
        else if (part.x.startsWith("Verified")) how = "verify"
        else if (part.x.startsWith("Answered")) how = "answer"
      }
      setLive(liveOutcome(head.role || "agent", state, head.card || props.card, how))
    }
  }, [shown, phase, state])
  const title = head ? `${head.role || "agent"} on ${head.card || props.card || "a card"}` : "Session log"
  const dur = elapsedMs(head?.startedAt, head?.endedAt, running, now)
  const meta = head ? headerMeta(head, dur !== undefined ? formatMs(dur) : "", lines) : ""
  const gates = page ? gateNote(page.gates) : ""
  const pill = running ? "Running" : state === FAIL ? "Failed" : state === "advanced" || state === "done" ? "Advanced" : "Ended"
  const ready = phase === READY
  const miss = phase === MISS
  const pillCls = "pill pill-" + (running ? "accent" : state === FAIL ? "danger" : "neutral")
  const toggle = (id: string, tail?: boolean) => setOpen((cur) => {
    const next = new Set(cur)
    if (next.has(id)) next.delete(id)
    else { next.add(id); if (!tail) setFollow(false) }
    return next
  })
  return h(Drawer, { title, labelledBy: "log-title", focusSelector: "#log-title", view: "log", onClose: props.onClose, children: [
    h(DIV, { class: "drawer-head", "data-marker": MARK },
      el(DIV, "drawer-idrow",
        props.card ? press("linkish", () => { backLog(); document.getElementById("card-title")?.focus() }, "", "‹ ", props.card) : null,
        el(SP, "meta", [head?.role, props.session].filter(Boolean).join(" · ")),
        press(GHOST + "btn-icon", props.onClose, "Close", "×"),
      ),
      h("h2", { id: "log-title", class: "drawer-title", tabIndex: -1 }, phase === LOAD ? "Session log" : title),
      miss ? el(DIV, "drawer-state", el(SP, "pill pill-neutral", "Ended"), h(SP, null, when))
        : ready && head ? el(DIV, "drawer-state", offline.value ? null : el(SP, pillCls, running ? h(SP, { class: "dot", ...AH }) : null, pill), h(SP, null, meta))
        : null,
    ),
    h("p", { class: "vh", role: "status", "aria-live": "polite" }, live),
    h(DIV, { class: "drawer-body", ref: box, tabIndex: 0, "aria-label": "Session log", onScroll, onKeyDown },
      phase === ERR ? el("p", "callout callout-danger", LOG_ERR, " ", press(SEC, () => { z.d = []; go(LOAD); void take(0, true).catch(boom) }, "", "Retry"))
      : phase === MISS ? el(DIV, "callout", h("strong", null, "This log was deleted."), h(SP, null, deletedNote(keep)))
      : !ready ? logBones() : [
        gates ? note(gates) : null,
        page?.readOnly ? note(LOG_RO) : null,
        page?.legacy ? note(LOG_LEG) : null,
        LogBlocks(shown, Boolean(page?.legacy), Boolean(page?.gates.output), open, toggle, running ? now : 0),
        running && shown.length ? el("p", "working", "● Working…") : null,
        running && !shown.length ? h(DIV, null, head?.model ? note(`Started with ${head.model}`) : null, el("p", "working", "● Starting… The agent hasn't written anything yet.")) : null,
      ],
    ),
    el(DIV, "drawer-foot",
      running && !follow ? press("jump", () => { setFollow(true); setUnread(0); setTimeout(() => box.current?.focus()) }, "", unread > 0 ? `Jump to latest · ${unread} new` : "Jump to latest") : null,
      press(SEC, () => { void copyText(exportMarkdown(head ?? {}, shown, lines, meta), "Log copied.") }, "", "Copy log"),
      page?.id === props.session ? press(GHOST + "quiet", () => { void copyText(`opencode session export '${props.session.replace(/'/g, `'\\''`)}'`, "Command copied.") }, "", "Copy CLI") : null,
    ),
  ] })
}
