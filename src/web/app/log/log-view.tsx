import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { getJson, offline, revision } from "../data.ts"
import { Drawer } from "../ui/drawer.tsx"
import { logHello, onLog, type LogBusEvent } from "./bus.ts"
import { copyText, el } from "./copy.ts"
import { applyLog, deletedNote, elapsedMs, exportMarkdown, freshToolFails, gateNote, liveOutcome, mergeFetched, mergeSse, usageLabel } from "./log-state.ts"
import { backLog } from "./open.ts"
import { LogBlocks } from "./parts.tsx"
import { BTN, DIV, ERR, FAIL, formatMs, LOAD, MISS, READY, RUN, SP } from "./tools.ts"

import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"

const MARK = "openboard-log-view"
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
  const [now, setNow] = useState(() => Date.now())
  const box = useRef<HTMLDivElement>(null)
  const nextRef = useRef(0)
  const linesRef = useRef<LogLine[]>([])
  const knownFails = useRef<Set<string> | null>(null)
  const boot = useRef(true)
  const lastTop = useRef(0)
  const helloSeen = useRef(logHello.value)
  const sessionRef = useRef(props.session)
  sessionRef.current = props.session
  const phaseRef = useRef(phase)
  const heldSse = useRef<LogBusEvent[]>([])
  const stopped = useRef(false)
  const stale = () => stopped.current || sessionRef.current !== props.session
  const go = (next: typeof phase) => { phaseRef.current = next; setPhase(next) }
  const fail = () => { if (!stale()) go(ERR) }
  const applyEvent = (event: LogBusEvent) => {
    const merged = mergeSse(nextRef.current, linesRef.current, event)
    if (merged.refetch) return true
    linesRef.current = merged.lines
    nextRef.current = merged.cursor
    return false
  }
  useEffect(() => {
    if (document.getElementById("lc")) return
    document.head.append(Object.assign(document.createElement("link"), { id: "lc", rel: "stylesheet", href: "/log.css" }))
  }, [])
  const take = async (after: number, replace: boolean) => {
    let from = after
    for (let hop = 0; hop < 32; hop++) {
      const body = await getJson(`/api/session/${encodeURIComponent(props.session)}/log?after=${from}`) as Page
      if (stale()) return
      setPage(body)
      const merged = mergeFetched(nextRef.current, linesRef.current, from, body, hop === 0 && replace)
      if (merged.retry) { from = merged.cursor; continue }
      linesRef.current = merged.lines
      nextRef.current = merged.cursor
      if (heldSse.current.splice(0).some(applyEvent)) { from = nextRef.current; continue }
      setLines(linesRef.current)
      go(READY)
      if (merged.stop || !body.more || body.next === from) break
      from = body.next
    }
  }
  useEffect(() => {
    stopped.current = false
    boot.current = true
    knownFails.current = null
    go(LOAD)
    heldSse.current = []
    linesRef.current = []; setLines([]); setPage(null); nextRef.current = 0
    const unlisten = onLog((ev) => {
      if (ev.session !== sessionRef.current) return
      if (phaseRef.current !== READY) { heldSse.current.push(ev); return }
      if (applyEvent(ev)) { void take(nextRef.current, false).catch(fail); return }
      setLines(linesRef.current)
    })
    void take(0, true).catch((error: unknown) => {
      if (stale()) return
      const days = (error as { keepDays?: number }).keepDays
      if (error instanceof Error && error.message === "404") { setKeep(typeof days === "number" ? days : 14); go(MISS) }
      else fail()
    })
    return () => { stopped.current = true; unlisten() }
  }, [props.session])
  useEffect(() => {
    if (phase !== READY || logHello.value === helloSeen.current) return
    helloSeen.current = logHello.value
    void take(nextRef.current, false).catch(() => {})
  }, [logHello.value, phase])
  useEffect(() => {
    if (boot.current) { boot.current = false; return }
    if (phase !== READY) return
    void take(nextRef.current, false).catch(() => {})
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
    lastTop.current = node.scrollTop
    setFollow(true)
  }
  const onScroll = () => {
    const node = box.current
    if (!node) return
    const top = node.scrollTop
    if (top < lastTop.current) setFollow(false)
    else if (top > lastTop.current && node.scrollHeight - top - node.clientHeight <= 32) setFollow(true)
    lastTop.current = top
  }
  useEffect(() => {
    const node = box.current
    if (!follow || !node) return
    node.scrollTop = node.scrollHeight
  }, [lines.length, follow])
  useEffect(() => {
    if (phase !== READY) return
    const hit = freshToolFails(knownFails.current, parts)
    knownFails.current = new Set(hit.ids)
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
        press("btn btn-ghost btn-icon", props.onClose, "Close", "×"),
      ),
      h("h2", { id: "log-title", class: "drawer-title", tabIndex: -1 }, title),
      ready && !offline.value ? el(DIV, "drawer-state", el(SP, `pill ${running ? "pill-accent" : state === FAIL ? "pill-danger" : "pill-neutral"}`, running ? h(SP, { class: "dot", "aria-hidden": "true" }) : null, pill), h(SP, null, meta)) : null,
    ),
    h("p", { class: "vh", role: "status", "aria-live": "polite" }, live),
    h(DIV, { class: "drawer-body", ref: box, tabIndex: 0, "aria-label": "Session log", onScroll, onKeyDown },
      phase === LOAD ? h(DIV, { class: "skeleton", role: "status", "aria-label": "Loading log" }, h(SP, null), h(SP, null), h(SP, null)) : null,
      phase === ERR ? h("p", { class: "callout callout-danger" }, "Load failed. ", press("btn btn-secondary", () => { heldSse.current = []; go(LOAD); void take(0, true).catch(fail) }, "", "Retry")) : null,
      phase === MISS ? el(DIV, "callout", h("strong", null, "This log was deleted."), h(SP, null, deletedNote(keep))) : null,
      ready ? [
        gates ? note(gates) : null,
        page?.readOnly ? note("Read-only.") : null,
        page?.legacy ? note("Recorded before full logs.") : null,
        h(LogBlocks, { parts, legacy: Boolean(page?.legacy), output: Boolean(page?.gates.output), open, onToggle: (id: string) => setOpen((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else { next.add(id); setFollow(false) }; return next }) }),
        running && parts.length ? note("Working…") : null,
      ] : null,
    ),
    el(DIV, "drawer-foot",
      running && !follow ? press("jump", () => { setFollow(true); setTimeout(() => box.current?.focus()) }, "", "Jump to latest") : null,
      press("btn btn-secondary", () => { void copyText(exportMarkdown(head ?? {}, parts, lines), "Log copied.") }, "", "Copy log"),
      page?.id === props.session ? press("btn btn-ghost quiet", () => { void copyText(`opencode session export '${props.session.replace(/'/g, `'\\''`)}'`, "Command copied.") }, "", "Copy CLI") : null,
    ),
  ] })
}
