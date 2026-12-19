import { useEffect, useState } from "react"
import { Pressable, Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { BoardView, CardDetailSheet, RoadmapView } from "../board"
import { parseBoardQuery, serializeBoardParams } from "../board/model"
import { useTheme } from "../theme"

function one(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? ""
}

export default function BoardScreen() {
  const params = useLocalSearchParams()
  const router = useRouter()
  const { theme } = useTheme()
  const paramQuery = parseBoardQuery({
    scope: one(params.scope),
    q: one(params.q),
    epic: one(params.epic),
    agent: one(params.agent),
    type: one(params.type),
    blocked: one(params.blocked),
    done: one(params.done),
  })
  const paramView = one(params.view) === "roadmap" ? "roadmap" : "board"
  const paramCard = one(params.card) || null
  const paramKey = JSON.stringify(serializeBoardParams(paramQuery, paramView, paramCard))
  const filterKey = JSON.stringify(serializeBoardParams(paramQuery, "board", null))
  const [query, setQuery] = useState(paramQuery)
  const [view, setView] = useState<"board" | "roadmap">(paramView)
  const [cardId, setCardId] = useState<string | null>(paramCard)
  const queryFilterKey = JSON.stringify(serializeBoardParams(query, "board", null))
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans, fontSize: theme.typography.body.fontSize }

  useEffect(() => {
    const parsed = JSON.parse(paramKey) as Record<string, string>
    if (filterKey !== queryFilterKey) setQuery(parseBoardQuery(parsed))
    setView(parsed.view === "roadmap" ? "roadmap" : "board")
    setCardId(parsed.card || null)
  }, [paramKey, filterKey, queryFilterKey])

  const syncRoute = (nextView: "board" | "roadmap", nextCard: string | null, nextQuery: typeof query) => {
    router.replace({ pathname: "/board", params: serializeBoardParams(nextQuery, nextView, nextCard) })
  }

  const updateQuery = (nextQuery: typeof query) => {
    setQuery(nextQuery)
    syncRoute(view, cardId, nextQuery)
  }

  const selectCard = (id: string | null) => {
    setCardId(id)
    syncRoute(view, id, query)
  }

  const switchView = (id: "board" | "roadmap") => {
    setView(id)
    syncRoute(id, cardId, query)
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg, paddingHorizontal: theme.layout.pagePadX, paddingTop: theme.layout.pagePadY, gap: theme.space[3] }}>
      <View style={{ flexDirection: "row", gap: theme.space[4], borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        {(["board", "roadmap"] as const).map((id) => {
          const on = view === id
          return (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => switchView(id)} style={{ paddingBottom: theme.space[2], borderBottomWidth: 2, borderBottomColor: on ? theme.colors.accent : "transparent" }}>
              <Text style={{ ...ink, fontWeight: on ? "700" : "500", color: on ? theme.colors.ink : theme.colors.ink2 }}>{id === "board" ? "Board" : "Roadmap"}</Text>
            </Pressable>
          )
        })}
      </View>
      {view === "board" ? <BoardView query={query} onQuery={updateQuery} onSelect={selectCard} /> : <RoadmapView />}
      <CardDetailSheet cardId={cardId} onClose={() => selectCard(null)} />
    </View>
  )
}
