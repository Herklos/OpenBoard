import { useState } from "preact/hooks"
import { Check, Clock } from "lucide-preact"
import type { DecisionCallout, DecisionHold } from "./use-decision.ts"
import { AH, BT, Btn, Div, GHOST, Spn } from "../log/dom.tsx"

export function DecisionCalloutView({ callout }: { callout: DecisionCallout }) {
  const [copied, setCopied] = useState(false)
  const Icon = callout.tone === "ok" ? Check : Clock
  return (
    <p class={`callout callout-${callout.tone}`} role={callout.alert ? "alert" : undefined}>
      <Spn class="callout-title">{callout.tone === "danger" ? null : <Icon size={16} {...AH} />}<strong>{callout.title}</strong></Spn>
      <Spn>{callout.body}{callout.command ? <> <code>openboard up</code></> : null}</Spn>
      {callout.command ? <Btn {...BT} class={GHOST} onClick={() => { void Promise.resolve(navigator.clipboard?.writeText("openboard up")).then(() => setCopied(true), () => setCopied(true)) }}>{copied ? "Copied" : "Copy command"}</Btn> : null}
    </p>
  )
}

export function DecisionHoldView({ hold }: { hold: DecisionHold }) {
  const pressed = hold.offline ? "Saved" : hold.action === "approve" ? "Approving\u2026" : "Rejecting\u2026"
  const other = hold.action === "approve" ? "Reject" : "Approve"
  const pressedClass = hold.offline || hold.action === "reject" ? "btn btn-ghost" : "btn btn-accent"
  return (
    <Div class="action-row">
      <Div class="actions">
        <Btn {...BT} class={pressedClass} aria-disabled="true">{pressed}</Btn>
        <Btn {...BT} class={GHOST} aria-disabled="true">{other}</Btn>
      </Div>
    </Div>
  )
}
