import type { ReactNode } from "react"
import { Pressable, View, type StyleProp, type ViewStyle } from "react-native"
import { useTheme } from "../../theme"
import { cardStyle, type CardPadding, type CardTone } from "./styles"

export type CardProps = {
  tone?: CardTone
  padding?: CardPadding
  onPress?: () => void
  accessibilityLabel?: string
  testID?: string
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}

export function Card({ tone, padding = "default", onPress, accessibilityLabel, testID, style, children }: CardProps) {
  const { theme } = useTheme()
  const look = [cardStyle(theme, { tone, padding }) as ViewStyle, style]
  if (onPress) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} testID={testID} style={look}>
        {children}
      </Pressable>
    )
  }
  return (
    <View accessibilityLabel={accessibilityLabel} testID={testID} style={look}>
      {children}
    </View>
  )
}
