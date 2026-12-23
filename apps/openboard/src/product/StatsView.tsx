import { useEffect, useState } from "react"
import { Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { useRouteCard } from "../components/use-route-card"
import { Card, ErrorState, Page, SegmentedControl, SkeletonCard } from "../components/ui"
import { useTheme, useViewport } from "../theme"
import { formatDuration, normalizeStatsSince, type StatsSince } from "./model"
import { useStatsData } from "./use-product-data"

const WINDOWS: { value: StatsSince; label: string }[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
]
const TIME = [["working", "Working"], ["you", "Waiting on you"], ["merge", "Merge"], ["held", "Held"]] as const

export function StatsView() {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const router = useRouter()
  const params = useLocalSearchParams<{ since?: string }>()
  const paramSince = normalizeStatsSince(typeof params.since === "string" ? params.since : undefined)
  const [since, setSince] = useState<StatsSince>("7d")
  const { cardId, openCard } = useRouteCard("/stats", since === "7d" ? {} : { since })
  useEffect(() => { setSince(paramSince) }, [paramSince])
  const data = useStatsData(since)
  const summary = data.summary
  const c = theme.colors, g = theme.space
  const ink = { color: c.ink, fontSize: theme.typography.row.fontSize }
  const muted = { color: c.ink2, fontSize: theme.typography.meta.fontSize }
  const heading = { color: c.ink, fontSize: theme.typography.card.fontSize, fontWeight: "600" as const }
  const peak = Math.max(1, summary?.dayPeak ?? 1)
  const occMax = Math.max(1, ...(summary?.occupancy ?? [0]))
  const tiles = [
    ["Cards finished", summary ? String(summary.cardsFinished) : "—", summary?.kinds ?? ""],
    ["Cycle time", summary?.cycleText ?? "—", ""],
    ["Tokens", summary?.tokensText ?? "—", ""],
    ["Spend", summary?.spendText ?? "—", ""],
  ]

  const changeSince = (next: StatsSince) => {
    if (since === next) return
    setSince(next)
    router.push({ pathname: "/stats", params: { since: next } })
  }

  return (
    <View style={{ flex: 1 }}>
      <Page
        title="Stats"
        width="wide"
        actions={
          <SegmentedControl
            accessibilityLabel="Stats range"
            value={since}
            onChange={changeSince}
            options={WINDOWS}
          />
        }
      >
        <View style={{ gap: g[4] }}>
          {data.error && !summary ? (
            <ErrorState message={data.error} onRetry={data.refresh} />
          ) : data.loading && !summary ? (
            <View style={{ gap: g[3] }}>
              <SkeletonCard lines={2} />
              <SkeletonCard lines={3} />
              <SkeletonCard lines={3} />
            </View>
          ) : (
            <>
              {data.error ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: g[2] }}>
                {tiles.map(([label, value, note]) => (
                  <View key={label} style={isPhone ? { flexBasis: "47%", flexGrow: 1, minWidth: 140 } : { flex: 1, minWidth: 150 }}>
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
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: g[2] }}>
                    <Text style={heading}>Throughput</Text>
                    <Text style={muted}>{`${summary?.requeuedText ?? "n/a"} requeued · ${summary?.heldText ?? "n/a"} held`}</Text>
                  </View>
                  {(summary?.days.length ?? 0) === 0 ? (
                    <Text style={muted}>No completed cards in this window.</Text>
                  ) : (
                    <View
                      accessibilityLabel="Cards per day"
                      style={{
                        flexDirection: "row",
                        alignItems: "flex-end",
                        gap: g[2],
                        height: 80,
                        paddingTop: g[2],
                        borderBottomWidth: 1,
                        borderBottomColor: c.border,
                      }}
                    >
                      {summary?.days.map((count, index) => (
                        <View
                          key={index}
                          style={{
                            flex: 1,
                            maxWidth: 36,
                            height: Math.max(6, Math.round((count / peak) * 68)),
                            borderTopLeftRadius: 4,
                            borderTopRightRadius: 4,
                            backgroundColor: count > 0 ? c.accent : c.surface3,
                          }}
                        />
                      ))}
                    </View>
                  )}
                </View>
              </Card>

              <Card>
                <View style={{ gap: g[2] }}>
                  <Text style={heading}>Time</Text>
                  {summary?.noTime ? <Text style={muted}>No time recorded in this window.</Text> : null}
                  {TIME.map(([key, label], index) => (
                    <View
                      key={key}
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        paddingTop: index === 0 ? g[1] : g[2],
                        borderTopWidth: index === 0 ? 0 : 1,
                        borderTopColor: c.border,
                      }}
                    >
                      <Text style={muted}>{label}</Text>
                      <Text style={{ ...ink, fontFamily: theme.fonts.mono, fontWeight: "600" }}>
                        {summary?.noTime ? "n/a" : formatDuration(summary?.time[key] ?? 0)}
                      </Text>
                    </View>
                  ))}
                </View>
              </Card>

              <Card>
                <View style={{ gap: g[2] }}>
                  <Text style={heading}>Usage by model</Text>
                  {(summary?.models ?? []).length === 0 ? (
                    <Text style={muted}>No model usage recorded.</Text>
                  ) : isPhone ? (
                    <View style={{ gap: g[2] }}>
                      {(summary?.models ?? []).map((row, index) => (
                        <View
                          key={row.name}
                          style={{
                            gap: 4,
                            paddingTop: index === 0 ? g[1] : g[2],
                            borderTopWidth: index === 0 ? 0 : 1,
                            borderTopColor: c.border,
                          }}
                        >
                          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: g[2] }}>
                            <Text numberOfLines={1} style={{ ...ink, fontWeight: "600", flex: 1, minWidth: 0 }}>{row.model}</Text>
                            <Text style={{ ...ink, fontFamily: theme.fonts.mono, fontWeight: "600" }}>{row.costText}</Text>
                          </View>
                          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: g[2] }}>
                            <Text style={muted}>{row.provider}</Text>
                            <Text style={{ ...muted, fontFamily: theme.fonts.mono }}>{`${row.tokensText} · ${row.sharePct}%`}</Text>
                          </View>
                        </View>
                      ))}
                    </View>
                  ) : (
                    <View style={{ gap: g[1] }}>
                      <View style={{ flexDirection: "row", gap: g[3], paddingBottom: g[1], borderBottomWidth: 1, borderBottomColor: c.border }}>
                        <Text style={{ ...muted, flex: 2, fontWeight: "600" }}>Model</Text>
                        <Text style={{ ...muted, flex: 1, fontWeight: "600" }}>Provider</Text>
                        <Text style={{ ...muted, width: 96, textAlign: "right", fontWeight: "600" }}>Tokens</Text>
                        <Text style={{ ...muted, width: 80, textAlign: "right", fontWeight: "600" }}>Cost</Text>
                        <Text style={{ ...muted, width: 64, textAlign: "right", fontWeight: "600" }}>Share</Text>
                      </View>
                      {(summary?.models ?? []).map((row, index) => (
                        <View
                          key={row.name}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: g[3],
                            paddingTop: g[2],
                            borderTopWidth: index === 0 ? 0 : 1,
                            borderTopColor: c.border,
                          }}
                        >
                          <Text numberOfLines={1} style={{ ...ink, flex: 2, minWidth: 0, fontWeight: "500" }}>{row.model}</Text>
                          <Text numberOfLines={1} style={{ ...muted, flex: 1, minWidth: 0 }}>{row.provider}</Text>
                          <Text style={{ ...ink, width: 96, textAlign: "right", fontFamily: theme.fonts.mono }}>{row.tokensText}</Text>
                          <Text style={{ ...ink, width: 80, textAlign: "right", fontFamily: theme.fonts.mono }}>{row.costText}</Text>
                          <Text style={{ ...muted, width: 64, textAlign: "right", fontFamily: theme.fonts.mono }}>{`${row.sharePct}%`}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              </Card>

              <Card>
                <View style={{ gap: g[3] }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: g[2] }}>
                    <Text style={heading}>Occupancy</Text>
                    <Text style={muted}>{`Max parallel ${summary?.maxParallelText ?? "n/a"}`}</Text>
                  </View>
                  {(summary?.occupancy.length ?? 0) === 0 ? (
                    <Text style={muted}>n/a</Text>
                  ) : (
                    <View accessibilityLabel="Occupancy" style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, height: 32 }}>
                      {summary?.occupancy.map((count, index) => (
                        <View
                          key={index}
                          style={{
                            flex: 1,
                            maxWidth: 24,
                            height: 6 + (count / occMax) * 24,
                            borderRadius: 3,
                            backgroundColor: count > 0 ? c.accent : c.surface3,
                          }}
                        />
                      ))}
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
