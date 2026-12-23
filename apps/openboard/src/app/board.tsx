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
import { Page } from "../components/ui"
import { segmentStyle, segmentedStyle } from "../components/ui/form/form-style"
import { textStyle } from "../components/ui/text-style"
import { useInstances } from "../instances/context"
import { useTheme, useViewport } from "../theme"

function one(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? ""
}

export default function BoardScreen() {
  const params = useLocalSearchParams()
  const router = useRouter()
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const { write } = useShellMeta()
  const { generation } = useInstances()
  const paramQuery = parseBoardQuery({
    scope: one(params.scope),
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
  useEffect(() => { if (typeof document !== "undefined" && !document.querySelector('link[href="/expo.css"]')) document.head.appendChild(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/expo.css" })) }, [])
  const [roadmap, setRoadmap] = useState({ release: "", released: false })
  const prevParamFilterKeyRef = useRef(defaultFilterKey)
  const prevRoadmapKeyRef = useRef("|0")

  useEffect(() => {
    if (prevParamFilterKeyRef.current !== paramFilterKey) {
      prevParamFilterKeyRef.current = paramFilterKey
      setQuery(paramQuery)
    }
  }, [paramFilterKey])

  useEffect(() => {
    if (prevRoadmapKeyRef.current !== roadmapKey) {
      prevRoadmapKeyRef.current = roadmapKey
      setRoadmap(paramRoadmap)
    }
  }, [roadmapKey])

  useEffect(() => { setView(paramView) }, [paramView])
  useEffect(() => { setCardId(paramCard || null) }, [paramCard])

  const prevGenRef = useRef(generation)
  useEffect(() => {
    if (prevGenRef.current === generation) return
    prevGenRef.current = generation
    setCardId(null)
    if (paramCard) router.setParams({ card: undefined, "#": undefined })
  }, [generation, paramCard, router])

  const syncRoute = (nextView: "board" | "roadmap", nextCard: string | null, nextQuery: typeof query, nextRoadmap: typeof roadmap = roadmap) => {
    router.replace({ pathname: "/board", params: serializeBoardParams(nextQuery, nextView, nextCard, nextRoadmap) })
  }

  const updateQuery = (nextQuery: typeof query) => {
    setQuery(nextQuery)
    syncRoute(view, cardId, nextQuery)
  }

  const selectCard = (id: string | null) => {
    setCardId(id)
    router.setParams({ card: id ?? undefined, "#": undefined })
  }

  const openLinked = (id: string) => { setCardId(id)
    router.push({ pathname: "/board", params: serializeBoardParams(query, view, id, roadmap) })
  }

  const switchView = (id: "board" | "roadmap") => {
    setView(id)
    syncRoute(id, cardId, query)
  }

  const applyView = (queryText: string) => {
    const p = new URLSearchParams(queryText)
    const nextView = p.get("view") === "roadmap" || p.get("tab") === "roadmap" ? "roadmap" : "board"
    p.delete("view")
    p.delete("tab")
    const nextQuery = parseBoardQuery({
      scope: p.get("scope") ?? "",
      q: p.get("q") ?? "",
      epic: p.get("epic") ?? "",
      agent: p.get("agent") ?? "",
      type: p.get("type") ?? "",
      blocked: p.get("blocked") ?? "",
      done: p.get("done") ?? "",
      archived: p.get("archived") ?? "",
    })
    const nextRoadmap = {
      release: p.get("release") ?? roadmap.release,
      released: p.get("released") === "1" || p.get("released") === "true" ? true : p.has("released") ? false : roadmap.released,
    }
    const nextCard = p.get("card") || cardId
    setView(nextView)
    setQuery(nextQuery)
    setRoadmap(nextRoadmap)
    if (nextCard !== cardId) setCardId(nextCard)
    syncRoute(nextView, nextCard, nextQuery, nextRoadmap)
  }

  const titleStyle = { color: theme.colors.ink, fontSize: theme.pageTitle.fontSize, lineHeight: `${theme.pageTitle.lineHeight}px`, fontWeight: 700, margin: 0 }

  return (
    <Page width="full">
      <View ref={domClass("surface")} style={{ flex: 1, backgroundColor: theme.colors.bg, gap: theme.space[3] }}>
        {Platform.OS === "web" ? (
          <header {...webAttrs({ className: "page-head" })}>
            {heading ? <h1 style={titleStyle}>{view === "roadmap" ? "Roadmap" : "Board"}</h1> : <span style={titleStyle}>{view === "roadmap" ? "Roadmap" : "Board"}</span>}
            <ViewsMenu write={write} onApply={applyView} />
          </header>
        ) : null}
        <View ref={domClass("board-pad")} style={{ gap: theme.space[3], flexGrow: 0, flexShrink: 0 }}>
          <SetupCard write={write} />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View accessibilityRole="tablist" accessibilityLabel="Board view" style={segmentedStyle(theme)}>
              {(["board", "roadmap"] as const).map((id) => {
                const on = view === id
                return (
                  <Pressable
                    key={id}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    aria-selected={on}
                    onPress={() => switchView(id)}
                    style={segmentStyle(theme, { selected: on, isPhone })}
                  >
                    <Text style={textStyle(theme, "row", on ? theme.colors.ink : theme.colors.ink2, on ? "600" : "500")}>
                      {id === "board" ? "Board" : "Roadmap"}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          </View>
        </View>
        {view === "board" ? (
          <BoardView query={query} onQuery={updateQuery} onSelect={selectCard} selectedCardId={cardId} />
        ) : (
          <View ref={domClass("board-pad")} style={{ flex: 1 }}>
            <RoadmapView release={roadmap.release} released={roadmap.released} onChange={(next) => { setRoadmap(next); syncRoute(view, cardId, query, next) }} />
          </View>
        )}
        <CardDetailSheet cardId={cardId} onClose={() => selectCard(null)} onOpen={openLinked} />
      </View>
    </Page>
  )
}
