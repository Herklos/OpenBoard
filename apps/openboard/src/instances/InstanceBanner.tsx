import { useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { useTheme } from "../theme"
import { useInstances } from "./context"
import { statusBadge } from "./store"
import { isNative } from "./kv-storage"

const UPGRADE_CMD = "curl -fsSL https://raw.githubusercontent.com/Herklos/OpenBoard/main/install.sh | bash -s -- update"
const HTTPS_HELP = "Use Tailscale Serve or an HTTPS reverse proxy, or set remote.allow_http_decisions: true in .board/config.yaml."

export function InstanceBanner() {
  const { theme } = useTheme()
  const { colors } = theme
  const { active, status, retry, setAddOpen } = useInstances()
  const [copied, setCopied] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  if (status === "connected" || status === "connecting") return null
  const badge = statusBadge(status)
  const empty = isNative && active.kind === "local"
  const fg = badge.tone === "danger" ? colors.danger : badge.tone === "warn" ? colors.warn : colors.ink
  const onAction = () => {
    if (status === "reconnecting" || status === "unreachable") retry()
    else if (status === "revoked" || status === "expired" || status === "read_only_scope") setAddOpen(true)
    else if (status === "read_only_http") setShowHelp((v) => !v)
    else if (status === "version_mismatch") {
      if (Platform.OS === "web" && typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
        void navigator.clipboard.writeText(UPGRADE_CMD).then(
          () => { setCopied(true) },
          () => { setCopied(false); setShowHelp(true) },
        )
      } else {
        setShowHelp((v) => !v)
      }
    }
  }
  const helpText = status === "read_only_http" ? HTTPS_HELP : status === "version_mismatch" ? `Run: ${UPGRADE_CMD}` : ""
  return (
    <View
      testID="instance-banner"
      role="status"
      style={{
        gap: 6,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        backgroundColor: colors.surface2,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <Text style={{ flex: 1, color: fg, fontSize: 13 }}>
          {empty ? "Pair a board to get started" : `${active.name}: ${badge.label}${active.error ? ` — ${active.error}` : ""}`}
        </Text>
        {badge.action ? (
          <Pressable role="button" onPress={onAction} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}>
            <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
              {empty ? "Pair a board" : status === "version_mismatch" ? (copied ? "Copied" : Platform.OS === "web" ? badge.action : (showHelp ? "Hide command" : "Show update command")) : badge.action}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {showHelp && helpText ? (
        <Text selectable testID="instance-banner-help" style={{ color: colors.ink2, fontSize: 12 }}>{helpText}</Text>
      ) : null}
    </View>
  )
}
