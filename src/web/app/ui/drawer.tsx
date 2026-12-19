import { useEffect, useRef } from "preact/hooks"
import type { ComponentChildren } from "preact"
import { noteDrawerOpener, takeDrawerOpener } from "../route.ts"
import { FOCUSABLE } from "./dialog.tsx"
import { Div, Spn } from "../log/dom.tsx"

export { noteDrawerOpener }
let inertDepth = 0
const INERT = ["header.shell", "main.screen", "nav.bottom"]

function holdPage(): () => void {
  inertDepth += 1
  if (inertDepth === 1) for (const sel of INERT) document.querySelector?.(sel)?.setAttribute("inert", "")
  return () => {
    inertDepth = Math.max(0, inertDepth - 1)
    if (inertDepth === 0) for (const sel of INERT) document.querySelector?.(sel)?.removeAttribute("inert")
  }
}

export const logBones = () => <Div class="skeleton" role="status" aria-label="Loading log"><Spn /><Spn /><Spn /></Div>

export function Drawer(props: { title: string; labelledBy?: string; focusSelector?: string; view?: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null)
  const onClose = useRef(props.onClose)
  const focusSelector = useRef(props.focusSelector)
  onClose.current = props.onClose
  focusSelector.current = props.focusSelector
  useEffect(() => {
    const release = holdPage()
    const root = ref.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const nodes = () => [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((node) => !node.hasAttribute("disabled"))
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose.current(); return }
      if (event.key !== "Tab") return
      const list = nodes()
      if (!list.length) { event.preventDefault(); return }
      const first = list[0]!
      const last = list[list.length - 1]!
      const active = document.activeElement
      const inside = active instanceof Node && root?.contains(active)
      const preferred = focusSelector.current ? root?.querySelector?.(focusSelector.current) : null
      if (event.shiftKey && (active === first || !inside || active === preferred)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener("keydown", onKey)
    const preferred = focusSelector.current ? root?.querySelector?.(focusSelector.current) as HTMLElement | null : null
    const first = nodes()[0]
    if (preferred) preferred.focus()
    else if (!focusSelector.current) (first ?? root)?.focus()
    return () => {
      document.removeEventListener("keydown", onKey)
      release()
      const opener = takeDrawerOpener()
      const back = opener?.isConnected ? opener : previous?.isConnected ? previous : null
      back?.focus()
    }
  }, [props.view])
  return (
    <Div class="drawer-back" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <div class="drawer" data-view={props.view} role="dialog" aria-modal="true" aria-label={props.labelledBy ? undefined : props.title} aria-labelledby={props.labelledBy} tabIndex={-1} ref={ref} onMouseDown={(event) => {
        const node = event.target instanceof Element ? event.target.closest("button, summary") : null
        if (node && event.currentTarget.contains(node)) event.preventDefault()
      }}>
        {props.children}
      </div>
    </Div>
  )
}

