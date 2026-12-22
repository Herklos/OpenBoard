import { useState } from "react"
import { useInstances } from "./context"
import { statusBadge } from "./store"

export function InstanceBanner() {
  const { active, status, retry, setAddOpen } = useInstances()
  const [copied, setCopied] = useState(false)
  if (status === "connected" || status === "connecting") return null
  const badge = statusBadge(status)
  const toneClass = badge.tone === "danger" ? "banner banner-danger" : badge.tone === "warn" ? "banner banner-warn" : "banner banner-info"
  const onAction = () => {
    if (status === "reconnecting" || status === "unreachable") retry()
    else if (status === "revoked" || status === "expired" || status === "read_only_scope") setAddOpen(true)
    else if (status === "version_mismatch") {
      try { void navigator.clipboard?.writeText("npm i -g openboard@latest"); setCopied(true) } catch { /* ignore */ }
    }
  }
  return (
    <div data-testid="instance-banner" data-status={status} role="status" className={toneClass} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <span>{active.name}: {badge.label}{active.error ? ` — ${active.error}` : ""}</span>
      {badge.action && status !== "read_only_http" ? (
        <button type="button" className="btn btn-ghost" onClick={onAction} style={{ fontSize: 12 }}>
          {copied ? "Copied" : badge.action}
        </button>
      ) : null}
    </div>
  )
}
