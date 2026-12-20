import { Pressable, Text, View } from "react-native"
import type { SignalItem } from "@openboard/api"
import { Card, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { formatSignalAge, signalStatusLabel, signalTone, type SignalStatus } from "./model"

const TABS: SignalStatus[] = ["new", "progress", "shipped", "closed"]

export function SignalsSection({ status, counts, items, onStatus, onOpen }: {
  status: SignalStatus
  counts: Record<string, number>
  items: SignalItem[]
  onStatus: (status: SignalStatus) => void
  onOpen: (id: string) => void
}) {
  const { theme } = useTheme()
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans }
  return (
    <View style={{ gap: theme.space[2] }}>
      <View accessibilityLabel="Signal status" style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
        {TABS.map((tab) => <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: status === tab }} onPress={() => onStatus(tab)}><Pill tone={status === tab ? "accent" : "neutral"}>{`${signalStatusLabel(tab)} ${counts[tab] ?? ""}`.trim()}</Pill></Pressable>)}
      </View>
      {items.length ? items.map((item) => (
        <Card key={item.id} onPress={() => onOpen(item.id)} accessibilityLabel={item.title}>
          <Text style={{ color: theme.colors.ink, fontWeight: "700" }}>{`${item.kind} ${item.id} ${item.title}`}</Text>
          <Pill tone={signalTone(item)}>{signalStatusLabel(item.status)}</Pill>
          <Text style={muted}>{[item.domain, formatSignalAge(item.age), item.links.join(" · "), item.note].filter(Boolean).join("\n")}</Text>
        </Card>
      )) : <Text style={muted}>No signals.</Text>}
    </View>
  )
}
