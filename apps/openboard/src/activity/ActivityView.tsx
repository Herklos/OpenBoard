import { useEffect, useRef, useState } from "react"
import { Pressable } from "react-native"
import { domClass } from "../web-attrs"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { Button, Card, EmptyState, ErrorState, Input, Page, Pill, SegmentedControl, SkeletonList } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { ACTIVITY_FILTERS, ACTIVITY_RANGES, activityHourBars, formatActivitySentence, formatCostUsd, formatDayHeading, DEFAULT_ACTIVITY_ROUTE, groupActivityByDay, nextActivitySyncAction, readActivityRoute, serializeActivityParams, type ActivityQueryState } from "./model"
import { SessionLogSheet } from "./SessionLogSheet"
import { useInstances } from "../instances/context"
import { useActivityData } from "./use-activity-data"
import type { ActivityRow } from "@openboard/api"

const Q_LABEL = "Filter by role, card or tag"

export function ActivityView() {
  const router = useRouter()
  const params = useLocalSearchParams()
  const [query, setQuery] = useState<ActivityQueryState>(DEFAULT_ACTIVITY_ROUTE.query)
  const [text, setText] = useState("")
  const [cardId, setCardId] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const { generation, status: instanceStatus } = useInstances()
  const data = useActivityData(query)
  const offline = isOfflineStatus(instanceStatus)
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

  return (
    <div data-activity="">
      <Page title="Activity" width="wide">
        <div className="act-gap">
          {showStats ? (
            <div className="act-stats">
              <Stat label="Sessions" value={String(summary.sessions)} />
              <Stat label="Cards advanced" value={String(summary.cardsAdvanced ?? summary.cardsDone)} />
              <Stat label="Waiting on you" value={String(summary.waitingOnYou ?? 0)} onPress={() => router.replace("/needs")} />
              <Stat label="Cost" value={formatCostUsd(summary.costUsd)} />
              <Stat label="Problems" value={String(data.page?.problems ?? 0)} />
            </div>
          ) : null}

          <div className="act-toolbar">
            <SegmentedControl
              accessibilityLabel="Activity range"
              value={query.range}
              onChange={(range) => setQuery((prev) => ({ ...prev, range }))}
              options={ACTIVITY_RANGES.map((r) => ({ value: r.id, label: r.label }))}
            />
            <div className="act-search" ref={(node) => domClass("search")((node as unknown as HTMLElement | null)?.querySelector("input"))}>
              <Input
                value={text}
                onChangeText={setText}
                placeholder={Q_LABEL}
                accessibilityLabel={Q_LABEL}
              />
            </div>
          </div>

          <div className="act-fl">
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
          </div>

          {data.error && !data.rows.length ? (
            offline
              ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false }))
              : <ErrorState message={data.error} onRetry={data.refresh} />
          ) : data.loading && !data.rows.length ? (
            <SkeletonList rows={5} />
          ) : (
            <>
              {data.error && !offline ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}
              <div className="act-chart" data-activity-chart="1">
                {activityHourBars(summary).map((bar, hour) => (
                  <span
                    key={hour}
                    data-hour={String(hour)}
                    data-minutes={String(bar.minutes)}
                    data-stub={bar.stub ? "1" : undefined}
                    style={bar.stub ? undefined : { height: Math.max(4, Math.round(bar.height * 0.44)) }}
                  />
                ))}
              </div>
              {groups.map((group) => {
                const heading = `${formatDayHeading(group.day, today)} · ${group.items} · ${formatCostUsd(group.costUsd)}`
                return (
                  <div key={group.day} className="act-group">
                    <div className="act-day">{heading}</div>
                    {group.rows.map((row, index) => (
                      <FeedRow key={`${row.ts}-${row.card ?? ""}-${index}`} row={row} onCard={setCardId} onSession={setSessionId} />
                    ))}
                  </div>
                )
              })}
              {data.cursor ? (
                <div className="act-more">
                  <Button variant="secondary" busy={data.loadingMore} testID="activity-more" onPress={data.loadMore}>Load more</Button>
                </div>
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
        </div>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => setCardId(null)} onOpen={setCardId} />
      <SessionLogSheet sessionId={sessionId} onClose={() => setSessionId(null)} />
    </div>
  )
}

function FeedRow({ row, onCard, onSession }: {
  row: ActivityRow
  onCard: (id: string | null) => void; onSession: (id: string | null) => void
}) {
  const name = row.who?.name || row.actor, sid = row.session ?? null, log = `View log · ${row.tools?.total ?? row.events ?? 0} steps`
  return (
    <Card padding="compact">
      <div className="feed-row">
        <svg aria-hidden="true" width="12" height="12" className="act-dot" />
        <div className="act-av">{name.slice(0, 1).toUpperCase()}</div>
        <div className="act-fm">
          <div className="act-ft">
            <span className="act-ink">{formatActivitySentence(row)}</span>
            {row.card ? <Pressable accessibilityRole="button" accessibilityLabel={row.card} onPress={() => onCard(row.card)}><Pill tone="neutral">{row.card}</Pill></Pressable> : null}
            {row.pill ? <Pill tone={row.problem ? "danger" : "info"}>{row.pill.label}</Pill> : null}
            <span className="act-muted">{row.clock}</span>
          </div>
          {row.reason ? <span className="act-muted">{row.reason}</span> : null}
          {(row.changes ?? []).map((c) => <span key={c.field} className="act-muted">{c.field} {c.from} → {c.to}</span>)}
          {sid ? (
            <div className="act-lw">
              <button type="button" role="button" className="act-log" data-session={sid} onClick={() => onSession(sid)}>{log}</button>
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  )
}

function Stat({ label, value, onPress }: { label: string; value: string; onPress?: () => void }) {
  const body = (
    <Card padding="compact">
      <div className="act-sl">{label}</div>
      <div className="act-sv">{value}</div>
    </Card>
  )
  return (
    <div className="act-stat">
      {onPress ? <Pressable accessibilityRole="button" onPress={onPress}>{body}</Pressable> : body}
    </div>
  )
}
