import { useEffect, useState } from "react"
import { Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { useRouteCard } from "../components/use-route-card"
import { Card, EmptyState, ErrorState, Page, SegmentedControl, SkeletonCard } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"
import { formatDuration, normalizeStatsSince, type StatsSince } from "./model"
import { useStatsData } from "./use-product-data"

const WINDOWS = [{ value: "7d" as const, label: "7 days" }, { value: "30d" as const, label: "30 days" }]
const TIME = [["working", "Working"], ["you", "Waiting on you"], ["merge", "Merge"], ["held", "Held"]] as const

export function StatsView() {
  const { theme } = useTheme()
  const router = useRouter()
  const params = useLocalSearchParams<{ since?: string }>()
  const paramSince = normalizeStatsSince(typeof params.since === "string" ? params.since : undefined)
  const [since, setSince] = useState<StatsSince>("7d")
  const { cardId, openCard } = useRouteCard("/stats", since === "7d" ? {} : { since })
  useEffect(() => { setSince(paramSince) }, [paramSince])
  const { status } = useInstances()
  const offline = isOfflineStatus(status)
  const data = useStatsData(since)
  const s = data.summary
  const c = theme.colors, g = theme.space
  const muted = { color: c.ink2, fontSize: theme.typography.meta.fontSize }
  const peak = Math.max(1, s?.dayPeak ?? 1)
  const occMax = Math.max(1, ...(s?.occupancy ?? [0]))
  const models = s?.models ?? []
  const changeSince = (next: StatsSince) => {
    if (since === next) return
    setSince(next)
    router.push({ pathname: "/stats", params: { since: next } })
  }
  const tiles = [
    ["Cards finished", s ? String(s.cardsFinished) : "—", s?.kinds ?? ""],
    ["Cycle time", s?.cycleText ?? "—", ""],
    ["Tokens", s?.tokensText ?? "—", ""],
    ["Spend", s?.spendText ?? "—", ""],
  ] as const

  return (
    <View style={{ flex: 1 }}>
      <Page title="Stats" width="wide" actions={<SegmentedControl accessibilityLabel="Stats range" value={since} onChange={changeSince} options={WINDOWS} />}>
        <View style={{ gap: g[4] }}>
          {!s && data.error ? (
            offline
              ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false }))
              : <ErrorState message={data.error} onRetry={data.refresh} />
          ) : !s && data.loading ? (
            <View style={{ gap: g[3] }}><SkeletonCard lines={2} /><SkeletonCard lines={3} /><SkeletonCard lines={3} /></View>
          ) : (
            <>
              {data.error && !offline ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: g[2] }}>
                {tiles.map(([label, value, note]) => (
                  <View key={label} style={{ flexBasis: "47%", flexGrow: 1, minWidth: 140 }}>
                    <Card padding="compact" style={{ flex: 1 }}>
                      <Text style={muted}>{label}</Text>
                      <Text style={{ color: c.ink, fontSize: 22, fontWeight: "700", marginTop: 2 }}>{value}</Text>
                      {note ? <Text style={muted}>{note}</Text> : null}
                    </Card>
                  </View>
                ))}
              </View>
              <Card>
                <View style={{ gap: g[3] }}>
                  <Text style={{ color: c.ink, fontWeight: "600" }}>Throughput</Text>
                  <Text style={muted}>{`${s?.requeuedText ?? "n/a"} requeued · ${s?.heldText ?? "n/a"} held`}</Text>
                  {(s?.days.length ?? 0) === 0 ? <Text style={muted}>No completed cards in this window.</Text> : (
                    <View accessibilityLabel="Cards per day" style={{ flexDirection: "row", alignItems: "flex-end", gap: g[2], height: 80 }}>
                      {s?.days.map((n, i) => <View key={i} style={{ flex: 1, height: Math.max(6, Math.round((n / peak) * 68)), backgroundColor: n > 0 ? c.accent : c.surface3 }} />)}
                    </View>
                  )}
                </View>
              </Card>
              <Card>
                <View style={{ gap: g[2] }}>
                  <Text style={{ color: c.ink, fontWeight: "600" }}>Time</Text>
                  {TIME.map(([key, label]) => <Text key={key} style={muted}>{`${label} ${s?.noTime ? "n/a" : formatDuration(s?.time[key] ?? 0)}`}</Text>)}
                </View>
              </Card>
              <Card>
                <View style={{ gap: g[2] }}>
                  <Text style={{ color: c.ink, fontWeight: "600" }}>Usage by model</Text>
                  {!models.length ? <Text style={muted}>No model usage recorded.</Text> : models.map((row) => (
                    <Text key={row.name} style={{ color: c.ink }}>{`${row.model} · ${row.provider} · ${row.tokensText} · ${row.costText} · ${row.sharePct}%`}</Text>
                  ))}
                </View>
              </Card>
              <Card>
                <View style={{ gap: g[2] }}>
                  <Text style={{ color: c.ink, fontWeight: "600" }}>{`Occupancy · Max parallel ${s?.maxParallelText ?? "n/a"}`}</Text>
                  {(s?.occupancy.length ?? 0) === 0 ? <Text style={muted}>n/a</Text> : (
                    <View accessibilityLabel="Occupancy" style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, height: 32 }}>
                      {s?.occupancy.map((n, i) => <View key={i} style={{ flex: 1, height: 6 + (n / occMax) * 24, backgroundColor: n > 0 ? c.accent : c.surface3 }} />)}
                    </View>
                  )}
                </View>
              </Card>
            </>
          )}
        </View>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </View>
  )
}
