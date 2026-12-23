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
  secondary?: boolean
  hint?: string
  className?: string
  color?: string
  role?: "button" | "link"
  compact?: boolean
}) {
  const btn = (
    <button
      type="button"
      role={props.role}
      aria-label={props.hint ? (props.label + " " + props.hint) : props["aria-label"]}
      aria-current={props["aria-current"]}
      data-testid={props.testID}
      title={props.title}
      disabled={props.disabled}
      className={["ob-nav", props.secondary ? "ob-btn-secondary" : "", props.className ?? ""].filter(Boolean).join(" ")}
      data-compact={props.compact ? "true" : undefined}
      data-active={props.active ? "true" : undefined}
      onClick={props.onPress}
      style={props.color ? { color: props.color } : undefined}
    >
      <span>{props.label}</span>
      {props.hint ? (
        <kbd aria-hidden="true" className="ob-kbd">
          {props.hint}
        </kbd>
      ) : null}
    </button>
  )
  return props["data-slot"] ? <span data-slot={props["data-slot"]} className="ob-slot">{btn}</span> : btn
}

export function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts" testID="help" asSheet={false}>
    <div className="ob-help">
      <h3>Anywhere</h3>
      <dl>
        <dt>New card</dt><dd><kbd>n</kbd></dd>
        <dt>Agents sidebar</dt><dd><kbd>a</kbd></dd>
        <dt>Search</dt><dd><kbd>⌘ K</kbd> or <kbd>/</kbd></dd>
        <dt>Orchestrator</dt><dd><kbd>⌘ J</kbd></dd>
      </dl>
      <h3>Lists</h3>
      <dl>
        <dt>Next / previous</dt><dd><kbd>j</kbd> <kbd>k</kbd></dd>
        <dt>Leave the list</dt><dd><kbd>Esc</kbd></dd>
      </dl>
      <h3>Dialogs and drawers</h3>
      <dl>
        <dt>Submit</dt><dd><kbd>Enter</kbd></dd>
        <dt>Next field</dt><dd><kbd>Tab</kbd></dd>
      </dl>
    </div>
    <p>Shortcuts work everywhere except ⌘K, ⌘J and Esc.</p>
  </Dialog>
  )
}
