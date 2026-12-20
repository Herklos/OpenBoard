import { Pressable, Text, View } from "react-native"
import type { DecisionItem } from "@openboard/api"
import { Card, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { decisionStatusLabel, decisionTone, type DecisionFilter } from "./model"

const FILTERS: DecisionFilter[] = ["all", "needs", "decided", "superseded"]

export function DecisionsSection({ status, counts, items, onStatus, onOpen }: {
  status: DecisionFilter
  counts: Record<string, number>
  items: DecisionItem[]
  onStatus: (status: DecisionFilter) => void
  onOpen: (id: string) => void
}) {
  const { theme } = useTheme()
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans }
  return (
    <View style={{ gap: theme.space[2] }}>
      <View accessibilityLabel="Decision status" style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
        {FILTERS.map((tab) => <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: status === tab }} onPress={() => onStatus(tab)}><Pill tone={status === tab ? "accent" : "neutral"}>{`${decisionStatusLabel(tab)} ${counts[tab] ?? ""}`.trim()}</Pill></Pressable>)}
      </View>
      {items.length ? items.map((item) => (
        <Card key={item.id} onPress={() => onOpen(item.id)} accessibilityLabel={item.title}>
          <Text style={{ color: theme.colors.ink, fontWeight: "700" }}>{`${item.id} ${item.title}`}</Text>
          <Pill tone={decisionTone(item)}>{decisionStatusLabel(item.status)}</Pill>
          <Text style={muted}>{[item.from, item.date].filter(Boolean).join(" · ")}</Text>
        </Card>
      )) : <Text style={muted}>No decisions.</Text>}
    </View>
  )
}
