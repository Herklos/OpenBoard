import type { ReactNode } from "react"
import { Text, View, type StyleProp, type ViewStyle } from "react-native"
import { useTheme } from "../../theme"
import { pillStyle, type PillTone } from "./styles"

export type PillProps = {
  tone?: PillTone
  testID?: string
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}

export function Pill({ tone = "neutral", testID, style, children }: PillProps) {
  const { theme } = useTheme()
  const look = pillStyle(theme, tone)
  return (
    <View testID={testID} style={[look as ViewStyle, style]}>
      {typeof children === "string" || typeof children === "number" ? (
        <Text style={{ color: String(look.color), fontSize: theme.typography.meta.fontSize, fontWeight: "600" }}>{children}</Text>
      ) : (
        children
      )}
    </View>
  )
}
