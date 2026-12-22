import { Pressable, Text, View } from "react-native"
import type { BoardCard } from "@openboard/api"
import { Button, Card, Pill } from "../../components/ui"
import { useTheme } from "../../theme"

export function ArchivedCardsStrip({
  cards,
  write,
  busyId,
  onSelect,
  onRestore,
}: {
  cards: BoardCard[]
  write: boolean
  busyId: string | null
  onSelect: (id: string) => void
  onRestore: (id: string) => void
}) {
  const { theme } = useTheme()
  const ink = { color: theme.colors.ink, fontSize: theme.typography.body.fontSize }
  const meta = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }
  return (
    <View style={{ gap: theme.space[2] }}>
      <Text style={{ ...ink, fontWeight: "700" }}>{`Archived (${cards.length})`}</Text>
      {cards.length === 0 ? <Text style={meta}>No archived cards.</Text> : null}
      {cards.map((card) => (
        <Card key={card.id} padding="compact">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space[2] }}>
            <Pressable style={{ flex: 1, gap: 2 }} onPress={() => onSelect(card.id)}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2] }}>
                <Pill tone="neutral">{card.id}</Pill>
                <Text style={meta}>{card.type}</Text>
              </View>
              <Text style={ink}>{card.title}</Text>
            </Pressable>
            {write ? (
              <Button variant="secondary" size="sm" disabled={busyId === card.id} onPress={() => onRestore(card.id)}>
                Restore
              </Button>
            ) : null}
          </View>
        </Card>
      ))}
    </View>
  )
}
