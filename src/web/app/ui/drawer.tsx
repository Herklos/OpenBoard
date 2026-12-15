import { useEffect, useRef } from "preact/hooks"
import type { ComponentChildren } from "preact"

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"

export function Drawer(props: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const root = ref.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const nodes = () => [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((node) => !node.hasAttribute("disabled"))
    ;(nodes()[0] ?? root)?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); props.onClose(); return }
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
    <div class="drawer-back" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1} ref={ref} onMouseDown={(event) => {
        const node = event.target instanceof Element ? event.target.closest("button, summary") : null
        if (node && event.currentTarget.contains(node)) event.preventDefault()
      }}>
        {props.children}
      </aside>
    </div>
  )
}

