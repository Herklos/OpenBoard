import { useEffect, useState } from "react"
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
  const paramView = one(params.view) === "roadmap" ? "roadmap" : "board"
  const paramCard = one(params.card) || null
  const [view, setView] = useState<"board" | "roadmap">(paramView)
  const [cardId, setCardId] = useState<string | null>(paramCard)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans, fontSize: theme.typography.body.fontSize }

  useEffect(() => {
    setView(paramView)
    setCardId(paramCard)
  }, [paramView, paramCard])

  const syncRoute = (nextView: "board" | "roadmap", nextCard: string | null) => {
    const next: Record<string, string> = {}
    for (const [key, value] of Object.entries(params)) {
      if (key === "view" || key === "card") continue
      if (typeof value === "string" && value) next[key] = value
    }
    if (nextView === "roadmap") next.view = "roadmap"
    if (nextCard) next.card = nextCard
    router.replace({ pathname: "/board", params: next })
  }

  const selectCard = (id: string | null) => {
    setCardId(id)
    syncRoute(view, id)
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg, paddingHorizontal: theme.layout.pagePadX, paddingTop: theme.layout.pagePadY, gap: theme.space[3] }}>
      <View style={{ flexDirection: "row", gap: theme.space[4], borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        {(["board", "roadmap"] as const).map((id) => {
          const on = view === id
          return (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => { setView(id); syncRoute(id, cardId) }} style={{ paddingBottom: theme.space[2], borderBottomWidth: 2, borderBottomColor: on ? theme.colors.accent : "transparent" }}>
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
