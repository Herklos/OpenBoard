import { SegmentedControl } from "./segmented-control"
import type { SelectProps } from "./select"

export type { SelectOption, SelectProps } from "./select"

export function Select({ value, options, onChange, invalid, disabled, accessibilityLabel, testID }: SelectProps) {
  return <SegmentedControl value={value} options={options} onChange={onChange} invalid={invalid} disabled={disabled} accessibilityLabel={accessibilityLabel} testID={testID} />
}
