import { useTheme, useViewport } from "../../../theme"
import { useFieldA11y } from "./field"
import { selectStyle } from "./form-style"

export type SelectOption = { value: string; label: string }

export type SelectProps = {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  invalid?: boolean
  disabled?: boolean
  accessibilityLabel?: string
  testID?: string
}

export function Select({ value, options, onChange, invalid, disabled, accessibilityLabel, testID }: SelectProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const field = useFieldA11y()
  return (
    <select
      data-testid={testID}
      aria-label={accessibilityLabel}
      {...field}
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      style={selectStyle(theme, { invalid: invalid ?? Boolean(field["aria-invalid"]), disabled, isPhone })}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  )
}
