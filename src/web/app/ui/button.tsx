import type { LucideIcon } from "lucide-preact"

export function Button(props: {
  label: string
  icon?: LucideIcon
  iconOnly?: boolean
  variant?: "accent" | "ghost"
  pressed?: boolean
  current?: boolean
  disabled?: boolean
  title?: string
  detail?: string
  class?: string
  textClass?: string
  onClick?: () => void
}) {
  const Icon = props.icon
  return (
    <button
      type="button"
      class={`btn ${props.variant === "accent" ? "btn-accent" : "btn-ghost"} ${props.iconOnly ? "btn-icon" : ""} ${props.class ?? ""}`}
      aria-label={props.label}
      aria-description={props.detail}
      title={props.title ?? props.detail ?? props.label}
      disabled={props.disabled}
      aria-pressed={props.pressed ? "true" : undefined}
      aria-current={props.current ? "page" : undefined}
      onClick={props.onClick}
    >
      {Icon ? <Icon size={18} aria-hidden="true" /> : null}
      {props.iconOnly ? null : <span class={props.textClass}>{props.label}</span>}
    </button>
  )
}
