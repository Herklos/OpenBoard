import type { LucideIcon } from "lucide-preact"
import { AH, BT, Btn, Spn } from "../log/dom.tsx"

export function Button(props: {
  label: string
  icon?: LucideIcon
  iconOnly?: boolean
  variant?: "accent" | "ghost" | "danger" | "secondary"
  size?: "sm"
  iconClass?: string
  describedBy?: string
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
  const variant = props.variant === "accent" ? "btn-accent" : props.variant === "danger" ? "btn-danger" : props.variant === "secondary" ? "btn-secondary" : "btn-ghost"
  return (
    <Btn
      {...BT}
      class={`btn ${variant}${props.size === "sm" ? " btn-sm" : ""}${props.iconOnly ? " btn-icon" : ""}${props.class ? ` ${props.class}` : ""}`}
      aria-label={props.label}
      aria-describedby={props.describedBy}
      aria-disabled={props.blocked ? "true" : undefined}
      aria-description={props.detail}
      title={props.title ?? props.detail ?? props.label}
      disabled={props.disabled}
      aria-pressed={props.pressed ? "true" : undefined}
      aria-current={props.current ? "page" : undefined}
      onClick={(event) => props.onClick?.(event)}
    >
      {Icon ? <Icon size={props.size === "sm" ? 16 : 18} class={props.iconClass} {...AH} /> : null}
      {props.iconOnly ? null : props.textClass === "new-label" && props.label.startsWith("New ")
        ? <Spn class="new-label"><Spn>New</Spn> <Spn class="new-noun">{props.label.slice(4)}</Spn></Spn>
        : <Spn class={props.textClass}>{props.label}</Spn>}
    </Btn>
  )
}
