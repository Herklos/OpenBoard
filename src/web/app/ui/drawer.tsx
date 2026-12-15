import { useEffect, useRef } from "preact/hooks"
import type { ComponentChildren } from "preact"

export function Drawer(props: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") props.onClose() }
    document.addEventListener("keydown", onKey)
    ref.current?.focus()
    return () => document.removeEventListener("keydown", onKey)
  }, [])
  return (
    <div class="drawer-back" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1} ref={ref}>
        <h2>{props.title}</h2>
        {props.children}
        <button type="button" class="btn btn-ghost" onClick={props.onClose}>Close</button>
      </aside>
    </div>
  )
}
