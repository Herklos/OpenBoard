import { signal } from "@preact/signals"
import { useEffect, useRef, useState } from "preact/hooks"
import { postAction, refresh } from "../data.ts"
import { createActionRunner, undoSurface, verbLabels } from "./action.ts"
import { toast } from "./toast.tsx"
import { Div } from "../log/dom.tsx"

export const actionRev = signal(0)
export const politeLive = signal("")
export const assertiveLive = signal("")

function prefersReduced(): boolean {
  const query = globalThis.matchMedia
  return typeof query === "function" && query("(prefers-reduced-motion: reduce)").matches
}

export const runner = createActionRunner(async (body) => {
  const result = await postAction(body, { refresh: false })
  return { status: result.status, outcome: result.outcome, code: result.code, sentence: result.sentence }
}, { reduced: prefersReduced, onUpdate: () => { actionRev.value++ }, onRefresh: () => { void refresh() } })

export function say(text: string, tone: "polite" | "assertive" | ""): void {
  if (!text) return
  if (tone === "assertive") assertiveLive.value = text
  else politeLive.value = text
}

function offscreen(node: HTMLElement | null): boolean {
  if (!node || typeof node.getBoundingClientRect !== "function") return false
  const box = node.getBoundingClientRect()
  return box.bottom < 0 || box.top > window.innerHeight
}

export function useAction(props: {
  cardId: string
  action: string
  label: string
  baseVersion?: number
  payload?: Record<string, unknown>
  before?: () => Record<string, unknown> | null
  send?: (body: Record<string, unknown>) => Promise<{ status: number; outcome?: string; code?: string; sentence?: string }>
  optimistic?: "dismiss" | "snooze" | "tag"
  shortcut?: "approve" | "reject" | "save" | "answer"
  disabled?: boolean
  left?: number
  onDone?: () => void
  onExit?: () => void
  fresh?: boolean
}) {
  actionRev.value
  const button = useRef<HTMLButtonElement>(null)
  const said = useRef("")
  const finished = useRef("")
  const [showUndo, setShowUndo] = useState(false)
  const view = runner.view(props.cardId, props.action)
  const labels = verbLabels(props.label)
  const raw = view?.phase ?? "idle"
  const quiet = Boolean(props.fresh) && (raw === "done" || raw === "exit" || raw === "left")
  const phase = quiet ? "idle" : raw
  const shown = phase === "pending" ? labels.pending : phase === "done" || phase === "exit" ? labels.done : labels.idle
  const locked = Boolean(props.disabled) || runner.locked(props.cardId) || phase === "pressed" || phase === "pending" || phase === "done" || phase === "exit"
  useEffect(() => {
    if (!view?.live || view.live === said.current) return
    said.current = view.live
    say(view.live, view.liveTone)
    if (view.phase === "done" && finished.current !== "done") { finished.current = "done"; props.onDone?.() }
    if ((view.phase === "exit" || view.phase === "left") && finished.current !== "left") { finished.current = "left"; props.onExit?.() }
  }, [view?.phase, view?.live])
  const go = (fromKey = false) => {
    if (locked) return
    const payload = props.before ? props.before() : props.payload
    if (payload === null) return
    const node = button.current
    if (node) {
      node.disabled = true
      node.setAttribute("aria-busy", "true")
      node.setAttribute("data-state", "pending")
      node.setAttribute("aria-pressed", "true")
      node.style.filter = "brightness(0.92)"
    }
    const away = offscreen(button.current)
    const handle = runner.start({
      cardId: props.cardId,
      action: props.action,
      label: props.label,
      baseVersion: props.baseVersion,
      left: props.left ?? 0,
      optimistic: props.optimistic,
      payload: payload ?? undefined,
      send: props.send,
    })
    if (handle.ignored) return
    const place = undoSurface(Boolean(props.optimistic), away, fromKey)
    if (place === "inline") setShowUndo(true)
    else if (place === "toast" && props.optimistic) toast(labels.done, () => { handle.undo() })
    else if (place === "toast") toast(labels.done)
  }
  const goRef = useRef<(fromKey?: boolean) => void>(() => {})
  goRef.current = go
  useEffect(() => {
    if (!props.shortcut) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      const typing = Boolean(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable))
      if (typing && props.shortcut !== "save" && props.shortcut !== "answer") return
      const meta = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      const match = props.shortcut === "approve" ? !meta && key === "a"
        : props.shortcut === "reject" ? !meta && key === "d"
        : props.shortcut === "save" ? meta && key === "s"
        : meta && event.key === "Enter"
      if (!match) return
      const row = button.current?.closest("[data-row]")
      if (row && row.getAttribute("aria-selected") !== "true" && props.shortcut !== "save") return
      event.preventDefault()
      goRef.current(true)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [props.shortcut])
  return {
    button,
    phase,
    shown,
    locked,
    labels,
    view,
    showUndo: showUndo && (phase === "done" || phase === "exit"),
    go,
    undo() { view?.undo(); setShowUndo(false) },
  }
}

export function LiveRegion() {
  return (
    <>
      <Div class="vh" aria-live="polite" data-live="polite">{politeLive.value}</Div>
      <Div class="vh" aria-live="assertive" data-live="assertive">{assertiveLive.value}</Div>
    </>
  )
}
