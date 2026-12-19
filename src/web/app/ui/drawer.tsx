import { useEffect, useRef } from "preact/hooks"
import type { ComponentChildren } from "preact"
import { FOCUSABLE } from "./dialog.tsx"

let returnFocus: HTMLElement | null = null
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

export function noteDrawerOpener(node: EventTarget | null): void {
  if (node instanceof HTMLElement) returnFocus = node
}

export const logBones = () => <div class="skeleton" role="status" aria-label="Loading log"><span /><span /><span /></div>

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
    return () => {
      document.removeEventListener("keydown", onKey)
      release()
      const back = returnFocus?.isConnected ? returnFocus : previous?.isConnected ? previous : null
      returnFocus = null
      back?.focus()
    }
  }, [])
  useEffect(() => {
    const root = ref.current
    const preferred = props.focusSelector ? root?.querySelector?.(props.focusSelector) as HTMLElement | null : null
    const first = root?.querySelectorAll?.<HTMLElement>(FOCUSABLE)?.[0]
    if (preferred) preferred.focus()
    else if (!props.focusSelector) (first ?? root)?.focus()
  }, [props.title, props.focusSelector])
  return (
    <div class="drawer-back" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <div class="drawer" data-view={props.view} role="dialog" aria-modal="true" aria-label={props.labelledBy ? undefined : props.title} aria-labelledby={props.labelledBy} tabIndex={-1} ref={ref} onMouseDown={(event) => {
        const node = event.target instanceof Element ? event.target.closest("button, summary") : null
        if (node && event.currentTarget.contains(node)) event.preventDefault()
      }}>
        {props.children}
      </div>
    </div>
  )
}

