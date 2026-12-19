import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { getJson, offline, revision } from "../data.ts"
import { Drawer, logBones } from "../ui/drawer.tsx"
import { logHello, onLog, type LogBusEvent } from "./bus.ts"
import { copyText, el } from "./copy.ts"
import { applyLog, deletedNote, elapsedMs, exportMarkdown, freshToolFails, gateNote, liveOutcome, LOG_CAP, LOG_ERR, LOG_LEG, LOG_RO, mergeFetched, mergeSse, usageLabel } from "./log-state.ts"
import { armCss, backLog } from "./open.ts"
import { LogBlocks } from "./parts.tsx"
import { BTN, DIV, ERR, FAIL, formatMs, LOAD, MISS, READY, RUN, SP } from "./tools.ts"

import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"

const MARK = "openboard-log-view"
const SEC = "btn btn-secondary"
const GHOST = "btn btn-ghost "
type Page = { id: string; head: TranscriptHead; gates: { text: boolean; reasoning: boolean; output: boolean }; readOnly: boolean; lines: LogLine[]; next: number; legacy: boolean; capped: boolean; more?: boolean }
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
  const [css, setCss] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const box = useRef<HTMLDivElement>(null)
  const z = useRef({ next: 0, lines: [] as LogLine[], fails: null as Set<string> | null, boot: true, top: 0, hello: logHello.value, phase: LOAD as string, held: [] as LogBusEvent[], stop: false, prev: 0, session: props.session }).current
  z.session = props.session
  const stale = () => z.stop || z.session !== props.session
  const go = (next: typeof phase) => { z.phase = next; setPhase(next) }
  const fail = () => { if (!stale()) go(ERR) }
  const applyEvent = (event: LogBusEvent) => {
    const merged = mergeSse(z.next, z.lines, event)
    if (merged.refetch) return true
    z.lines = merged.lines
    z.next = merged.cursor
    return false
  }
  useEffect(() => { let stop = false; void armCss().then(() => { if (!stop) setCss(true) }); return () => { stop = true } }, [])
  const take = async (after: number, replace: boolean) => {
    let from = after
    for (let hop = 0; hop < 32; hop++) {
      const body = await getJson(`/api/session/${encodeURIComponent(props.session)}/log?after=${from}`) as Page
      if (stale()) return
      setPage(body)
      const merged = mergeFetched(z.next, z.lines, from, body, hop === 0 && replace)
      if (merged.retry) { from = merged.cursor; continue }
      z.lines = merged.lines
      z.next = merged.cursor
      if (z.held.splice(0).some(applyEvent)) { from = z.next; continue }
      setLines(z.lines)
      go(READY)
      if (merged.stop || !body.more || body.next === from) break
      from = body.next
    }
  }
  useEffect(() => {
    z.stop = false
    z.boot = true
    z.fails = null
    go(LOAD)
    z.held = []
    z.lines = []; setLines([]); setPage(null); z.next = 0
    const unlisten = onLog((ev) => {
      if (ev.session !== z.session) return
      if (z.phase !== READY) { z.held.push(ev); return }
      if (applyEvent(ev)) { void take(z.next, false).catch(fail); return }
      setLines(z.lines)
    })
    void take(0, true).catch((error: unknown) => {
      if (stale()) return
      const days = (error as { keepDays?: number }).keepDays
      if (error instanceof Error && error.message === "404") { setKeep(typeof days === "number" ? days : 14); go(MISS) }
      else fail()
    })
    return () => { z.stop = true; unlisten() }
  }, [props.session])
  useEffect(() => {
    if (phase !== READY || logHello.value === z.hello) return
    z.hello = logHello.value
    void take(z.next, false).catch(() => {})
  }, [logHello.value, phase])
  useEffect(() => {
    if (z.boot) { z.boot = false; return }
    if (phase !== READY) return
    void take(z.next, false).catch(() => {})
  }, [revision.value])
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
    z.top = node.scrollTop
    setFollow(true)
  }
  const onScroll = () => {
    const node = box.current
    if (!node) return
    const top = node.scrollTop
    if (top < z.top) setFollow(false)
    else if (top > z.top && node.scrollHeight - top - node.clientHeight <= 48) setFollow(true)
    z.top = top
  }
  useEffect(() => {
    const delta = lines.length - z.prev
    z.prev = lines.length
    const node = box.current
    if (follow) {
      setUnread((n) => n ? 0 : n)
      if (node) node.scrollTop = node.scrollHeight
      return
    }
    if (delta > 0) setUnread((n) => n + delta)
  }, [lines.length, follow])
  useEffect(() => {
    if (phase !== READY) return
    const hit = freshToolFails(z.fails, parts)
    z.fails = new Set(hit.ids)
    if (hit.text) setLive(hit.text)
    else if (head && state !== RUN) setLive(liveOutcome(head.role || "agent", state, head.card || props.card))
  }, [parts, phase, state])
  const title = head ? `${head.role || "agent"} on ${head.card || props.card || "a card"}` : "Session log"
  const dur = elapsedMs(head?.startedAt, head?.endedAt, running, now)
  const meta = head ? [head.model, dur !== undefined ? formatMs(dur) : "", head.steps ? `${head.steps} steps` : "", usageLabel(head, lines)].filter(Boolean).join(" · ") : ""
  const gates = page ? gateNote(page.gates) : ""
  const pill = running ? "Running" : state === FAIL ? "Failed" : state === "advanced" || state === "done" ? "Advanced" : "Ended"
  const ready = phase === READY
  return h(Drawer, { title, labelledBy: "log-title", focusSelector: "#log-title", view: "log", onClose: props.onClose, children: [
    h(DIV, { class: "drawer-head", "data-marker": MARK },
      el(DIV, "drawer-idrow",
        props.card ? press("linkish", () => { backLog(); document.getElementById("card-title")?.focus() }, "", "‹ ", props.card) : null,
        el(SP, "meta", [head?.role, props.session].filter(Boolean).join(" · ")),
        press(GHOST + "btn-icon", props.onClose, "Close", "×"),
      ),
      h("h2", { id: "log-title", class: "drawer-title", tabIndex: -1 }, title),
      ready && !offline.value ? el(DIV, "drawer-state", el(SP, `pill ${running ? "pill-accent" : state === FAIL ? "pill-danger" : "pill-neutral"}`, running ? h(SP, { class: "dot", "aria-hidden": "true" }) : null, pill), h(SP, null, meta)) : null,
    ),
    h("p", { class: "vh", role: "status", "aria-live": "polite" }, live),
    h(DIV, { class: "drawer-body", ref: box, tabIndex: 0, "aria-label": "Session log", onScroll, onKeyDown },
      phase === ERR ? h("p", { class: "callout callout-danger" }, LOG_ERR, " ", press(SEC, () => { z.held = []; go(LOAD); void take(0, true).catch(fail) }, "", "Retry"))
      : phase === MISS ? el(DIV, "callout", h("strong", null, "This log was deleted."), h(SP, null, deletedNote(keep)))
      : !ready || !css ? logBones() : [
        gates ? note(gates) : null,
        page?.readOnly ? note(LOG_RO) : null,
        page?.legacy ? note(LOG_LEG) : null,
        page?.capped || parts.some((part) => part.kind === "cap") ? note(LOG_CAP) : null,
        h(LogBlocks, { parts, now: running ? now : 0, legacy: Boolean(page?.legacy), output: Boolean(page?.gates.output), open, onToggle: (id: string) => setOpen((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else { next.add(id); setFollow(false) }; return next }) }),
        running && parts.length ? el("p", "working", "● Working…") : null,
        running && !parts.length ? h(DIV, null, head?.model ? note(`Started with ${head.model}`) : null, el("p", "working", "● Starting… The agent hasn't written anything yet.")) : null,
      ],
    ),
    el(DIV, "drawer-foot",
      running && !follow ? press("jump", () => { setFollow(true); setUnread(0); setTimeout(() => box.current?.focus()) }, "", unread > 0 ? `Jump to latest · ${unread} new` : "Jump to latest") : null,
      press(SEC, () => { void copyText(exportMarkdown(head ?? {}, parts, lines), "Log copied.") }, "", "Copy log"),
      page?.id === props.session ? press(GHOST + "quiet", () => { void copyText(`opencode session export '${props.session.replace(/'/g, `'\\''`)}'`, "Command copied.") }, "", "Copy CLI") : null,
    ),
  ] })
}
