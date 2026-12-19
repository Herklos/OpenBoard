import type { LucideIcon } from "lucide-preact"
import { AlertTriangle, Check, Clock, Pause, Play, X } from "lucide-preact"
import { AH, Spn } from "../log/dom.tsx"

const VOCAB: Record<string, { label: string; tone: string; icon?: LucideIcon }> = {
  running: { label: "Running", tone: "accent", icon: Play },
  waiting: { label: "Waiting", tone: "warn", icon: Pause },
  approval: { label: "Approval", tone: "warn", icon: Pause },
  decision: { label: "Decision", tone: "warn", icon: Pause },
  question: { label: "Question", tone: "warn", icon: Pause },
  blocked: { label: "Blocked", tone: "danger", icon: AlertTriangle },
  failed: { label: "Failed", tone: "danger", icon: X },
  limit: { label: "Limit", tone: "info", icon: Clock },
  done: { label: "Done", tone: "ok", icon: Check },
  approved: { label: "Approved", tone: "ok", icon: Check },
  queued: { label: "Queued", tone: "info", icon: Clock },
  draft: { label: "Draft", tone: "neutral" },
  review: { label: "Review", tone: "info" },
  held: { label: "Held", tone: "warn", icon: Pause },
  advanced: { label: "Advanced", tone: "ok", icon: Check },
  filed: { label: "Filed", tone: "ok", icon: Check },
  rejected: { label: "Rejected", tone: "danger", icon: X },
  expired: { label: "Expired", tone: "danger", icon: X },
  check: { label: "Check", tone: "danger", icon: X },
  new: { label: "New", tone: "accent" },
  progress: { label: "In progress", tone: "accent" },
  shipped: { label: "Shipped", tone: "ok" },
  closed: { label: "Not planned", tone: "neutral" },
  needs: { label: "Needs you", tone: "warn" },
  needs_you: { label: "Needs you", tone: "warn", icon: Pause },
  decided: { label: "Decided", tone: "ok" },
  superseded: { label: "Superseded", tone: "neutral" },
  open: { label: "Open", tone: "neutral" },
}

export function Pill({ kind, label }: { kind: string; label?: string }) {
  const spec = VOCAB[kind] ?? { label: kind, tone: "neutral" }
  const Icon = spec.icon
  return (
    <Spn class={`pill pill-${spec.tone}`}>
      {Icon ? <Icon size={12} {...AH} /> : null}
      {label ?? spec.label}
    </Spn>
  )
}
