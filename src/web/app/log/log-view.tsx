import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { getJson, offline, revision } from "../data.ts"
import { Drawer } from "../ui/drawer.tsx"
import { logEvents, logHello } from "./bus.ts"
import { copyText } from "./copy.ts"
import { applyHeldSse, applyLog, deletedNote, elapsedMs, exportMarkdown, freshToolFails, gateNote, holdLoadingSse, liveOutcome, mergeFetched, mergeSse } from "./log-state.ts"
import { backLog } from "./open.ts"
import { LogBlocks } from "./parts.tsx"
import { formatMs } from "./tools.ts"

import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"

const MARK = "openboard-log-view"
type Page = { id: string; head: TranscriptHead; gates: { text: boolean; reasoning: boolean; output: boolean }; readOnly: boolean; lines: LogLine[]; next: number; legacy: boolean; capped: boolean; more?: boolean }
const note = (text: string) => h("p", { class: "sln" }, text)
const btn = "button"
const div = "div"
const span = "span"
const press = (cls: string, onClick: () => void, label: string, ...kids: (string | number)[]) => h(btn, { type: btn, class: cls, "aria-label": label || undefined, onClick }, ...kids)
const sh = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

export function LogView(props: { session: string; card: string; onClose: () => void }) {
  const [phase, setPhase] = useState<"loading" | "error" | "missing" | "ready">("loading")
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
  const seen = useRef("")
  const knownFails = useRef<Set<string> | null>(null)
  const boot = useRef(true)
  const lastTop = useRef(0)
  const helloSeen = useRef(logHello.value)
  const sessionRef = useRef(props.session)
  sessionRef.current = props.session
  const phaseRef = useRef(phase)
  const heldSse = useRef<{ session: string; from: number; next: number; lines: LogLine[] } | null>(null)
  const stopped = useRef(false)
  const stale = () => stopped.current || sessionRef.current !== props.session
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
      const caught = applyHeldSse(nextRef.current, linesRef.current, heldSse.current)
      heldSse.current = null
      if (caught.refetch) { from = nextRef.current; continue }
      if (caught.lines !== linesRef.current) {
        linesRef.current = caught.lines
        nextRef.current = caught.cursor
      }
      setLines(linesRef.current)
      setPhase("ready")
      phaseRef.current = "ready"
      if (merged.stop || !body.more || body.next === from) break
      from = body.next
    }
  }
  useEffect(() => {
    stopped.current = false
    boot.current = true
    knownFails.current = null
    phaseRef.current = "loading"
    heldSse.current = null
    setPhase("loading"); linesRef.current = []; setLines([]); setPage(null); nextRef.current = 0
    void take(0, true).catch((error: unknown) => {
      if (stale()) return
      const days = (error as { keepDays?: number }).keepDays
      if (error instanceof Error && error.message === "404") { setKeep(typeof days === "number" ? days : 14); phaseRef.current = "missing"; setPhase("missing") }
      else { phaseRef.current = "error"; setPhase("error") }
    })
    return () => { stopped.current = true }
  }, [props.session])
  useEffect(() => {
    const event = logEvents.value
    if (!event || event.session !== props.session) return
    if (holdLoadingSse(phaseRef.current, props.session, event)) { heldSse.current = event; return }
    if (phaseRef.current !== "ready") return
    const key = `${event.from}:${event.next}:${event.lines.length}`
    if (seen.current === key) return
    seen.current = key
    const merged = mergeSse(nextRef.current, linesRef.current, event)
    if (merged.refetch) { void take(nextRef.current, false).catch(() => { if (!stale()) { phaseRef.current = "error"; setPhase("error") } }); return }
    linesRef.current = merged.lines
    nextRef.current = merged.cursor
    setLines(merged.lines)
  }, [logEvents.value])
  useEffect(() => {
    if (phase !== "ready" || logHello.value === helloSeen.current) return
    helloSeen.current = logHello.value
    void take(nextRef.current, false).catch(() => {})
  }, [logHello.value, phase])
  useEffect(() => {
    if (boot.current) { boot.current = false; return }
    if (phase !== "ready") return
    void take(nextRef.current, false).catch(() => {})
  }, [revision.value])
  const head = page?.head
  const state = head?.state
  const ended = Boolean(state && state !== "running")
  const parts = applyLog(lines, ended)
  const running = state === "running" && !offline.value
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [running])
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
    if (phase !== "ready") return
    const hit = freshToolFails(knownFails.current, parts)
    knownFails.current = new Set(hit.ids)
    if (hit.text) setLive(hit.text)
    else if (head && state !== "running") setLive(liveOutcome(head.role || "agent", state, head.card || props.card))
  }, [parts, phase, state])
  const title = head ? `${head.role || "agent"} on ${head.card || props.card || "a card"}` : "Session log"
  const dur = elapsedMs(head?.startedAt, head?.endedAt, running, now)
  const meta = head ? [head.model, dur !== undefined ? formatMs(dur) : "", head.steps ? `${head.steps} steps` : ""].filter(Boolean).join(" · ") : ""
  const gates = page ? gateNote(page.gates) : ""
  const pill = state === "running" ? "Running" : state === "failed" ? "Failed" : state === "advanced" || state === "done" ? "Advanced" : "Ended"
  const ready = phase === "ready"
  return h(Drawer, { title, labelledBy: "log-title", focusSelector: "#log-title", view: "log", onClose: props.onClose, children: [
    h(div, { class: "drawer-head", "data-marker": MARK },
      h(div, { class: "drawer-idrow" },
        props.card ? press("linkish", () => { backLog(); document.getElementById("card-title")?.focus() }, "", "‹ ", props.card) : null,
        h(span, { class: "meta" }, [head?.role, props.session].filter(Boolean).join(" · ")),
        press("btn btn-ghost btn-icon", props.onClose, "Close", "×"),
      ),
      h("h2", { id: "log-title", class: "drawer-title", tabIndex: -1 }, title),
      ready && !offline.value ? h(div, { class: "drawer-state" }, h(span, { class: `pill ${state === "running" ? "pill-accent" : state === "failed" ? "pill-danger" : "pill-neutral"}` }, state === "running" ? h(span, { class: "dot", "aria-hidden": "true" }) : null, pill), h(span, null, meta)) : null,
    ),
    h("p", { class: "vh", role: "status", "aria-live": "polite" }, live),
    h(div, { class: "drawer-body", ref: box, tabIndex: 0, "aria-label": "Session log", onScroll },
      phase === "loading" ? h(div, { class: "skeleton", role: "status", "aria-label": "Loading log" }, h(span, null), h(span, null), h(span, null)) : null,
      phase === "error" ? h("p", { class: "callout callout-danger" }, "Load failed. ", press("btn btn-secondary", () => { phaseRef.current = "loading"; heldSse.current = null; setPhase("loading"); void take(0, true).catch(() => { if (!stale()) { phaseRef.current = "error"; setPhase("error") } }) }, "", "Retry")) : null,
      phase === "missing" ? h(div, { class: "callout" }, h("strong", null, "This log was deleted."), h(span, null, deletedNote(keep))) : null,
      ready ? [
        gates ? note(gates) : null,
        page?.readOnly ? note("Read-only.") : null,
        page?.legacy ? note("Recorded before full logs.") : null,
        h(LogBlocks, { parts, legacy: Boolean(page?.legacy), output: Boolean(page?.gates.output), open, onToggle: (id: string) => setOpen((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else { next.add(id); setFollow(false) }; return next }) }),
        running && parts.length ? note("Working…") : null,
      ] : null,
    ),
    h(div, { class: "drawer-foot" },
      running && !follow ? press("jump", () => { setFollow(true); setTimeout(() => box.current?.focus()) }, "", "Jump to latest") : null,
      press("btn btn-secondary", () => { void copyText(exportMarkdown(head ?? {}, parts), "Log copied.") }, "", "Copy log"),
      page?.id === props.session ? press("btn btn-ghost quiet", () => { void copyText(`opencode session export ${sh(props.session)}`, "Command copied.") }, "", "Copy CLI") : null,
    ),
  ] })
}
