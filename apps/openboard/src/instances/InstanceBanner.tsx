import { useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { useTheme } from "../theme"
import { useInstances } from "./context"
import { statusBadge } from "./store"

export function InstanceBanner() {
  const { theme } = useTheme()
  const { colors } = theme
  const { active, status, retry, setAddOpen } = useInstances()
  const [copied, setCopied] = useState(false)
  if (status === "connected" || status === "connecting") return null
  const badge = statusBadge(status)
  const fg = badge.tone === "danger" ? colors.danger : badge.tone === "warn" ? colors.warn : colors.ink
  const onAction = () => {
    if (status === "reconnecting" || status === "unreachable") retry()
    else if (status === "revoked" || status === "expired" || status === "read_only_scope") setAddOpen(true)
    else if (status === "version_mismatch" && Platform.OS === "web") {
      try { void navigator.clipboard?.writeText("npm i -g openboard@latest"); setCopied(true) } catch { /* ignore */ }
    }
  }
  return (
    <View
      testID="instance-banner"
      role="status"
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        backgroundColor: colors.surface2,
      }}
    >
      <Text style={{ flex: 1, color: fg, fontSize: 13 }}>
        {`${active.name}: ${badge.label}${active.error ? ` — ${active.error}` : ""}`}
      </Text>
      {badge.action && status !== "read_only_http" && (status !== "version_mismatch" || Platform.OS === "web") ? (
        <Pressable role="button" onPress={onAction} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}>
          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>{copied ? "Copied" : badge.action}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
