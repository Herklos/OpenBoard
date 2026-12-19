import { Text, View } from "react-native"
import { Card, Pill } from "../components/ui"
import { useTheme } from "../theme"

export default function Index() {
  const { theme } = useTheme()
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg, paddingHorizontal: theme.layout.pagePadX, paddingVertical: theme.layout.pagePadY, gap: theme.space[4] }}>
      <Text style={{ color: theme.colors.ink, fontSize: theme.typography.page.fontSize, lineHeight: theme.typography.page.lineHeight }}>OpenBoard</Text>
      <Card>
        <View style={{ gap: theme.space[2] }}>
          <Pill tone="accent">Ready</Pill>
          <Text style={{ color: theme.colors.ink2, fontSize: theme.typography.body.fontSize, lineHeight: theme.typography.body.lineHeight }}>
            Tasks, decisions, and handoffs in one board.
          </Text>
        </View>
      </Card>
    </View>
  )
}
