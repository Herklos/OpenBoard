import { Pressable, Text, View } from "react-native"
import { useTheme, useViewport } from "../../../theme"
import { textStyle } from "../text-style"
import { segmentStyle, segmentedStyle } from "./form-style"

export type SegmentedOption<T extends string = string> = { value: T; label: string; disabled?: boolean }

export type SegmentedControlProps<T extends string = string> = {
  options: SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  disabled?: boolean
  accessibilityLabel?: string
  testID?: string
}

export function SegmentedControl<T extends string = string>({ options, value, onChange, disabled, accessibilityLabel, testID }: SegmentedControlProps<T>) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel} testID={testID} style={segmentedStyle(theme)}>
      {options.map((option) => {
        const selected = option.value === value
        const off = disabled || option.disabled
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            aria-checked={selected}
            aria-disabled={Boolean(off)}
            disabled={off}
            onPress={() => onChange(option.value)}
            style={segmentStyle(theme, { selected, disabled: off, isPhone })}
          >
            <Text style={textStyle(theme, "row", selected ? theme.colors.ink : theme.colors.ink2, selected ? "600" : "500")}>{option.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}
