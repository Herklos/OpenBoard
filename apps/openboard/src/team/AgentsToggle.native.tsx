import { Pressable, Text, View } from "react-native"
import { computeHitSlop, ensureTouchTargetSize } from "../native/touch-target"
import { useTheme } from "../theme"

export function AgentsToggle({ open, onPress, dot, count = 0, compact = false }: {
  open: boolean
  onPress: () => void
  dot?: "ok" | "warn" | "danger" | null
  count?: number
  compact?: boolean
}) {
  const { theme } = useTheme()
  const c = theme.colors
  const dotColor = dot === "danger" ? c.danger : dot === "warn" ? c.warn : dot === "ok" ? c.ok : null
  const side = ensureTouchTargetSize(compact ? 32 : 34, true)
  const slop = computeHitSlop(compact ? 32 : 34, compact ? 32 : 34)
  const label = count > 0 ? `Agents ${count}` : "Agents"
  const ink = open ? c.ink : c.ink2
  return (
    <Pressable
      onPress={onPress}
      hitSlop={slop}
      testID="agents-rail-toggle"
      role="button"
      aria-label={label}
      aria-expanded={open}
      aria-controls="agents-rail"
      style={{ flexDirection: "row", gap: 6, minWidth: side, height: side, paddingHorizontal: compact ? 8 : 10, borderRadius: 8, backgroundColor: open ? c.surface3 : "transparent", alignItems: "center", justifyContent: "center", flexShrink: 0 }}
    >
      <Text aria-hidden style={{ color: ink, fontSize: 16, fontWeight: "600", lineHeight: 16 }}>{"🤖"}</Text>
      {!compact ? <Text numberOfLines={1} style={{ color: ink, fontSize: 13, fontWeight: "500", lineHeight: 16 }}>Agents</Text> : null}
      {dotColor ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor }} /> : null}
      {count > 0 ? <Text style={{ color: ink, fontSize: 12, fontWeight: "600" }}>{count}</Text> : null}
    </Pressable>
  )
}
