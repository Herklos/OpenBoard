import { Pressable, Text, View } from "react-native"
import type { DecisionItem } from "@openboard/api"
import { Button, Card, EmptyState, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { decisionStatusLabel, decisionTone, type DecisionFilter } from "./model"

const FILTERS: DecisionFilter[] = ["all", "needs", "decided", "superseded"]

export function DecisionsSection({ status, counts, items, onStatus, onOpen }: { status: DecisionFilter
  counts: Record<string, number>
  items: DecisionItem[]
  onStatus: (status: DecisionFilter) => void
  onOpen: (id: string) => void
}) {
  const { theme } = useTheme()
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }
  return (
    <View style={{ gap: theme.space[3] }}>
      <View accessibilityLabel="Decision status" style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
        {FILTERS.map((tab) => (
          <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected: status === tab }} onPress={() => onStatus(tab)}>
            <Pill tone={status === tab ? "accent" : "neutral"}>{`${decisionStatusLabel(tab)} ${counts[tab] ?? ""}`.trim()}</Pill>
          </Pressable>
        ))}
      </View>
      {items.length ? (
        <View style={{ gap: theme.space[2] }}>
          {items.map((item) => (
            <Card key={item.id} padding="compact" onPress={() => onOpen(item.id)} accessibilityLabel={item.title}>
              <View style={{ gap: theme.space[1] }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2], flexWrap: "wrap" }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], flex: 1, minWidth: 0, flexWrap: "wrap" }}>
                    <Text style={{ fontFamily: theme.fonts.mono, fontSize: theme.typography.meta.fontSize, color: theme.colors.ink2 }}>{item.id}</Text>
                    <Text style={{ color: theme.colors.ink, fontWeight: "600", flexShrink: 1 }}>{item.title}</Text>
                  </View>
                  <Pill tone={decisionTone(item)}>{decisionStatusLabel(item.status)}</Pill>
                </View>
                {[item.from, item.date].filter(Boolean).length ? (
                  <Text style={muted}>{[item.from, item.date].filter(Boolean).join(" · ")}</Text>
                ) : null}
              </View>
            </Card>
          ))}
        </View>
      ) : (
        <EmptyState
          title="No decisions yet"
          body="Product and architecture decisions recorded for this board appear here."
          action={status !== "all" ? <Button variant="secondary" size="sm" onPress={() => onStatus("all")}>Show all decisions</Button> : undefined}
        />
      )}
    </View>
  )
}
