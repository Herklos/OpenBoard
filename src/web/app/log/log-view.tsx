import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { getJson, offline, revision } from "../data.ts"
import { Drawer } from "../ui/drawer.tsx"
import { logEvents } from "./bus.ts"
import { copyText } from "./copy.ts"
import { applyLog, deletedNote, exportMarkdown, freshToolFails, gateNote, liveOutcome, mergePage, mergeSse } from "./log-state.ts"
import { backLog } from "./open.ts"
import { LogBlocks } from "./parts.tsx"

import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"

const MARK = "openboard-log-view"
type Page = { id: string; head: TranscriptHead; gates: { text: boolean; reasoning: boolean; output: boolean }; readOnly: boolean; lines: LogLine[]; next: number; legacy: boolean; capped: boolean; more?: boolean }
const note = (text: string) => h("p", { class: "sln" }, text)
const btn = "button"
const div = "div"
const span = "span"
const press = (cls: string, onClick: () => void, label: string, ...kids: (string | number)[]) => h(btn, { type: btn, class: cls, "aria-label": label || undefined, onClick }, ...kids)
const pulse = (text: string) => h("p", { class: "working" }, h("i", { "aria-hidden": "true" }), text)

export function LogView(props: { session: string; card: string; onClose: () => void }) {
  const [phase, setPhase] = useState<"loading" | "error" | "missing" | "ready">("loading")
  const [page, setPage] = useState<Page | null>(null)
  const [lines, setLines] = useState<LogLine[]>([])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [live, setLive] = useState("")
  const [keep, setKeep] = useState(14)
  const [follow, setFollow] = useState(true)
  const box = useRef<HTMLDivElement>(null)
  const nextRef = useRef(0)
  const linesRef = useRef<LogLine[]>([])
  const seen = useRef("")
  const knownFails = useRef<Set<string> | null>(null)
  const boot = useRef(true)
  useEffect(() => {
    if (document.getElementById("lc")) return
    document.head.append(Object.assign(document.createElement("link"), { id: "lc", rel: "stylesheet", href: "/log.css" }))
  }, [])
  const take = async (after: number, replace: boolean) => {
    let from = after
    let cursor = replace ? 0 : nextRef.current
    let prior = replace ? [] : linesRef.current
    for (let hop = 0; hop < 32; hop++) {
      const body = await getJson(`/api/session/${encodeURIComponent(props.session)}/log?after=${from}`) as Page
      setPage(body)
      const merged = mergePage(cursor, prior, body, hop === 0 && replace)
      prior = linesRef.current = merged.lines
      cursor = nextRef.current = merged.cursor
      setLines(prior)
      setPhase("ready")
      if (merged.stop || !body.more || body.next === from) break
      from = body.next
    }
  }
  useEffect(() => {
    let stop = false
    boot.current = true
    knownFails.current = null
    setPhase("loading"); linesRef.current = []; setLines([]); setPage(null); nextRef.current = 0
    void take(0, true).catch((error: unknown) => {
      if (stop) return
      const days = (error as { keepDays?: number }).keepDays
      if (error instanceof Error && error.message === "404") { setKeep(typeof days === "number" ? days : 14); setPhase("missing") }
      else setPhase("error")
    })
    return () => { stop = true }
  }, [props.session])
  useEffect(() => {
    const event = logEvents.value
    if (!event || event.session !== props.session || phase !== "ready") return
    const key = `${event.from}:${event.next}:${event.lines.length}`
    if (seen.current === key) return
    seen.current = key
    const merged = mergeSse(nextRef.current, linesRef.current, event)
    if (merged.refetch) { void take(nextRef.current, false).catch(() => setPhase("error")); return }
    linesRef.current = merged.lines
    nextRef.current = merged.cursor
    setLines(merged.lines)
  }, [logEvents.value])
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
  const onScroll = () => {
    const node = box.current
    if (node) setFollow(node.scrollHeight - node.scrollTop - node.clientHeight <= 32)
  }
  useEffect(() => { const node = box.current; if (follow && node) node.scrollTop = node.scrollHeight }, [parts.length, lines.length, follow])
  useEffect(() => {
    if (phase !== "ready") return
    const hit = freshToolFails(knownFails.current, parts)
    knownFails.current = new Set(hit.ids)
    if (hit.text) setLive(hit.text)
    else if (head && state !== "running") setLive(liveOutcome(head.role || "agent", state, head.card || props.card))
  }, [parts, phase, state])
  const title = head ? `${head.role || "agent"} on ${head.card || props.card || "a card"}` : "Session log"
  const meta = head ? [head.model, head.steps ? `${head.steps} steps` : ""].filter(Boolean).join(" · ") : ""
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
      phase === "error" ? h("p", { class: "callout callout-danger" }, "Couldn't load this log. ", press("btn btn-secondary", () => { setPhase("loading"); void take(0, true).catch(() => setPhase("error")) }, "", "Retry")) : null,
      phase === "missing" ? h(div, { class: "callout" }, h("strong", null, "This log was deleted."), h(span, null, deletedNote(keep))) : null,
      ready ? [
        gates ? note(gates) : null,
        page?.readOnly ? note("Hidden on read-only links.") : null,
        page?.legacy ? note("Recorded before full logs.") : null,
        h(LogBlocks, { parts, legacy: Boolean(page?.legacy), output: Boolean(page?.gates.output), open, onToggle: (id: string) => setOpen((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next }) }),
        running && parts.length ? note("Working…") : null,
      ] : null,
    ),
    h(div, { class: "drawer-foot" },
      follow || !ready ? null : press("jump", () => setFollow(true), "", "Jump to latest"),
      press("btn btn-secondary", () => { void copyText(exportMarkdown(head ?? {}, parts), "Log copied.") }, "", "Copy log"),
      press("btn btn-ghost quiet", () => { void copyText(`opencode session export ${props.session}`, "Command copied.") }, "", "Copy CLI"),
    ),
  ] })
}
