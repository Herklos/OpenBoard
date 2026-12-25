import { useState } from "react"
import type { DecisionCallout, DecisionHold } from "./use-decision"

export function DecisionCalloutView({
  callout,
  onAction,
  onUndo,
}: {
  callout: DecisionCallout
  onAction?: () => void
  onUndo?: () => void
}) {
  const [copied, setCopied] = useState(false)
  return (
    <div className={`callout callout-${callout.tone}`} role={callout.alert ? "alert" : undefined}>
      <span className="callout-title"><strong>{callout.title}</strong></span>
      <span>{callout.body}{callout.command ? <> Run <code>openboard up</code> in the project folder.</> : null}</span>
      {callout.details ? (
        <details>
          <summary>Details</summary>
          <pre>{callout.details}</pre>
        </details>
      ) : null}
      <div className="actions">
        {callout.command ? (
          <button type="button" className="btn btn-ghost" onClick={() => {
            void Promise.resolve(navigator.clipboard?.writeText("openboard up")).then(() => setCopied(true), () => setCopied(true))
          }}>{copied ? "Copied" : "Copy command"}</button>
        ) : null}
        {callout.undo && onUndo ? (
          <button type="button" className="btn btn-ghost" onClick={onUndo}>Undo</button>
        ) : null}
        {callout.action && callout.actionLabel && onAction ? (
          <button type="button" className="btn btn-secondary" onClick={onAction}>{callout.actionLabel}</button>
        ) : null}
      </div>
    </div>
  )
}

export function DecisionHoldView({ hold }: { hold: DecisionHold }) {
  const pressed = hold.action === "approve" ? "Approving\u2026" : "Rejecting\u2026"
  const other = hold.action === "approve" ? "Reject\u2026" : "Approve"
  const pressedClass = hold.action === "reject" ? "btn btn-secondary" : "btn btn-accent"
  return (
    <div className="action-row">
      <p className="drawer-choose">{`Saving your ${hold.action === "approve" ? "approval" : "rejection"}\u2026`}</p>
      <div className="actions">
        <button type="button" className={pressedClass} aria-disabled="true">{pressed}</button>
        <button type="button" className="btn btn-ghost" aria-disabled="true">{other}</button>
      </div>
    </div>
  )
}
