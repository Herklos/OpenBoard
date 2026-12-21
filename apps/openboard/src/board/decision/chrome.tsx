import { useState } from "react"
import type { DecisionCallout, DecisionHold } from "./use-decision"

export function DecisionCalloutView({ callout }: { callout: DecisionCallout }) {
  const [copied, setCopied] = useState(false)
  return (
    <p className={`callout callout-${callout.tone}`} role={callout.alert ? "alert" : undefined}>
      <span className="callout-title"><strong>{callout.title}</strong></span>
      <span>{callout.body}{callout.command ? <> <code>openboard up</code></> : null}</span>
      {callout.command ? (
        <button type="button" className="btn btn-ghost" onClick={() => {
          void Promise.resolve(navigator.clipboard?.writeText("openboard up")).then(() => setCopied(true), () => setCopied(true))
        }}>{copied ? "Copied" : "Copy command"}</button>
      ) : null}
    </p>
  )
}

export function DecisionHoldView({ hold }: { hold: DecisionHold }) {
  const pressed = hold.offline ? "Saved" : hold.action === "approve" ? "Approving\u2026" : "Rejecting\u2026"
  const other = hold.action === "approve" ? "Reject" : "Approve"
  const pressedClass = hold.offline || hold.action === "reject" ? "btn btn-ghost" : "btn btn-accent"
  return (
    <div className="action-row">
      <div className="actions">
        <button type="button" className={pressedClass} aria-disabled="true">{pressed}</button>
        <button type="button" className="btn btn-ghost" aria-disabled="true">{other}</button>
      </div>
    </div>
  )
}
