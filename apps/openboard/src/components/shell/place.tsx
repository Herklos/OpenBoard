import { Text, View } from "react-native"
import { Card, Pill } from "../ui"
import { useInstances } from "../../instances/context"
import { statusBadge } from "../../instances/store"
import { useTheme } from "../../theme"

export function Place({ title, copy }: { title: string; copy: string }) {
  const { theme } = useTheme()
  const { active, status } = useInstances()
  const badge = statusBadge(status)
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg, paddingHorizontal: theme.layout.pagePadX, paddingVertical: theme.layout.pagePadY, gap: theme.space[4] }}>
      <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontSize: theme.typography.page.fontSize, lineHeight: theme.typography.page.lineHeight, fontWeight: "700" }}>
        {title}
      </Text>
      <Card>
        <View style={{ gap: theme.space[2] }}>
          <Pill tone={badge.tone}>{`${badge.glyph} ${badge.label}`}</Pill>
          <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontSize: theme.typography.body.fontSize, lineHeight: theme.typography.body.lineHeight }}>{active.name}</Text>
          <Text style={{ color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.body.fontSize, lineHeight: theme.typography.body.lineHeight }}>{copy}</Text>
        </View>
      </Card>
    </View>
  )
}
