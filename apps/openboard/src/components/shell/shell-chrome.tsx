import { useLayoutEffect, useState } from "react"
import { recoveryRestarting, subscribeRecovery } from "../../instances/recovery"
import { Dialog } from "../ui"

export function RestartStrip() {
  const [on, setOn] = useState(recoveryRestarting)
  useLayoutEffect(() => subscribeRecovery(() => setOn(recoveryRestarting())), [])
  if (!on) return null
  return (
    <p data-testid="restart" role="alert" className="banner banner-info ob-restart">
      Server restarted. Reloading…
    </p>
  )
}

export function NavButton(props: {
  label: string
  "aria-label"?: string
  "aria-current"?: "page"
  onPress: () => void
  "data-slot"?: string
  testID?: string
  title?: string
  disabled?: boolean
  active?: boolean
  hint?: string
  icon?: string
  iconOnly?: boolean
  className?: string
  role?: "button" | "link"
}) {
  const btn = (
    <button
      type="button"
      role={props.role}
      aria-label={props.iconOnly ? (props["aria-label"] ?? props.label) : props.hint ? props.label + " " + props.hint : (props["aria-label"] ?? props.label)}
      aria-current={props["aria-current"]}
      data-testid={props.testID}
      title={props.title ?? props["aria-label"] ?? props.label}
      disabled={props.disabled}
      className={["ob-nav", props.iconOnly ? "ob-nav-icononly" : "", props.className ?? ""].filter(Boolean).join(" ")}
      data-active={props.active ? "true" : undefined}
      onClick={props.onPress}
    >
      {props.icon ? <span aria-hidden="true" className="ob-nav-icon">{props.icon}</span> : null}
      {props.iconOnly ? null : <span>{props.label}</span>}
      {props.hint ? <kbd aria-hidden="true" className="ob-kbd">{props.hint}</kbd> : null}
    </button>
  )
  return props["data-slot"] ? <span data-slot={props["data-slot"]} className="ob-slot">{btn}</span> : btn
}

const HELP: [string, [string, string][]][] = [
  ["Anywhere", [["New card", "n"], ["Agents sidebar", "a"], ["Search", "⌘ K or /"], ["Orchestrator", "⌘J"]]],
  ["Lists", [["Next / previous", "j k"], ["Leave the list", "Esc"]]],
  ["Dialogs and drawers", [["Submit", "Enter"], ["Next field", "Tab"]]],
]

export function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts" testID="help" asSheet={false}>
      <div className="ob-help">
        {HELP.map(([title, rows]) => (
          <div key={title}>
            <h3>{title}</h3>
            <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd><kbd>{v}</kbd></dd></div>)}</dl>
          </div>
        ))}
      </div>
      <p>Shortcuts work everywhere except ⌘K, ⌘J and Esc.</p>
    </Dialog>
  )
}
