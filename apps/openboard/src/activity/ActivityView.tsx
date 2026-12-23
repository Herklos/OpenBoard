import { useEffect, useRef, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { domClass } from "../web-attrs"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { Button, Card, EmptyState, ErrorState, Input, Page, Pill, SegmentedControl, SkeletonList } from "../components/ui"
import { useTheme, useViewport } from "../theme"
import { ACTIVITY_FILTERS, ACTIVITY_RANGES, activityHourBars, formatActivitySentence, formatCostUsd, formatDayHeading, DEFAULT_ACTIVITY_ROUTE, groupActivityByDay, nextActivitySyncAction, readActivityRoute, serializeActivityParams, type ActivityQueryState } from "./model"
import { SessionLogSheet } from "./SessionLogSheet"
import { useInstances } from "../instances/context"
import { useActivityData } from "./use-activity-data"
import type { ActivityRow } from "@openboard/api"

const WEB = Platform.OS === "web"
const Q_LABEL = "Filter by role, card or tag"

export function ActivityView() {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const router = useRouter()
  const params = useLocalSearchParams()
  const [query, setQuery] = useState<ActivityQueryState>(DEFAULT_ACTIVITY_ROUTE.query)
  const [text, setText] = useState("")
  const [cardId, setCardId] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const { generation } = useInstances()
  const data = useActivityData(query)
  const c = theme.colors, g2 = theme.space[2], g3 = theme.space[3]
  const ink = { color: c.ink }
  const muted = { color: c.ink2, fontSize: theme.typography.meta.fontSize }
  const summary = data.page?.summary
  const groups = groupActivityByDay(data.rows, data.page?.days ?? [])
  const tokens = query.q.split(/\s+/).filter(Boolean)
  const today = new Date().toISOString().slice(0, 10)
  const incomingRoute = readActivityRoute(params)
  const incomingKey = JSON.stringify(incomingRoute)
  const prevIncomingRef = useRef(DEFAULT_ACTIVITY_ROUTE)
  const pendingWriteRef = useRef<ReturnType<typeof readActivityRoute> | null>(null)
  const draftRef = useRef(text)
  draftRef.current = text
  const prevGenRef = useRef(generation)

  useEffect(() => {
    if (prevGenRef.current === generation) return
    prevGenRef.current = generation
    pendingWriteRef.current = null
    setCardId(null)
    setSessionId(null)
    if (incomingRoute.card || incomingRoute.session) {
      router.setParams({ card: undefined, session: undefined })
    }
  }, [generation, incomingRoute.card, incomingRoute.session, router])

  const wrap = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: g2 }

  useEffect(() => {
    const prev = prevIncomingRef.current
    const local = { query, session: sessionId, card: cardId }
    const step = nextActivitySyncAction(prev, incomingRoute, local, draftRef.current, pendingWriteRef.current)
    if (step.action === "ack-local") {
      prevIncomingRef.current = incomingRoute
      pendingWriteRef.current = null
      const follow = nextActivitySyncAction(incomingRoute, incomingRoute, local, draftRef.current, null)
      if (follow.action === "set-params" || follow.action === "push-params") {
        pendingWriteRef.current = local
        if (follow.action === "push-params") router.push({ pathname: "/activity", params: serializeActivityParams(local.query, local.session, local.card) })
        else router.setParams(follow.params)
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
    if (step.action === "push-params") {
      pendingWriteRef.current = local
      router.push({ pathname: "/activity", params: step.params })
      return
    }
    if (step.action === "set-params") {
      pendingWriteRef.current = local
      router.setParams(step.params)
    }
  }, [cardId, incomingKey, query, router, sessionId])

  useEffect(() => {
    if (!WEB) return
    const bind = () => {
      const input = document.querySelector(`input[aria-label="${Q_LABEL}"]`) as HTMLInputElement | null
      if (!input || input.dataset.qbound) return
      input.dataset.qbound = "1"
      input.addEventListener("input", () => setText(input.value))
    }
    bind()
    const timer = window.setInterval(bind, 50)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!WEB) return
    const openLog = (event: Event) => {
      const session = (event.target instanceof Element ? event.target : null)?.closest("button[data-session]")?.getAttribute("data-session") || ""
      if (session) setSessionId(session)
    }
    for (const t of ["click", "pointerdown"] as const) document.addEventListener(t, openLog, true)
    return () => { for (const t of ["click", "pointerdown"] as const) document.removeEventListener(t, openLog, true) }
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

  const showStats = summary && query.range === incomingRoute.query.range && query.filter === incomingRoute.query.filter
  const pill = (on: boolean) => on ? "accent" as const : "neutral" as const

  return (
    <View style={{ flex: 1 }}>
      <Page title="Activity" width="wide">
        <View style={{ gap: g3 }}>
          {showStats ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: g2 }}>
              <Stat label="Sessions" value={String(summary.sessions)} isPhone={isPhone} />
              <Stat label="Cards advanced" value={String(summary.cardsAdvanced ?? summary.cardsDone)} isPhone={isPhone} />
              <Stat label="Waiting on you" value={String(summary.waitingOnYou ?? 0)} isPhone={isPhone} onPress={() => router.replace("/needs")} />
              <Stat label="Cost" value={formatCostUsd(summary.costUsd)} isPhone={isPhone} />
              <Stat label="Problems" value={String(data.page?.problems ?? 0)} isPhone={isPhone} />
            </View>
          ) : null}

          <View style={{ flexDirection: isPhone ? "column" : "row", alignItems: isPhone ? "stretch" : "center", justifyContent: "space-between", gap: g2 }}>
            <SegmentedControl
              accessibilityLabel="Activity range"
              value={query.range}
              onChange={(range) => setQuery((prev) => ({ ...prev, range }))}
              options={ACTIVITY_RANGES.map((r) => ({ value: r.id, label: r.label }))}
            />
            <View ref={(node) => domClass("search")((node as unknown as HTMLElement | null)?.querySelector("input"))}
              style={{ flex: 1, minWidth: 0, maxWidth: isPhone ? undefined : 340 }}>
              <Input
                value={text}
                onChangeText={setText}
                placeholder={Q_LABEL}
                accessibilityLabel={Q_LABEL}
              />
            </View>
          </View>

          <View style={{ ...wrap, alignItems: "center" }}>
            {ACTIVITY_FILTERS.map((filter) => {
              const label = filter.id === "problems" && data.page?.problems ? `${filter.label} ${data.page.problems}` : filter.label
              return (
                <Pressable key={filter.id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: query.filter === filter.id }} onPress={() => setQuery((prev) => ({ ...prev, filter: filter.id }))}>
                  <Pill tone={pill(query.filter === filter.id)}>{label}</Pill>
                </Pressable>
              )
            })}
            {tokens.map((token) => (
              <Pressable key={token} accessibilityRole="button" accessibilityLabel={`Remove ${token}`} onPress={() => dropToken(token)}>
                <Pill tone="neutral">{`${token} ×`}</Pill>
              </Pressable>
            ))}
          </View>

          {data.error && !data.rows.length ? (
            <ErrorState message={data.error} onRetry={data.refresh} />
          ) : data.loading && !data.rows.length ? (
            <SkeletonList rows={5} />
          ) : (
            <>
              {data.error ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}
              <View {...{ dataSet: { activityChart: "1" } }} style={{ flexDirection: "row", height: 48, alignItems: "flex-end", gap: 2 }}>
                {activityHourBars(summary).map((bar, hour) => (
                  <View key={hour} {...{ dataSet: { hour: String(hour), stub: bar.stub ? "1" : undefined, minutes: String(bar.minutes) } }} style={{ flex: 1, height: bar.stub ? 2 : Math.max(4, Math.round(bar.height * 0.44)), borderRadius: 2, backgroundColor: bar.stub ? c.surface3 : c.accent }} />
                ))}
              </View>
              {groups.map((group) => {
                const heading = `${formatDayHeading(group.day, today)} · ${group.items} · ${formatCostUsd(group.costUsd)}`
                const bold = { ...ink, fontWeight: "700" as const }
                return (
                  <View key={group.day} style={{ gap: g2 }}>
                    {WEB ? <div style={{ position: "sticky", top: 0, background: c.bg, color: c.ink, fontWeight: 600, fontSize: theme.typography.meta.fontSize, padding: "4px 0" }}>{heading}</div> : <Text style={bold}>{heading}</Text>}
                    {group.rows.map((row, index) => (
                      <FeedRow key={`${row.ts}-${row.card ?? ""}-${index}`} row={row} ink={ink} muted={muted} gap={g2} avatar={c.surface2} onCard={setCardId} onSession={setSessionId} />
                    ))}
                  </View>
                )
              })}
              {data.cursor ? (
                <View style={{ alignItems: "flex-start" }}>
                  <Button variant="secondary" busy={data.loadingMore} testID="activity-more" onPress={data.loadMore}>Load more</Button>
                </View>
              ) : null}
              {!data.loading && groups.length === 0 ? (
                <EmptyState
                  title="Nothing in this range"
                  body="Sessions and card changes show up here."
                  action={query.range === "24h" ? <Button variant="secondary" size="sm" onPress={() => setQuery((prev) => ({ ...prev, range: "7d" }))}>Show 7 days</Button> : undefined}
                />
              ) : null}
            </>
          )}
        </View>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => setCardId(null)} onOpen={setCardId} />
      <SessionLogSheet sessionId={sessionId} onClose={() => setSessionId(null)} />
    </View>
  )
}

function FeedRow({ row, ink, muted, gap, avatar, onCard, onSession }: {
  row: ActivityRow; ink: { color: string }; muted: object; gap: number; avatar: string
  onCard: (id: string | null) => void; onSession: (id: string | null) => void
}) {
  const { theme } = useTheme()
  const name = row.who?.name || row.actor, sid = row.session ?? null, log = `View log · ${row.tools?.total ?? row.events ?? 0} steps`
  const rowStyle = { flexDirection: "row" as const, gap, alignItems: "center" as const }
  return (
    <Card padding="compact">
      <View ref={domClass("feed-row")} style={{ ...rowStyle, alignItems: "flex-start" }}>
        {WEB ? <svg aria-hidden="true" width="12" height="12" style={{ flexShrink: 0, marginTop: 8 }} /> : null}
        <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: avatar, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Text style={{ ...ink, fontWeight: "700", fontSize: theme.typography.meta.fontSize }}>{name.slice(0, 1).toUpperCase()}</Text>
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View style={{ ...rowStyle, flexWrap: "wrap" }}>
            <Text style={ink}>{formatActivitySentence(row)}</Text>
            {row.card ? <Pressable accessibilityRole="button" accessibilityLabel={row.card} onPress={() => onCard(row.card)}><Pill tone="neutral">{row.card}</Pill></Pressable> : null}
            {row.pill ? <Pill tone={row.problem ? "danger" : "info"}>{row.pill.label}</Pill> : null}
            <Text style={muted}>{row.clock}</Text>
          </View>
          {row.reason ? <Text style={muted}>{row.reason}</Text> : null}
          {(row.changes ?? []).map((c) => <Text key={c.field} style={muted}>{c.field} {c.from} → {c.to}</Text>)}
          {sid ? (
            WEB ? (
              <div style={{ display: "flex", paddingTop: 2 }}>
                <button
                  type="button"
                  role="button"
                  data-session={sid}
                  onClick={() => onSession(sid)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    height: 30,
                    padding: "0 10px",
                    borderRadius: theme.radius.control,
                    border: `1px solid ${theme.colors.borderStrong}`,
                    background: theme.colors.surface2,
                    color: theme.colors.ink,
                    fontSize: theme.typography.meta.fontSize,
                    fontWeight: 500,
                    cursor: "pointer",
                  }}
                >
                  {log}
                </button>
              </div>
            ) : (
              <View style={{ alignSelf: "flex-start" }}>
                <Button size="sm" variant="secondary" onPress={() => onSession(sid)}>{log}</Button>
              </View>
            )
          ) : null}
        </View>
      </View>
    </Card>
  )
}

function Stat({ label, value, isPhone, onPress }: { label: string; value: string; isPhone: boolean; onPress?: () => void }) {
  const { theme: t } = useTheme()
  const boxStyle = isPhone
    ? { flexBasis: "47%" as const, flexGrow: 1, minWidth: 140 }
    : { flex: 1, minWidth: 0 }
  const body = (
    <Card padding="compact" style={{ flex: 1 }}>
      <Text numberOfLines={1} style={{ color: t.colors.ink2, fontSize: t.typography.meta.fontSize }}>{label}</Text>
      <Text numberOfLines={1} style={{ color: t.colors.ink, fontWeight: "700", fontSize: 18, marginTop: 2 }}>{value}</Text>
    </Card>
  )
  return (
    <View style={boxStyle}>
      {onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={{ flex: 1 }}>{body}</Pressable> : body}
    </View>
  )
}
