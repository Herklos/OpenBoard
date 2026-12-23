import { useEffect, useRef, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { domClass, webAttrs } from "../web-attrs"
import { useLocalSearchParams, useRouter } from "expo-router"
import { BoardView } from "../board/BoardView"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { RoadmapView } from "../board/RoadmapView"
import { parseBoardQuery, serializeBoardParams } from "../board/model"
import { SetupCard } from "../board/SetupCard"
import { ViewsMenu } from "../board/ViewsMenu"
import { useShellMeta } from "../components/shell/shell-meta"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"

function one(value: string | string[] | undefined): string { return Array.isArray(value) ? value[0] ?? "" : value ?? ""
}

export default function BoardScreen() { const params = useLocalSearchParams()
  const router = useRouter()
  const { theme } = useTheme()
  const { write } = useShellMeta()
  const { generation } = useInstances()
  const paramQuery = parseBoardQuery({ scope: one(params.scope),
    q: one(params.q),
    epic: one(params.epic),
    agent: one(params.agent),
    type: one(params.type),
    blocked: one(params.blocked),
    done: one(params.done),
    archived: one(params.archived),
  })
  const paramView = one(params.view) === "roadmap" || one(params.tab) === "roadmap" ? "roadmap" : "board"
  const paramCard = one(params.card) || null
  const paramRoadmap = { release: one(params.release), released: one(params.released) === "1" || one(params.released) === "true" }
  const paramFilterKey = JSON.stringify(serializeBoardParams(paramQuery, "board", null))
  const roadmapKey = `${paramRoadmap.release}|${paramRoadmap.released ? 1 : 0}`
  const defaultQuery = parseBoardQuery({})
  const defaultFilterKey = JSON.stringify(serializeBoardParams(defaultQuery, "board", null))
  const [query, setQuery] = useState(defaultQuery)
  const [view, setView] = useState<"board" | "roadmap">("board")
  const [cardId, setCardId] = useState<string | null>(paramCard || null)
  const [heading, setHeading] = useState(false)
  useEffect(() => { setHeading(true) }, [])
  const [roadmap, setRoadmap] = useState({ release: "", released: false })
  const prevParamFilterKeyRef = useRef(defaultFilterKey)
  const prevRoadmapKeyRef = useRef("|0")
  const ink = { color: theme.colors.ink, fontSize: theme.typography.body.fontSize }

  useEffect(() => { if (prevParamFilterKeyRef.current !== paramFilterKey) { prevParamFilterKeyRef.current = paramFilterKey
      setQuery(paramQuery)
    }
  }, [paramFilterKey])

  useEffect(() => { if (prevRoadmapKeyRef.current !== roadmapKey) { prevRoadmapKeyRef.current = roadmapKey
      setRoadmap(paramRoadmap)
    }
  }, [roadmapKey])

  useEffect(() => { setView(paramView)
  }, [paramView])

  useEffect(() => { setCardId(paramCard || null)
  }, [paramCard])

  const prevGenRef = useRef(generation)
  useEffect(() => {
    if (prevGenRef.current === generation) return
    prevGenRef.current = generation
    setCardId(null)
    if (paramCard) router.setParams({ card: undefined, "#": undefined })
  }, [generation, paramCard, router])

  const syncRoute = (nextView: "board" | "roadmap", nextCard: string | null, nextQuery: typeof query, nextRoadmap: typeof roadmap = roadmap) => { router.replace({ pathname: "/board", params: serializeBoardParams(nextQuery, nextView, nextCard, nextRoadmap) })
  }

  const updateQuery = (nextQuery: typeof query) => { setQuery(nextQuery)
    syncRoute(view, cardId, nextQuery)
  }

  const selectCard = (id: string | null) => { setCardId(id)
    router.setParams({ card: id ?? undefined, "#": undefined })
  }

  const openLinked = (id: string) => { setCardId(id)
    router.push({ pathname: "/board", params: serializeBoardParams(query, view, id, roadmap) })
  }

  const switchView = (id: "board" | "roadmap") => { setView(id)
    syncRoute(id, cardId, query)
  }

  const applyView = (queryText: string) => { const params = new URLSearchParams(queryText)
    const nextView = params.get("view") === "roadmap" || params.get("tab") === "roadmap" ? "roadmap" : "board"
    params.delete("view")
    params.delete("tab")
    const nextQuery = parseBoardQuery({ scope: params.get("scope") ?? "",
      q: params.get("q") ?? "",
      epic: params.get("epic") ?? "",
      agent: params.get("agent") ?? "",
      type: params.get("type") ?? "",
      blocked: params.get("blocked") ?? "",
      done: params.get("done") ?? "",
      archived: params.get("archived") ?? "",
    })
    const nextRoadmap = { release: params.get("release") ?? roadmap.release,
      released: params.get("released") === "1" || params.get("released") === "true" ? true : params.has("released") ? false : roadmap.released,
    }
    const nextCard = params.get("card") || cardId
    setView(nextView)
    setQuery(nextQuery)
    setRoadmap(nextRoadmap)
    if (nextCard !== cardId) setCardId(nextCard)
    syncRoute(nextView, nextCard, nextQuery, nextRoadmap)
  }

  return (
    <View ref={domClass("surface")} style={{ flex: 1, backgroundColor: theme.colors.bg, paddingHorizontal: theme.layout.pagePadX, paddingTop: theme.layout.pagePadY, gap: theme.space[3] }}>
      {Platform.OS === "web" ? (
        <header {...webAttrs({ className: "page-head" })} style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {heading ? <h1 style={{ color: theme.colors.ink, fontSize: 28, margin: 0 }}>{view === "roadmap" ? "Roadmap" : "Board"}</h1> : <span style={{ color: theme.colors.ink, fontSize: 28 }}>{view === "roadmap" ? "Roadmap" : "Board"}</span>}
          <ViewsMenu write={write} onApply={applyView} />
        </header>
      ) : null}
      <SetupCard write={write} />
      <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: theme.space[4], borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        {(["board", "roadmap"] as const).map((id) => { const on = view === id
          return (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: on }} aria-selected={on} onPress={() => switchView(id)} style={{ paddingBottom: theme.space[2], borderBottomWidth: 2, borderBottomColor: on ? theme.colors.accent : "transparent" }}>
              <Text style={{ ...ink, fontWeight: on ? "700" : "500", color: on ? theme.colors.ink : theme.colors.ink2 }}>{id === "board" ? "Board" : "Roadmap"}</Text>
            </Pressable>
          )
        })}
      </View>
      {view === "board" ? <BoardView query={query} onQuery={updateQuery} onSelect={selectCard} selectedCardId={cardId} /> : <RoadmapView release={roadmap.release} released={roadmap.released} onChange={(next) => { setRoadmap(next); syncRoute(view, cardId, query, next) }} />}
      <CardDetailSheet cardId={cardId} onClose={() => selectCard(null)} onOpen={openLinked} />
    </View>
  )
}
