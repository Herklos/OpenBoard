import { Pressable, ScrollView, Text, View } from "react-native"
import type { Theme } from "../theme"
import { Button, Card, Pill } from "../components/ui"
import { useTheme } from "../theme"
import { filterRoadmapRows, roadmapStageCounts } from "./model"
import { useRoadmapData } from "./use-board-data"

const STAGE_COLOR: Record<string, (colors: Theme["colors"]) => string> = {
  done: (colors) => colors.ok,
  review: (colors) => colors.info,
  running: (colors) => colors.accent,
  ready: (colors) => colors.info,
  needs_you: (colors) => colors.warn,
  draft: (colors) => colors.ink3,
}

export function RoadmapView({ release, released, onChange }: { release: string; released: boolean; onChange: (next: { release: string; released: boolean }) => void }) {
  const { theme } = useTheme()
  const { data, loading, error, refresh } = useRoadmapData()
  const rows = data?.releases ?? []
  const filtered = filterRoadmapRows(rows, released, release)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const meta = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }

  return (
    <View style={{ flex: 1, gap: theme.space[3] }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space[2], alignItems: "center" }}>
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: released }} aria-checked={released} onPress={() => onChange({ release, released: !released })}>
          <Pill tone={released ? "accent" : "neutral"}>{`Show released (${filtered.releasedCount})`}</Pill>
        </Pressable>
        <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: theme.space[2], alignItems: "center" }}>
          <Pressable accessibilityRole="radio" accessibilityState={{ checked: filtered.picked === "" }} aria-checked={filtered.picked === ""} onPress={() => onChange({ release: "", released })}>
            <Pill tone={filtered.picked === "" ? "accent" : "neutral"}>All</Pill>
          </Pressable>
          {filtered.visible.map((row) => (
            <Pressable key={row.id} accessibilityRole="radio" accessibilityState={{ checked: filtered.picked === row.id }} aria-checked={filtered.picked === row.id} onPress={() => onChange({ release: row.id, released })}>
              <Pill tone={filtered.picked === row.id ? "accent" : "neutral"}>{`${row.title} · ${row.toGo} to go`}</Pill>
            </Pressable>
          ))}
        </View>
      </ScrollView>
      {loading && !data ? <Text style={ink}>Loading roadmap…</Text> : null}
      {error ? (
        <Card tone="danger" padding="compact">
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{error}</Text>
            <Button variant="secondary" onPress={refresh}>Retry</Button>
          </View>
        </Card>
      ) : null}
      {!loading && data && filtered.shown.length === 0 ? <Text style={meta}>No releases to show.</Text> : null}
      <ScrollView contentContainerStyle={{ gap: theme.space[3], paddingBottom: theme.space[6] }}>
        {filtered.shown.map((row) => {
          const stages = roadmapStageCounts(row)
          const total = stages.reduce((sum, stage) => sum + stage.count, 0) || 1
          return (
            <Card key={row.id}>
              <View {...{ dataSet: { releaseCard: row.id } }} style={{ gap: theme.space[2] }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: theme.space[2], alignItems: "center" }}>
                  <Text style={{ ...ink, fontSize: theme.typography.card.fontSize, fontWeight: "700", flex: 1 }}>{row.title}</Text>
                  {row.released ? <Pill tone="ok">Released</Pill> : <Pill tone="info">{`${row.toGo} to go`}</Pill>}
                </View>
                <View style={{ flexDirection: "row", height: 8, borderRadius: theme.radius.pill, overflow: "hidden", backgroundColor: theme.colors.surface3 }}>
                  {stages.map((stage) => (
                    <View key={stage.stage} style={{ flex: stage.count / total, backgroundColor: (STAGE_COLOR[stage.stage] ?? STAGE_COLOR.draft)!(theme.colors) }} />
                  ))}
                </View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
                  {stages.map((stage) => (
                    <Pill key={stage.stage}>{`${stage.label} ${stage.count}`}</Pill>
                  ))}
                  {stages.length === 0 ? <Text style={meta}>No stage counts</Text> : null}
                </View>
              </View>
            </Card>
          )
        })}
      </ScrollView>
    </View>
  )
}
