import { useState } from "react"
import { Pressable, Text, View } from "react-native"
import { useTheme } from "../../theme"
import { clockTime, eventLabel, type CardTimelineGroup } from "./timeline"

export function TimelineList({ groups }: { groups: CardTimelineGroup[] }) {
  const { theme } = useTheme()
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const c = theme.colors, ty = theme.typography
  const time = { color: c.ink2, fontSize: 12, lineHeight: 18, fontFamily: theme.fonts.mono, width: 64 }
  const event = { color: c.ink, fontSize: 13, lineHeight: 18, flex: 1, minWidth: 0 }
  const actor = { color: c.ink2, fontSize: 12, lineHeight: 18 }
  const row = { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 10, paddingVertical: 6, borderTopWidth: 1, borderTopColor: c.border }
  if (!groups.length) return <Text style={{ color: c.ink2, fontSize: ty.meta.fontSize }}>No events yet.</Text>
  return (
    <View accessibilityLabel="Timeline">
      {groups.map((group, index) => {
        const expanded = opened[group.key] ?? group.open
        const top = index === 0 ? { ...row, borderTopWidth: 0 } : row
        if (group.single || !group.events.length) {
          return (
            <View key={group.key} style={top}>
              <Text style={time}>{group.time}</Text>
              <Text style={event}>{group.event}</Text>
              <Text style={actor}>{group.actor}</Text>
            </View>
          )
        }
        return (
          <View key={group.key}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setOpened((cur) => ({ ...cur, [group.key]: !expanded }))}
              style={top}
            >
              <Text style={time}>{group.time}</Text>
              <Text style={event}>{group.event}</Text>
              <Text style={actor}>{group.actor}</Text>
            </Pressable>
            {expanded ? group.events.map((item) => (
              <View key={`${item.seq}-${item.target ?? ""}`} style={{ ...row, paddingLeft: 8 }}>
                <Text style={time}>{clockTime(item.t, true)}</Text>
                <Text style={event}>{eventLabel(item)}</Text>
                <Text style={actor}>{item.role || group.actor.split(" · ")[0] || ""}</Text>
              </View>
            )) : null}
          </View>
        )
      })}
    </View>
  )
}
