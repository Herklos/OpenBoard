import { useEffect, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { useTheme } from "../../../theme"
import { useInstances } from "../../../instances/context"
import { boardLabel, nextTryMs, statusBadge } from "../../../instances/store"
import { isNative } from "../../../instances/kv-storage"
import { offlinePageCopy } from "./offline"

const UPGRADE_CMD = "curl -fsSL https://raw.githubusercontent.com/Herklos/OpenBoard/main/install.sh | bash -s -- update"
const HTTPS_HELP = "Use Tailscale Serve or an HTTPS reverse proxy, or set remote.allow_http_decisions: true in .board/config.yaml."

export function InstanceBanner() {
  const { colors } = useTheme().theme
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
    else if (status === "version_mismatch") setShowHelp((v) => !v)
  }
  const help = status === "read_only_http" ? HTTPS_HELP : status === "version_mismatch" ? `Run: ${UPGRADE_CMD}` : ""
  const danger = badge.tone === "danger"
  const label = empty ? "Pair a board" : offline ? "Retry now" : status === "version_mismatch" ? (copied ? "Copied" : showHelp ? "Hide command" : "Show update command") : badge.action
  return (
    <View testID="instance-banner" role="status" style={{ gap: 6, marginTop: 12, marginHorizontal: 16, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
          <View aria-hidden style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: danger ? colors.dangerSoft : colors.warnSoft }}>
            <Text style={{ color: danger ? colors.danger : colors.warn, fontSize: 12, fontWeight: "700" }}>{badge.glyph}</Text>
          </View>
          <Text style={{ flex: 1, color: colors.ink, fontSize: 13 }}>{text}</Text>
        </View>
        {badge.action ? (
          <Pressable role="button" onPress={onAction} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: colors.borderStrong }}>
            <Text style={{ color: colors.ink, fontSize: 12, fontWeight: "600" }}>{label}</Text>
          </Pressable>
        ) : null}
      </View>
      {showHelp && help ? <Text selectable testID="instance-banner-help" style={{ color: colors.ink2, fontSize: 12 }}>{help}</Text> : null}
    </View>
  )
}
