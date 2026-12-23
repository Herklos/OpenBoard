import { TextInput, type StyleProp, type TextInputProps, type TextStyle } from "react-native"
import { useTheme, useViewport } from "../../../theme"
import { useFieldA11y } from "./field"
import { inputStyle } from "./form-style"

export type InputProps = Omit<TextInputProps, "style" | "editable"> & {
  invalid?: boolean
  disabled?: boolean
  style?: StyleProp<TextStyle>
}

export function Input({ invalid, disabled, multiline, style, ...rest }: InputProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const field = useFieldA11y()
  const look = inputStyle(theme, { invalid: invalid ?? Boolean(field["aria-invalid"]), disabled, multiline, isPhone })
  return (
    <TextInput
      placeholderTextColor={theme.colors.ink3}
      {...field}
      {...rest}
      multiline={multiline}
      editable={!disabled}
      aria-disabled={disabled || undefined}
      style={[look as TextStyle, style]}
    />
  )
}

export function Textarea({ numberOfLines = 4, ...rest }: InputProps) {
  return <Input multiline numberOfLines={numberOfLines} {...rest} />
}
