import { useEffect, useRef, useState } from "react"
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native"
import { domClass } from "../web-attrs"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { Button, Card, Pill } from "../components/ui"
import { useTheme, useViewport } from "../theme"
import { ACTIVITY_FILTERS, ACTIVITY_RANGES, activityHourBars, formatActivitySentence, formatCostUsd, formatDayHeading, DEFAULT_ACTIVITY_ROUTE, groupActivityByDay, nextActivitySyncAction, readActivityRoute, type ActivityQueryState } from "./model"
import { SessionLogSheet } from "./SessionLogSheet"
import { useActivityData } from "./use-activity-data"

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10)
}

export function ActivityView() {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const router = useRouter()
  const params = useLocalSearchParams()
  const [query, setQuery] = useState<ActivityQueryState>(DEFAULT_ACTIVITY_ROUTE.query)
  const [text, setText] = useState("")
  const [cardId, setCardId] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const data = useActivityData(query)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }
  const summary = data.page?.summary
  const groups = groupActivityByDay(data.rows, data.page?.days ?? [])
  const tokens = query.q.split(/\s+/).filter(Boolean)
  const today = todayStamp()

  const incomingRoute = readActivityRoute(params)
  const incomingKey = JSON.stringify(incomingRoute)
  const prevIncomingRef = useRef(DEFAULT_ACTIVITY_ROUTE)
  const pendingWriteRef = useRef<ReturnType<typeof readActivityRoute> | null>(null)
  const draftRef = useRef(text)
  draftRef.current = text

  useEffect(() => {
    const prev = prevIncomingRef.current
    const local = { query, session: sessionId, card: cardId }
    const step = nextActivitySyncAction(prev, incomingRoute, local, draftRef.current, pendingWriteRef.current)
    if (step.action === "ack-local") {
      prevIncomingRef.current = incomingRoute
      pendingWriteRef.current = null
      const follow = nextActivitySyncAction(incomingRoute, incomingRoute, local, draftRef.current, null)
      if (follow.action === "set-params") {
        pendingWriteRef.current = local
        router.setParams(follow.params)
      }
      return
    }
    if (step.action === "apply-incoming") {
      pendingWriteRef.current = null
      prevIncomingRef.current = incomingRoute
      if (step.queryChanged) {
        setQuery((prevQuery) => step.qChanged ? incomingRoute.query : { ...prevQuery, range: incomingRoute.query.range, filter: incomingRoute.query.filter })
        if (step.qChanged) setText(step.text)
      }
      setSessionId(incomingRoute.session)
      setCardId(incomingRoute.card)
      return
    }
    if (step.action === "set-params") {
      pendingWriteRef.current = local
      router.setParams(step.params)
    }
  }, [incomingKey, query, sessionId, cardId, router])

  useEffect(() => {
    if (Platform.OS !== "web") return
    const bind = () => {
      const input = document.querySelector('input[aria-label="Filter by role, card or tag"]') as HTMLInputElement | null
      if (!input || input.dataset.qbound) return
      input.dataset.qbound = "1"
      input.addEventListener("input", () => setText(input.value))
    }
    bind()
    const timer = window.setInterval(bind, 50)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (Platform.OS !== "web") return
    const openLog = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null
      const button = target?.closest("button[data-session]")
      const session = button?.getAttribute("data-session") || ""
      if (session) setSessionId(session)
    }
    document.addEventListener("click", openLog, true)
    document.addEventListener("pointerdown", openLog, true)
    return () => {
      document.removeEventListener("click", openLog, true)
      document.removeEventListener("pointerdown", openLog, true)
    }
  }, [])

  useEffect(() => {
    const handle = setTimeout(() => {
      const next = text.trim()
      setQuery((prev) => prev.q === next ? prev : { ...prev, q: next })
    }, 250)
    return () => clearTimeout(handle)
  }, [text])

  const dropToken = (token: string) => {
    const next = tokens.filter((item) => item !== token).join(" ")
    setText(next)
    setQuery((prev) => ({ ...prev, q: next }))
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: isPhone ? theme.space[4] : theme.layout.pagePadX, paddingVertical: theme.layout.pagePadY, paddingBottom: isPhone ? 96 : theme.layout.pagePadY, gap: theme.space[3], width: "100%", maxWidth: isPhone ? undefined : 980, alignSelf: "center" }}>
        <Text accessibilityRole="header" style={{ ...ink, fontSize: theme.typography.section.fontSize + (isPhone ? 4 : 8), fontWeight: "700" }}>Activity</Text>
        {summary && query.range === incomingRoute.query.range && query.filter === incomingRoute.query.filter ? <View style={{ flexDirection: isPhone ? "column" : "row", gap: theme.space[3] }}>
          <Stat label="Sessions" value={String(summary.sessions)} />
          <Stat label="Cards advanced" value={summary ? String(summary.cardsAdvanced ?? summary.cardsDone) : "—"} />
          <Stat label="Waiting on you" value={summary ? String(summary.waitingOnYou ?? 0) : "—"} onPress={() => router.replace("/needs")} />
          <Stat label="Cost" value={summary ? formatCostUsd(summary.costUsd) : "—"} />
          <Stat label="Problems" value={String(data.page?.problems ?? 0)} />
        </View> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
          {ACTIVITY_RANGES.map((range) => (
            <Pressable key={range.id} accessibilityRole="button" accessibilityLabel={range.label} accessibilityState={{ selected: query.range === range.id }} aria-pressed={query.range === range.id} onPress={() => setQuery((prev) => ({ ...prev, range: range.id }))}>
              <Pill tone={query.range === range.id ? "accent" : "neutral"}>{range.label}</Pill>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
          {ACTIVITY_FILTERS.map((filter) => {
            const label = filter.id === "problems" && data.page?.problems ? `${filter.label} ${data.page.problems}` : filter.label
            return (
              <Pressable key={filter.id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: query.filter === filter.id }} onPress={() => setQuery((prev) => ({ ...prev, filter: filter.id }))}>
                <Pill tone={query.filter === filter.id ? "accent" : "neutral"}>{label}</Pill>
              </Pressable>
            )
          })}
          {tokens.map((token) => (
            <Pressable key={token} accessibilityRole="button" accessibilityLabel={`Remove ${token}`} onPress={() => dropToken(token)}>
              <Pill tone="neutral">{`${token} ×`}</Pill>
            </Pressable>
          ))}
        </View>
        <TextInput
          ref={domClass("search")}
          value={text}
          onChangeText={setText}
          placeholder="Filter by role, card or tag"
          accessibilityLabel="Filter by role, card or tag"
          placeholderTextColor={theme.colors.ink3}
          style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, color: theme.colors.ink, padding: theme.space[2], fontFamily: theme.fonts.sans, backgroundColor: theme.colors.surface1 }}
        />
        {data.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{data.error}</Text> : null}
        {data.loading && !data.rows.length ? <Text style={muted}>Loading…</Text> : null}
        <View {...{ dataSet: { activityChart: "1" } }} style={{ flexDirection: "row", height: 48, alignItems: "flex-end", gap: 2 }}>
          {activityHourBars(summary).map((bar, hour) => (
            <View
              key={hour}
              {...{ dataSet: { hour: String(hour), stub: bar.stub ? "1" : undefined, minutes: String(bar.minutes) } }}
              style={{ flex: 1, height: bar.stub ? 2 : Math.max(4, Math.round(bar.height * 0.44)), backgroundColor: bar.stub ? theme.colors.surface3 : theme.colors.accent }}
            />
          ))}
        </View>
        {groups.map((group) => (
          <View key={group.day} style={{ gap: theme.space[2] }}>
            {Platform.OS === "web" ? <div style={{ position: "sticky", top: 0, background: theme.colors.bg, color: theme.colors.ink, fontWeight: 700 }}>{formatDayHeading(group.day, today)} · {group.items} · {formatCostUsd(group.costUsd)}</div> : <Text style={{ ...ink, fontWeight: "700" }}>{formatDayHeading(group.day, today)} · {group.items} · {formatCostUsd(group.costUsd)}</Text>}
            {group.rows.map((row, index) => {
              const name = row.who?.name || row.actor
              const steps = row.tools?.total ?? row.events ?? 0
              return (
                <Card key={`${row.ts}-${row.card ?? ""}-${index}`} padding="compact">
                  <View ref={domClass("feed-row")} style={{ flexDirection: "row", gap: theme.space[2], alignItems: "flex-start" }}>
                    {Platform.OS === "web" ? <svg aria-hidden="true" width="12" height="12" /> : null}
                    <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: theme.colors.surface2, alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ ...ink, fontWeight: "700" }}>{name.slice(0, 1).toUpperCase()}</Text>
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
                        <Text style={ink}>{formatActivitySentence(row)}</Text>
                        {row.card ? (
                          <Pressable accessibilityRole="button" accessibilityLabel={row.card} onPress={() => setCardId(row.card)}>
                            {Platform.OS === "web" ? <span>{row.card}</span> : <Pill tone="neutral">{row.card}</Pill>}
                          </Pressable>
                        ) : null}
                        {row.pill ? <Pill tone={row.problem ? "danger" : "info"}>{row.pill.label}</Pill> : null}
                        <Text style={muted}>{row.clock}</Text>
                      </View>
                      {row.reason ? <Text style={muted}>{row.reason}</Text> : null}
                      {(row.changes ?? []).map((change) => (
                        <Text key={change.field} style={muted}>{change.field} {change.from} → {change.to}</Text>
                      ))}
                      {row.session ? (Platform.OS === "web" ? <button type="button" role="button" data-session={row.session} onClick={() => setSessionId(row.session ?? null)}>{`View log · ${steps} steps`}</button> : <Button size="sm" variant="ghost" onPress={() => setSessionId(row.session ?? null)}>{`View log · ${steps} steps`}</Button>) : null}
                    </View>
                  </View>
                </Card>
              )
            })}
          </View>
        ))}
        {data.cursor ? <Button variant="secondary" busy={data.loadingMore} testID="activity-more" onPress={data.loadMore}>Load more</Button> : null}
        {!data.loading && groups.length === 0 ? (
          <Card>
            <Text style={{ ...ink, fontWeight: "700" }}>Nothing in this range</Text>
            <Text style={muted}>Sessions, card changes, and problems will show up here.</Text>
            {query.range === "24h" ? <Button variant="secondary" onPress={() => setQuery((prev) => ({ ...prev, range: "7d" }))}>Show 7 days</Button> : null}
          </Card>
        ) : null}
      </ScrollView>
      <CardDetailSheet cardId={cardId} onClose={() => setCardId(null)} onOpen={setCardId} />
      <SessionLogSheet sessionId={sessionId} onClose={() => setSessionId(null)} />
    </View>
  )
}

function Stat({ label, value, onPress }: { label: string; value: string; onPress?: () => void }) {
  const { theme } = useTheme()
  const body = (
    <Card padding="compact" style={{ flex: 1 }}>
      <Text style={{ color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize }}>{label}</Text>
      <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontWeight: "700", fontSize: theme.typography.card.fontSize }}>{value}</Text>
    </Card>
  )
  if (!onPress) return body
  return <Pressable accessibilityRole="button" onPress={onPress} style={{ flex: 1 }}>{body}</Pressable>
}
