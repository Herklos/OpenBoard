import { useState } from "preact/hooks"
import { Check, Clock } from "lucide-preact"
import type { DecisionCallout, DecisionHold } from "./use-decision.ts"

export function DecisionCalloutView({ callout }: { callout: DecisionCallout }) {
  const [copied, setCopied] = useState(false)
  const Icon = callout.tone === "ok" ? Check : Clock
  return (
    <p class={`callout callout-${callout.tone}`} role={callout.alert ? "alert" : undefined}>
      <span class="callout-title">{callout.tone === "danger" ? null : <Icon size={16} aria-hidden="true" />}<strong>{callout.title}</strong></span>
      <span>{callout.body}{callout.command ? <> <code>openboard up</code></> : null}</span>
      {callout.command ? <button type="button" class="btn btn-ghost" onClick={() => { void Promise.resolve(navigator.clipboard?.writeText("openboard up")).then(() => setCopied(true), () => setCopied(true)) }}>{copied ? "Copied" : "Copy command"}</button> : null}
    </p>
  )
}

export function DecisionHoldView({ hold }: { hold: DecisionHold }) {
  const pressed = hold.offline ? "Saved" : hold.action === "approve" ? "Approving\u2026" : "Rejecting\u2026"
  const other = hold.action === "approve" ? "Reject…" : "Approve"
  const pressedClass = hold.offline || hold.action === "reject" ? "btn btn-ghost" : "btn btn-accent"
  return (
    <div class="action-row">
      <div class="actions">
        <button type="button" class={pressedClass} aria-disabled="true">{pressed}</button>
        <button type="button" class="btn btn-ghost" aria-disabled="true">{other}</button>
      </div>
    </div>
  )
}
