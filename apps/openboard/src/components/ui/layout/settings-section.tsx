import type { ReactNode } from "react"
import { Text, View } from "react-native"
import { useTheme } from "../../../theme"
import { Card } from "../card"
import { textStyle } from "../text-style"

export type SettingsSectionProps = {
  title: string
  description?: string
  children?: ReactNode
}

export function SettingsSection({ title, description, children }: SettingsSectionProps) {
  const { theme } = useTheme()
  return (
    <View style={{ gap: theme.space[2] }}>
      <View style={{ gap: theme.space[1] }}>
        <Text accessibilityRole="header" aria-level={2} style={textStyle(theme, "card", theme.colors.ink, "600")}>{title}</Text>
        {description ? <Text style={textStyle(theme, "row", theme.colors.ink2)}>{description}</Text> : null}
      </View>
      <Card>
        <View style={{ gap: theme.space[3] }}>{children}</View>
      </Card>
    </View>
  )
}
