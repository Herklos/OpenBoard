import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { getJson, offline, revision } from "../data.ts"
import { clearSession } from "../route.ts"
import { logBones } from "../ui/drawer.tsx"
import { logHello, onLog, type LogBusEvent } from "./bus.ts"
import { copyText, el } from "./copy.ts"
import { applyLog, deletedNote, elapsedMs, exportCommand, exportMarkdown as toMarkdown, freshToolFails, gateNote, headerMeta, jumpText, liveOutcome, LOG_ERR, LOG_LEG, LOG_RO, mergeFetched, mergeSse } from "./log-state.ts"
import { LogBlocks } from "./parts.tsx"
import { BTN, DIV, ERR, FAIL, formatMs, LOAD, MISS, READY, RUN, SP } from "./tools.ts"

import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"

const MARK = "openboard-log-view"
const DR = "drawer-"
const SEC = "btn btn-secondary"
const GHOST = "btn btn-ghost"
const TITLE = "Session log"
const TID = "log-title"
type Page = { id: string; head: TranscriptHead; gates: { text: boolean; reasoning: boolean; output: boolean }; readOnly: boolean; lines: LogLine[]; next: number; legacy: boolean; capped: boolean; more?: boolean; reset?: boolean; gen?: string; fb?: number }
const note = (text: string) => el("p", "sln", text)
const press = (cls: string, onClick: () => void, label: string, ...kids: (string | number)[]) => h(BTN, { type: BTN, class: cls, "aria-label": label || undefined, onClick }, ...kids)

export function LogView(props: { session: string; card: string; onClose: () => void }) {
  const session = props.session, card = props.card
  const [phase, setPhase] = useState<typeof LOAD | typeof ERR | typeof MISS | typeof READY>(LOAD)
  const [page, setPage] = useState<Page | null>(null)
  const [lines, setLines] = useState<LogLine[]>([])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [follow, setFollow] = useState(true)
  const [live, setLive] = useState("")
  const [now, setNow] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const grow = useRef<HTMLDivElement>(null)
  const z = useRef({ n: 0, l: [] as LogLine[], f: null as Set<string> | null, b: true, t: 0, p: LOAD as string, d: [] as LogBusEvent[], s: false, i: session, q: 0, g: false, G: "", u: 0, o: true, a: false, c: 0 } as { n: number; l: LogLine[]; f: Set<string> | null; b: boolean; t: number; p: string; d: LogBusEvent[]; s: boolean; i: string; q: number; g: boolean; G: string; u: number; o: boolean; a: boolean; k: number; w: string; c: number }).current
  z.i = session
  const stale = () => z.s || z.i !== session
  const pin = (node: HTMLElement | null) => { if (node) node.scrollTop = node.scrollHeight }
  const go = (next: typeof phase) => { z.p = next; setPhase(next) }
  const boom = (error: unknown) => {
    if (stale()) return
    if (error instanceof Error && error.message === "404") {
      const days = (error as { keepDays?: number }).keepDays
      z.k = typeof days === "number" ? days : 14
      z.w = new Date().toISOString().slice(0, 10)
      go(MISS)
      return
    }
    if (z.l.length || z.p === READY) return
    go(ERR)
  }
  const applyEvent = (event: LogBusEvent) => {
    const merged = mergeSse(z.n, z.l, event, z.g, z.G)
    z.G = merged.gen
    if (merged.refetch) {
      if (!z.g && merged.cursor === 0 && !merged.lines.length) { z.n = 0; z.l = []; z.u = 0 }
      return true
    }
    z.l = merged.lines
    z.n = merged.cursor
    return false
  }
  const take = async (after: number, replace: boolean) => {
    const mine = ++z.q
    let from = z.g ? 0 : after
    for (let hop = 0; hop < 32; hop++) {
      const prevFb = z.u
      let q = "after=" + from
      if (z.G) q += "&gen=" + encodeURIComponent(z.G)
      if (z.u) q += "&fb=" + z.u
      const body = await getJson(`/api/session/${encodeURIComponent(session)}/log?${q}`) as Page
      if (stale() || mine !== z.q) return
      setPage(body)
      const merged = mergeFetched(z.n, z.l, from, body, hop === 0 && replace, z.g, z.G, z.u)
      z.g = !!body.legacy
      z.G = merged.gen
      z.u = merged.fb
      if (merged.retry) { from = 0; z.n = 0; z.l = merged.lines; z.u = 0; continue }
      z.l = merged.lines
      z.n = merged.cursor
      setLines(merged.lines)
      const pending = z.d.splice(0)
      if (z.g && pending.length) { from = 0; continue }
      if (!z.g && pending.some(applyEvent)) { from = z.n; continue }
      go(READY)
      if (body.more) {
        if (body.next === from && (body.fb ?? prevFb) === prevFb) break
        from = body.next
        continue
      }
      if (merged.stop || body.next === from) break
      from = body.next
    }
  }
  useEffect(() => {
    document.body?.setAttribute?.("data-fx", session + ":" + z.p)
    z.s = false
    z.o = true
    setFollow(true)
    z.b = true
    z.g = false
    z.G = ""
    z.u = 0
    z.f = null
    z.a = false
    z.c = 0
    go(LOAD)
    document.body?.setAttribute?.("data-go", session)
    z.d = []
    z.l = []; setLines([]); setPage(null); z.n = 0
    const unlisten = onLog((ev) => {
      if (ev.session !== z.i) return
      if (z.p !== READY || z.g) { z.d.push(ev); if (z.g) void take(0, true).catch(boom); return }
      if (applyEvent(ev)) { void take(z.n, false).catch(boom); return }
      setLines(z.l.slice())
    })
    void take(0, true).catch(boom)
    return () => { z.s = true; unlisten() }
  }, [session])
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
  const onKeyDown = (event: { key: string; target?: unknown }) => {
    const node = box.current
    if (!node || event.target !== node) return
    if (event.key === "Home" || event.key === "PageUp") { z.o = false; setFollow(false); return }
    if (event.key !== "End") return
    pin(node)
    z.t = node.scrollTop
    z.o = true
    setFollow(true)
    box.current?.focus()
  }
  const onScroll = () => {
    const node = box.current
    if (!node) return
    const top = node.scrollTop
    if (node.scrollHeight - top - node.clientHeight <= 48) { z.o = true; setFollow(true) }
    else if (top + 1 < z.t) { z.o = false; setFollow(false) }
    z.t = top
  }
  const shown = page?.gates.text === false ? parts.filter((part) => part.k !== "text") : parts
  const ticking = running || shown.some((part) => part.k === "tool" && part.s === RUN || part.k === "think" && !part.end)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [ticking])
  const who = head?.role || "agent", on = head?.card || card
  useEffect(() => {
    if (phase !== READY) return
    const hit = freshToolFails(z.f, shown)
    z.f = new Set(hit.ids)
    if (hit.text) { if (state !== RUN) z.a = true; setLive(hit.text); return }
    if (head && state && state !== RUN && !z.a) {
      z.a = true
      let how = ""
      for (const part of shown) if (part.k === "milestone") how = part.x
      setLive(liveOutcome(who, state, on, how))
    }
  }, [shown, phase, state])
  const dur = elapsedMs(head?.startedAt, head?.endedAt, running, now || Date.now())
  const meta = head ? headerMeta(head, dur !== undefined ? formatMs(dur) : "", lines) : ""
  const pill = running ? "Running" : state === FAIL ? "Failed" : state === "advanced" || state === "done" ? "Advanced" : "Ended"
  const pillCls = "pill pill-" + (running ? "accent" : state === FAIL ? "danger" : "neutral")
  const ready = phase === READY
  const cliCmd = ready && session ? exportCommand(session) : ""
  if (follow) z.c = shown.length
  useEffect(() => {
    const node = grow.current
    if (!node || typeof ResizeObserver !== "function") return
    const obs = new ResizeObserver(() => { if (z.o) pin(box.current) })
    obs.observe(node)
    return () => obs.disconnect()
  }, [phase])
  const pulse = () => h("i", { "aria-hidden": "true" })
  const title = head ? who + " on " + on : TITLE
  const gates = page ? gateNote(page.gates) : ""
  const miss = phase === MISS
  const toggle = (id: string, tail?: boolean) => setOpen((cur) => {
    const next = new Set(cur)
    if (next.has(id)) next.delete(id)
    else { next.add(id); if (!tail) { z.o = false; setFollow(false) } }
    return next
  })
  return [
    h(DIV, { class: DR + "head", "data-marker": MARK },
      el(DIV, DR + "idrow",
        card ? press("linkish", () => { clearSession(); document.getElementById("card-title")?.focus() }, "", "‹ " + card) : null,
        el(SP, "meta", [head?.role, session].filter(Boolean).join(" · ")),
        press(GHOST + " btn-icon", props.onClose, "Close", "×"),
      ),
      h("h2", { id: TID, class: DR + "title", tabIndex: -1 }, phase === LOAD ? TITLE : title),
      miss ? el(DIV, DR + "state", el(SP, pillCls, pill), h(SP, null, z.w))
        : ready && head ? el(DIV, DR + "state", offline.value ? null : el(SP, pillCls, running ? h(SP, { class: "dot", "aria-hidden": "true" }) : null, pill), h(SP, null, meta))
        : null,
    ),
    h("span", { class: "sr-only", "aria-live": "polite" }, live),
    h(DIV, { class: DR + "body", ref: box, tabIndex: 0, "aria-label": TITLE, onScroll, onKeyDown },
      h(DIV, { ref: grow },
        phase === ERR ? el("p", "callout callout-danger", LOG_ERR, " ", press(SEC, () => { z.d = []; z.G = ""; z.u = 0; go(LOAD); void take(0, true).catch(boom) }, "", "Retry"))
        : phase === MISS ? el(DIV, "callout", h("strong", null, "This log was deleted."), h(SP, null, deletedNote(z.k)))
        : !ready ? logBones() : [
          [gates, page?.readOnly ? LOG_RO : "", page?.legacy ? LOG_LEG : ""].map((text) => text ? note(text) : null),
          LogBlocks(shown, !!page?.legacy, open, toggle, now),
          running ? shown.length ? el("p", "working", pulse(), "Working…") : h(DIV, null, head?.model ? note("Started with " + head.model) : null, el("p", "working", pulse(), "Starting… The agent hasn't written anything yet.")) : null,
        ],
      ),
    ),
    el(DIV, DR + "foot",
      running && !follow ? press("jump", () => { z.o = true; z.c = shown.length; setFollow(true); pin(box.current); box.current?.focus() }, "", jumpText(z.c, shown.length)) : null,
      ready ? press(SEC, () => { void copyText(toMarkdown(head ?? {}, shown, lines, meta), "Log copied.") }, "", "Copy log") : null,
      cliCmd ? press(GHOST, () => { void copyText(cliCmd, "Command copied.") }, "", "Copy CLI") : null,
    ),
  ]
}
