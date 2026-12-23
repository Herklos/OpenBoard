import { Pressable, Text, View } from "react-native"
import { useTheme } from "../../../theme"
import { textStyle } from "../text-style"
import { switchStyle } from "./form-style"

export type SwitchProps = {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: string
  disabled?: boolean
  accessibilityLabel?: string
  testID?: string
}

export function Switch({ checked, onChange, label, disabled, accessibilityLabel, testID }: SwitchProps) {
  const { theme } = useTheme()
  const look = switchStyle(theme, { checked, disabled })
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel ?? label}
      aria-checked={checked}
      aria-disabled={Boolean(disabled)}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      testID={testID}
      style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2] }}
    >
      <View style={look.track}>
        <View style={look.thumb} />
      </View>
      {label ? <Text style={textStyle(theme, "body", disabled ? theme.colors.ink3 : theme.colors.ink)}>{label}</Text> : null}
    </Pressable>
  )
}
