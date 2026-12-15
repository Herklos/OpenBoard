import type { ComponentChildren } from "preact"

export function Menu(props: {
  label: string
  open: boolean
  onToggle: () => void
  children: ComponentChildren
  class?: string
}) {
  return (
    <div class={props.class}>
      <button type="button" class="domain-switch" aria-haspopup="menu" aria-expanded={props.open ? "true" : "false"} aria-label={props.label} onClick={props.onToggle}>
        <span class="domain-name">{props.label}</span>
        <span aria-hidden="true">▾</span>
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
