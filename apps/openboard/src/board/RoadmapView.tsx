import { Platform, Pressable, ScrollView, Text, View } from "react-native"
import { Card, EmptyState, ErrorState, Pill, SkeletonList } from "../components/ui"
import { domClass } from "../web-attrs"
import { useTheme } from "../theme"
import type { Theme } from "../theme"
import { filterRoadmapRows, roadmapStageCounts } from "./model"
import { useRoadmapData } from "./use-board-data"

const STAGE_COLOR: Record<string, (c: Theme["colors"]) => string> = {
  done: (c) => c.ok,
  running: (c) => c.accent,
  review: (c) => c.info,
  ready: (c) => c.ink2,
  draft: (c) => c.ink3,
  needs_you: (c) => c.warn,
  blocked: (c) => c.warn,
  failed: (c) => c.danger,
}

export function RoadmapView({ release, released, onChange }: {
  release: string
  released: boolean
  onChange: (next: { release: string; released: boolean }) => void
}) {
  const { theme } = useTheme()
  const { data, loading, error, refresh } = useRoadmapData()
  const filtered = filterRoadmapRows(data?.releases ?? [], released, release)
  const ink = { color: theme.colors.ink }
  const rowStyle = { flexDirection: "row", alignItems: "center", gap: theme.space[2] } as const
  const meta = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize }

  return (
    <View {...{ dataSet: { roadmap: "1" } }} style={{ flex: 1, gap: theme.space[3] }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: theme.space[2], alignItems: "center", paddingVertical: 2 }}>
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: released }} aria-checked={released} onPress={() => onChange({ release, released: !released })}>
          <Pill tone={released ? "accent" : "neutral"}>{`Show released (${filtered.releasedCount})`}</Pill>
        </Pressable>
        <View ref={domClass("rm-row")} accessibilityRole="radiogroup" style={Platform.OS !== "web" ? rowStyle : undefined}>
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
      {loading && !data ? <SkeletonList rows={3} /> : null}
      {error ? <ErrorState title="Could not load roadmap" message={error} onRetry={refresh} /> : null}
      {!loading && data && filtered.shown.length === 0 ? (
        <EmptyState
          title="No releases to show"
          body={released ? "There are no releases on this board yet." : "All releases are already shipped, or none have been created yet."}
        />
      ) : null}
      {data ? (
        <ScrollView contentContainerStyle={{ gap: theme.space[3], paddingBottom: theme.space[6] }}>
          {filtered.shown.map((row) => {
            const stages = roadmapStageCounts(row)
            const total = stages.reduce((sum, stage) => sum + stage.count, 0) || 1
            return (
              <Card key={row.id}>
                <View {...{ dataSet: { releaseCard: row.id } }} style={{ gap: theme.space[2] }}>
                  <View ref={domClass("rm-head")} style={Platform.OS !== "web" ? { ...rowStyle, justifyContent: "space-between" } : undefined}>
                    <Text style={{ ...ink, fontSize: theme.typography.card.fontSize, fontWeight: "700", flex: 1 }}>{row.title}</Text>
                    {row.released ? <Pill tone="ok">Released</Pill> : <Pill tone="info">{`${row.toGo} to go`}</Pill>}
                  </View>
                  <View style={{ flexDirection: "row", height: 8, borderRadius: theme.radius.pill, overflow: "hidden", backgroundColor: theme.colors.surface3 }}>
                    {stages.map((stage) => (
                      <View key={stage.stage} style={{ flex: stage.count / total, backgroundColor: (STAGE_COLOR[stage.stage] ?? STAGE_COLOR.draft)!(theme.colors) }} />
                    ))}
                  </View>
                  <View ref={domClass("rm-wrap")} style={Platform.OS !== "web" ? { ...rowStyle, flexWrap: "wrap" } : undefined}>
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
      ) : null}
    </View>
  )
}
