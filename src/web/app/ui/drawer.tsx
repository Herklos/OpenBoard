import { useEffect, useRef } from "preact/hooks"
import type { ComponentChildren } from "preact"

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"

export function Drawer(props: { title: string; labelledBy?: string; focusSelector?: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const root = ref.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const nodes = () => [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((node) => !node.hasAttribute("disabled"))
    const query = root?.querySelector?.bind(root)
    const preferred = props.focusSelector && query ? query(props.focusSelector) as HTMLElement : null
    ;(preferred ?? nodes()[0] ?? root)?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); props.onClose(); return }
      if (event.key !== "Tab") return
      const list = nodes()
      if (!list.length) { event.preventDefault(); return }
      const first = list[0]!
      const last = list[list.length - 1]!
      const active = document.activeElement
      const inside = active instanceof Node && root?.contains(active)
      if (event.shiftKey && (active === first || !inside || active === preferred)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("keydown", onKey)
      previous?.focus()
    }
  }, [props.title])
  return (
    <div class="drawer-back" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label={props.labelledBy ? undefined : props.title} aria-labelledby={props.labelledBy} tabIndex={-1} ref={ref} onMouseDown={(event) => {
        const node = event.target instanceof Element ? event.target.closest("button, summary") : null
        if (node && event.currentTarget.contains(node)) event.preventDefault()
      }}>
        {props.children}
      </aside>
    </div>
  )
}

