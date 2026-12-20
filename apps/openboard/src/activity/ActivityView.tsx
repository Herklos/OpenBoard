import { useEffect, useRef, useState } from "react"
import { Pressable, ScrollView, Text, TextInput, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { Button, Card, Pill } from "../components/ui"
import { useTheme, useViewport } from "../theme"
import { ACTIVITY_FILTERS, ACTIVITY_RANGES, formatActivitySentence, formatCostUsd, formatDayHeading, DEFAULT_ACTIVITY_ROUTE, groupActivityByDay, nextActivitySyncAction, readActivityRoute, type ActivityQueryState } from "./model"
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
      <ScrollView contentContainerStyle={{ paddingHorizontal: isPhone ? theme.space[4] : theme.layout.pagePadX, paddingVertical: theme.layout.pagePadY, gap: theme.space[3], width: "100%", maxWidth: isPhone ? undefined : 980, alignSelf: "center" }}>
        <Text accessibilityRole="header" style={{ ...ink, fontSize: theme.typography.section.fontSize + (isPhone ? 4 : 8), fontWeight: "700" }}>Activity</Text>
        <View style={{ flexDirection: isPhone ? "column" : "row", gap: theme.space[3] }}>
          <Stat label="Sessions" value={summary ? String(summary.sessions) : "—"} />
          <Stat label="Cards advanced" value={summary ? String(summary.cardsAdvanced ?? summary.cardsDone) : "—"} />
          <Stat label="Waiting on you" value={summary ? String(summary.waitingOnYou ?? 0) : "—"} onPress={() => router.replace("/needs")} />
          <Stat label="Cost" value={summary ? formatCostUsd(summary.costUsd) : "—"} />
          <Stat label="Problems" value={data.page ? String(data.page.problems) : "—"} />
        </View>
        <View accessibilityLabel="Activity time range" style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
          {ACTIVITY_RANGES.map((range) => (
            <Pressable key={range.id} accessibilityRole="button" accessibilityLabel={range.label} accessibilityState={{ selected: query.range === range.id }} aria-pressed={query.range === range.id} onPress={() => setQuery((prev) => ({ ...prev, range: range.id }))}>
              <Pill tone={query.range === range.id ? "accent" : "neutral"}>{range.label}</Pill>
            </Pressable>
          ))}
        </View>
        <View accessibilityLabel="Filter activity" style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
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
          value={text}
          onChangeText={setText}
          placeholder="Filter by role, card or tag"
          accessibilityLabel="Filter by role, card or tag"
          placeholderTextColor={theme.colors.ink3}
          style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, color: theme.colors.ink, padding: theme.space[2], fontFamily: theme.fonts.sans, backgroundColor: theme.colors.surface1 }}
        />
        {data.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{data.error}</Text> : null}
        {data.loading && !data.rows.length ? <Text style={muted}>Loading…</Text> : null}
        {groups.map((group) => (
          <View key={group.day} style={{ gap: theme.space[2] }}>
            <Text style={{ ...ink, fontWeight: "700" }}>{formatDayHeading(group.day, today)} · {group.items} · {formatCostUsd(group.costUsd)}</Text>
            {group.rows.map((row, index) => {
              const name = row.who?.name || row.actor
              const steps = row.tools?.total ?? row.events ?? 0
              return (
                <Card key={`${row.ts}-${row.card ?? ""}-${index}`} padding="compact">
                  <View style={{ flexDirection: "row", gap: theme.space[2], alignItems: "flex-start" }}>
                    <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: theme.colors.surface2, alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ ...ink, fontWeight: "700" }}>{name.slice(0, 1).toUpperCase()}</Text>
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2], alignItems: "center" }}>
                        <Text style={ink}>{formatActivitySentence(row)}</Text>
                        {row.card ? (
                          <Pressable accessibilityRole="button" accessibilityLabel={row.card} onPress={() => setCardId(row.card)}>
                            <Pill tone="neutral">{row.card}</Pill>
                          </Pressable>
                        ) : null}
                        {row.pill ? <Pill tone={row.problem ? "danger" : "info"}>{row.pill.label}</Pill> : null}
                        <Text style={muted}>{row.clock}</Text>
                      </View>
                      {row.reason ? <Text style={muted}>{row.reason}</Text> : null}
                      {(row.changes ?? []).map((change) => (
                        <Text key={change.field} style={muted}>{change.field} {change.from} → {change.to}</Text>
                      ))}
                      {row.session ? (
                        <Button size="sm" variant="ghost" onPress={() => setSessionId(row.session ?? null)}>{`View log · ${steps} steps`}</Button>
                      ) : null}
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
      <CardDetailSheet cardId={cardId} onClose={() => setCardId(null)} />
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
