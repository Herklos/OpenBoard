import type { ReactNode } from "react"
import { Platform, Pressable, Text, type StyleProp, type ViewStyle } from "react-native"
import { useTheme, useViewport } from "../../theme"
import { MIN_TOUCH_TARGET, computeHitSlop } from "../../native/touch-target"
import { buttonStyle, type ButtonSize, type ButtonVariant } from "./styles"

export type ButtonProps = {
  variant?: ButtonVariant
  size?: ButtonSize
  iconOnly?: boolean
  disabled?: boolean
  busy?: boolean
  pressed?: boolean
  onPress?: () => void
  accessibilityLabel?: string
  title?: string
  testID?: string
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}

export function Button({
  variant = "accent",
  size = "md",
  iconOnly = false,
  disabled = false,
  busy = false,
  pressed = false,
  onPress,
  accessibilityLabel,
  title,
  testID,
  style,
  children,
}: ButtonProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const isDisabled = disabled || busy
  const isTouch = isPhone || Platform.OS !== "web"
  const baseH = size === "sm" ? 32 : theme.layout.controlH
  const renderedH = isPhone ? Math.max(baseH, theme.layout.controlHTouch) : baseH
  const hitSlop = isTouch && renderedH < MIN_TOUCH_TARGET ? computeHitSlop(renderedH, renderedH) : undefined
  return (
    <Pressable
      hitSlop={hitSlop}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      {...(title ? { title } : {})}
      accessibilityState={{ disabled: isDisabled, busy: !!busy }}
      disabled={isDisabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed: down }) => {
        const look = buttonStyle(theme, { variant, size, iconOnly, isPhone, disabled, busy, pressed: pressed || down })
        return [look as ViewStyle, style]
      }}
    >
      {({ pressed: down }) => {
        const look = buttonStyle(theme, { variant, size, iconOnly, isPhone, disabled, busy, pressed: pressed || down })
        const color = String(look.color)
        return (
          <>
            {busy ? (Platform.OS === "web" ? <span aria-hidden="true" style={{ width: 14, height: 14, borderRadius: 7, border: `2px solid ${color}`, borderTopColor: "transparent", display: "inline-block" }} /> : <Text style={{ color }}>…</Text>) : null}
            {typeof children === "string" || typeof children === "number" ? (
              <Text style={{ color, fontSize: size === "sm" ? 13 : theme.typography.body.fontSize }}>{children}</Text>
            ) : (
              children
            )}
          </>
        )
      }}
    </Pressable>
  )
}
