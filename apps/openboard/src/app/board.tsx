import { useState } from "react"
import { Pressable, Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { BoardView, CardDetailSheet, RoadmapView } from "../board"
import { parseBoardQuery } from "../board/model"
import { useTheme } from "../theme"

function one(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? ""
}

export default function BoardScreen() {
  const params = useLocalSearchParams()
  const router = useRouter()
  const { theme } = useTheme()
  const [query, setQuery] = useState(() => parseBoardQuery({
    scope: one(params.scope),
    q: one(params.q),
    epic: one(params.epic),
    agent: one(params.agent),
    type: one(params.type),
    blocked: one(params.blocked),
    done: one(params.done),
  }))
  const [view, setView] = useState<"board" | "roadmap">(one(params.view) === "roadmap" ? "roadmap" : "board")
  const [cardId, setCardId] = useState<string | null>(one(params.card) || null)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans, fontSize: theme.typography.body.fontSize }

  const selectCard = (id: string | null) => {
    setCardId(id)
    router.setParams({ card: id ?? undefined })
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg, paddingHorizontal: theme.layout.pagePadX, paddingTop: theme.layout.pagePadY, gap: theme.space[3] }}>
      <View style={{ flexDirection: "row", gap: theme.space[4], borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        {(["board", "roadmap"] as const).map((id) => {
          const on = view === id
          return (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => { setView(id); router.setParams({ view: id === "roadmap" ? "roadmap" : undefined }) }} style={{ paddingBottom: theme.space[2], borderBottomWidth: 2, borderBottomColor: on ? theme.colors.accent : "transparent" }}>
              <Text style={{ ...ink, fontWeight: on ? "700" : "500", color: on ? theme.colors.ink : theme.colors.ink2 }}>{id === "board" ? "Board" : "Roadmap"}</Text>
            </Pressable>
          )
        })}
      </View>
      {view === "board" ? <BoardView query={query} onQuery={setQuery} onSelect={selectCard} /> : <RoadmapView />}
      <CardDetailSheet cardId={cardId} onClose={() => selectCard(null)} />
    </View>
  )
}
