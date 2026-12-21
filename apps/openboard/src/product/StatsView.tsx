import { useEffect, useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { useRouteCard } from "../components/use-route-card"
import { Card, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { formatDuration, normalizeStatsSince, type StatsSince } from "./model"
import { useStatsData } from "./use-product-data"

const WINDOWS: { id: StatsSince; label: string }[] = [{ id: "7d", label: "7 days" }, { id: "30d", label: "30 days" }]
const TIME = [["working", "Working"], ["you", "Waiting on you"], ["merge", "Merge"], ["held", "Held"]] as const

export function StatsView() { const { theme } = useTheme()
  const router = useRouter()
  const params = useLocalSearchParams<{ since?: string }>()
  const paramSince = normalizeStatsSince(typeof params.since === "string" ? params.since : undefined)
  const [since, setSince] = useState<StatsSince>("7d")
  const { cardId, openCard } = useRouteCard("/stats", since === "7d" ? {} : { since })
  useEffect(() => { setSince(paramSince) }, [paramSince])
  const data = useStatsData(since)
  const summary = data.summary
  const ink = { color: theme.colors.ink }
  const muted = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }
  const peak = Math.max(1, summary?.dayPeak ?? 1)
  const occMax = Math.max(1, ...(summary?.occupancy ?? [0]))
  const tiles = [
    ["Cards finished", summary ? String(summary.cardsFinished) : "—", summary?.kinds ?? ""],
    ["Cycle time", summary?.cycleText ?? "—", ""],
    ["Tokens", summary?.tokensText ?? "—", ""],
    ["Spend", summary?.spendText ?? "—", ""],
  ]

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3], maxWidth: 960, width: "100%", alignSelf: "center" }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: theme.space[2] }}>
          <Text accessibilityRole="header" style={{ ...ink, fontSize: 28, fontWeight: "700" }}>Stats</Text>
          <View accessibilityLabel="Stats range" style={{ flexDirection: "row", gap: theme.space[2] }}>
            {WINDOWS.map((row) => (
              <Pressable key={row.id} accessibilityRole="button" accessibilityState={{ selected: since === row.id }} aria-pressed={since === row.id} onPress={() => { if (since === row.id) return; setSince(row.id); router.push({ pathname: "/stats", params: { since: row.id } }) }}>
                <Pill tone={since === row.id ? "accent" : "neutral"}>{row.label}</Pill>
              </Pressable>
            ))}
          </View>
        </View>
        {data.error ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{data.error}</Text> : null}
        {data.loading && !summary ? <Text style={muted}>Loading…</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
          {tiles.map(([label, value, note]) => (
            <Card key={label} padding="compact" style={{ minWidth: 140, flexGrow: 1 }}>
              <Text style={muted}>{label}</Text>
              <Text style={{ ...ink, fontSize: 22, fontWeight: "700" }}>{value}</Text>
              {note ? <Text style={muted}>{note}</Text> : null}
            </Card>
          ))}
        </View>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Throughput</Text>
          {(summary?.days.length ?? 0) === 0 ? <Text style={muted}>n/a</Text> : (
            <View accessibilityLabel="Cards per day" style={{ flexDirection: "row", alignItems: "flex-end", gap: 4, height: 72 }}>
              {summary?.days.map((count, index) => <View key={index} style={{ flex: 1, height: Math.max(4, Math.round(count / peak * 72)), backgroundColor: theme.colors.accent }} />)}
            </View>
          )}
          <Text style={muted}>{`${summary?.requeuedText ?? "n/a"} requeued · ${summary?.heldText ?? "n/a"} held`}</Text>
        </Card>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Time</Text>
          {summary?.noTime ? <Text style={muted}>no time recorded</Text> : null}
          {TIME.map(([key, label]) => <Text key={key} style={muted}>{`${label} ${summary?.noTime ? "n/a" : formatDuration(summary?.time[key] ?? 0)}`}</Text>)}
        </Card>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Usage by model</Text>
          <Text style={muted}>Model · Provider · Tokens · Cost · Share</Text>
          {(summary?.models ?? []).map((row) => (
            <Text key={row.name} style={ink}>{`${row.model} · ${row.provider} · ${row.tokensText} · ${row.costText} · ${row.sharePct}%`}</Text>
          ))}
        </Card>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Occupancy</Text>
          {(summary?.occupancy.length ?? 0) === 0 ? <Text style={muted}>n/a</Text> : (
            <View accessibilityLabel="Occupancy" style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, height: 28 }}>
              {summary?.occupancy.map((count, index) => <View key={index} style={{ flex: 1, height: 6 + (count / occMax) * 22, backgroundColor: theme.colors.accent }} />)}
            </View>
          )}
          <Text style={muted}>{`Max parallel ${summary?.maxParallelText ?? "n/a"}`}</Text>
        </Card>
      </ScrollView>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </View>
  )
}
