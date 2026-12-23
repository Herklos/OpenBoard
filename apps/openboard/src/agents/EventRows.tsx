import { Text, View } from "react-native"
import { useTheme } from "../theme"
import type { EventRow } from "./view-model"

export function EventRows({ rows, empty }: { rows: EventRow[]; empty?: string }) {
  const { theme } = useTheme()
  const c = theme.colors
  const meta = { color: c.ink2, fontSize: theme.typography.meta.fontSize }
  if (!rows.length) return empty ? <Text style={meta}>{empty}</Text> : null
  return (
    <View {...{ dataSet: { eventRows: "1" } }}>
      {rows.map((row, i) => (
        <View key={row.key} style={{ flexDirection: "row", alignItems: "baseline", gap: theme.space[3], paddingVertical: theme.space[1] + 2, borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>
          <Text style={{ ...meta, width: 56, flexShrink: 0, fontVariant: ["tabular-nums"] }}>{row.time || "—"}</Text>
          {row.verb ? <Text style={{ color: c.ink, fontWeight: "600", flexShrink: 0 }}>{row.verb}</Text> : null}
          <Text style={{ color: row.verb ? c.ink2 : c.ink, flex: 1, minWidth: 0 }} numberOfLines={2}>{row.target}</Text>
        </View>
      ))}
    </View>
  )
}
