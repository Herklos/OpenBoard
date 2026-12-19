import { useEffect, useRef } from "preact/hooks"
import type { ComponentChildren } from "preact"
import { BT, Btn, Div, GHOST } from "../log/dom.tsx"

export const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"

export function Dialog(props: { title: string; onClose: () => void; children: ComponentChildren; bare?: boolean; width?: number; titleId?: string; initialFocus?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const focused = useRef(false)
  useEffect(() => {
    const root = ref.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const nodes = () => [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((node) => !node.hasAttribute("disabled"))
    if (!focused.current) {
      focused.current = true
      const target = props.initialFocus ? root?.querySelector<HTMLElement>(props.initialFocus) : null
      ;(target ?? nodes()[0])?.focus()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) return
        event.preventDefault(); props.onClose(); return
      }
      if (event.key !== "Tab") return
      const list = nodes()
      if (!list.length) { event.preventDefault(); return }
      const first = list[0]!
      const last = list[list.length - 1]!
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("keydown", onKey)
      previous?.focus()
    }
  }, [props.title])
  return (
    <Div class="dialog-back" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby={props.titleId ?? "dialog-title"} ref={ref} style={props.width ? { width: `min(${props.width}px, calc(100% - 32px))` } : undefined}>
        <h2 id={props.titleId ?? "dialog-title"}>{props.title}</h2>
        {props.children}
        {props.bare ? null : <Btn {...BT} class={GHOST} onClick={props.onClose}>Close</Btn>}
      </div>
    </Div>
  )
}
