import { useState } from "react"
import { Text, View } from "react-native"
import { Button, Card, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { formatAge, type RefusedItem } from "./model"

export function RejectedSection({ items, writeMode, busy, onOpen, onRetry, onDismiss }: {
  items: RefusedItem[]
  writeMode: boolean
  busy: boolean
  onOpen: (id: string) => void
  onRetry: (id: string) => void
  onDismiss: (id: string) => void
}) {
  const { theme } = useTheme()
  const [open, setOpen] = useState<string | null>(null)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  if (!items.length) return null
  return (
    <View style={{ gap: theme.space[2] }}>
      <Text style={{ ...ink, fontSize: theme.typography.section.fontSize, lineHeight: theme.typography.section.lineHeight, fontWeight: "700" }}>Rejected inbox files</Text>
      {items.map((item) => {
        const shown = open === item.id
        return (
          <Card key={item.id} tone="danger" padding="compact">
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
              <Pill tone="danger">{item.target || item.id}</Pill>
              <Text style={{ ...ink, flex: 1 }}>{item.message || item.action || "Rejected"}</Text>
              {item.ageMs ? <Text style={muted}>{formatAge(item.ageMs / 1000)}</Text> : null}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], marginTop: theme.space[2] }}>
              <Button size="sm" disabled={busy || !writeMode} onPress={() => onRetry(item.id)}>Retry</Button>
              {item.target ? <Button size="sm" variant="secondary" onPress={() => onOpen(item.target)}>Open card</Button> : null}
              <Button size="sm" variant="ghost" disabled={busy || !writeMode} onPress={() => onDismiss(item.id)}>Dismiss</Button>
              <Button size="sm" variant="ghost" onPress={() => setOpen(shown ? null : item.id)}>{shown ? "Hide" : "Details"}</Button>
            </View>
            {shown ? (
              <View style={{ marginTop: theme.space[2], gap: 4 }}>
                <Text style={muted}>{item.action} · {item.code}</Text>
                {item.next ? <Text style={ink}>{item.next}</Text> : null}
                {item.path ? <Text style={muted}>{item.path}</Text> : null}
              </View>
            ) : null}
            {!writeMode ? <Text style={{ ...muted, marginTop: theme.space[2] }}>Read-only. Retry and dismiss are unavailable.</Text> : null}
          </Card>
        )
      })}
    </View>
  )
}
