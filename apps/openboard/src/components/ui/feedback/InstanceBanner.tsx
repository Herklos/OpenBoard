import { useEffect, useState } from "react"
import { useInstances } from "../../../instances/context"
import { boardLabel, nextTryMs, statusBadge } from "../../../instances/store"
import { isNative } from "../../../instances/kv-storage"
import { offlinePageCopy } from "./offline"

const UPGRADE_CMD = "curl -fsSL https://raw.githubusercontent.com/Herklos/OpenBoard/main/install.sh | bash -s -- update"
const HTTPS_HELP = "Use Tailscale Serve or an HTTPS reverse proxy, or set remote.allow_http_decisions: true in .board/config.yaml."

export function InstanceBanner() {
  const { active, status, retry, setAddOpen } = useInstances()
  const [copied, setCopied] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [secs, setSecs] = useState<number | null>(null)
  const [seenAt] = useState(() => new Date())
  const offline = status === "reconnecting" || status === "unreachable"
  useEffect(() => {
    if (!offline) { setSecs(null); return }
    const end = Date.now() + (nextTryMs(active) ?? 8_000)
    const tick = () => setSecs(Math.max(0, Math.ceil((end - Date.now()) / 1000)))
    tick()
    const id = setInterval(tick, 250)
    return () => clearInterval(id)
  }, [status, active.misses, active.id, offline])
  if (status === "connected" || status === "connecting") return null
  const badge = statusBadge(status)
  const empty = isNative && active.kind === "local"
  const name = boardLabel(active)
  const note = offline ? offlinePageCopy({ hasLoaded: true, at: seenAt }).bannerNote : ""
  const text = empty ? "Pair a board to get started"
    : status === "reconnecting" ? "Reconnecting… Live updates paused. Your view may be a few seconds old."
    : status === "unreachable" ? `Offline. Can't reach the board server at ${active.host || name}.${note ? ` ${note}.` : ""}${secs != null ? ` Retrying in ${secs} s.` : ""}`
    : `${name}: ${badge.label}${active.error ? ` — ${active.error}` : ""}`
  const onAction = () => {
    if (offline) retry()
    else if (status === "revoked" || status === "expired" || status === "read_only_scope") setAddOpen(true)
    else if (status === "read_only_http") setShowHelp((v) => !v)
    else if (status === "version_mismatch") {
      if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(UPGRADE_CMD).then(() => setCopied(true), () => { setCopied(false); setShowHelp(true) })
      else setShowHelp((v) => !v)
    }
  }
  const help = status === "read_only_http" ? HTTPS_HELP : status === "version_mismatch" ? `Run: ${UPGRADE_CMD}` : ""
  const short = text.length > 120 ? `${text.slice(0, 110).trim()}…` : text
  const label = empty ? "Pair a board" : offline ? "Retry now" : status === "version_mismatch" ? (copied ? "Copied" : badge.action) : badge.action
  return (
    <div data-testid="instance-banner" role="status" className="ob-instance-banner stall">
      <div>
        <div className="stall-copy">
          <span className="stall-icon" aria-hidden="true">{badge.glyph}</span>
          <span><span className="stall-long">{text}</span><span className="stall-short">{short}</span></span>
        </div>
        {badge.action ? <button type="button" className="ob-btn" onClick={onAction}>{label}</button> : null}
      </div>
      {showHelp && help ? <div data-testid="instance-banner-help">{help}</div> : null}
    </div>
  )
}
