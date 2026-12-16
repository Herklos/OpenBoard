import type { LucideIcon } from "lucide-preact"

export function Button(props: {
  label: string
  icon?: LucideIcon
  iconOnly?: boolean
  variant?: "accent" | "ghost" | "danger"
  blocked?: boolean
  pressed?: boolean
  current?: boolean
  disabled?: boolean
  title?: string
  detail?: string
  class?: string
  textClass?: string
  onClick?: (event: { currentTarget: HTMLButtonElement }) => void
}) {
  const Icon = props.icon
  return (
    <button
      type="button"
      class={`btn ${props.variant === "accent" ? "btn-accent" : props.variant === "danger" ? "btn-danger" : "btn-ghost"} ${props.iconOnly ? "btn-icon" : ""} ${props.class ?? ""}`}
      aria-label={props.label}
      aria-disabled={props.blocked ? "true" : undefined}
      aria-description={props.detail}
      title={props.title ?? props.detail ?? props.label}
      disabled={props.disabled}
      aria-pressed={props.pressed ? "true" : undefined}
      aria-current={props.current ? "page" : undefined}
      onClick={(event) => props.onClick?.(event)}
    >
      {Icon ? <Icon size={18} aria-hidden="true" /> : null}
      {props.iconOnly ? null : props.textClass === "new-label" && props.label.startsWith("New ")
        ? <span class="new-label"><span>New</span> <span class="new-noun">{props.label.slice(4)}</span></span>
        : <span class={props.textClass}>{props.label}</span>}
    </button>
  )
}
