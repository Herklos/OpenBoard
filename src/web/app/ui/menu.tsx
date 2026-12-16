import type { ComponentChildren } from "preact"
import { useLayoutEffect, useRef, useState } from "preact/hooks"
import { Code } from "lucide-preact"

export function Menu(props: {
  label: string
  icon?: string
  open: boolean
  onToggle: () => void
  children: ComponentChildren
  class?: string
}) {
  const btn = useRef<HTMLButtonElement>(null)
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    const el = btn.current
    const bar = el?.closest(".bar")
    const name = el?.querySelector(".domain-name")
    if (!el || !bar || !name) return
    const measure = () => {
      const styles = getComputedStyle(bar)
      const gap = Number.parseFloat(styles.columnGap || styles.gap) || 0
      const pad = (Number.parseFloat(styles.paddingLeft) || 0) + (Number.parseFloat(styles.paddingRight) || 0)
      let others = 0
      let count = 0
      for (const child of bar.children) {
        if (!(child instanceof HTMLElement) || getComputedStyle(child).display === "none") continue
        count += 1
        if (child.contains(el)) continue
        others += child.offsetWidth
      }
      const ghost = name.cloneNode(true) as HTMLElement
      ghost.style.cssText = "position:fixed;left:-9999px;top:0;visibility:hidden;display:inline;width:auto"
      document.body.appendChild(ghost)
      const need = ghost.offsetWidth + 28
      ghost.remove()
      const room = bar.clientWidth - pad - others - gap * Math.max(0, count - 1)
      const next = need > room + 1
      setCompact((prev) => prev === next ? prev : next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [props.label])
  return (
    <div class={props.class}>
      <button ref={btn} type="button" class="domain-switch" data-compact={compact ? "" : undefined} aria-haspopup="menu" aria-expanded={props.open ? "true" : "false"} aria-label={props.label} onClick={props.onToggle}>
        <span class="domain-name">{props.label}</span>
        <span class="domain-chip" aria-hidden="true">{props.icon === "code" ? <Code size={14} /> : props.label.slice(0, 1)}</span>
        <span class="domain-caret" aria-hidden="true">▾</span>
      </button>
      {props.open ? <ul class="menu" role="menu">{props.children}</ul> : null}
    </div>
  )
}

export function MenuItem(props: { label: string; checked?: boolean; detail?: string; onSelect: () => void }) {
  return (
    <li role="none">
      <button type="button" role="menuitemradio" aria-checked={props.checked ? "true" : "false"} onClick={props.onSelect}>
        <span>{props.label}</span>
        {props.detail ? <span>{props.detail}</span> : null}
      </button>
    </li>
  )
}
