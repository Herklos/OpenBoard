import type { Theme } from "../../../theme/tokens"
import { textStyle } from "../text-style.ts"

export function inputStyle(theme: Theme, options: { invalid?: boolean; disabled?: boolean; multiline?: boolean; isPhone?: boolean }) {
  const { colors, radius, layout } = theme
  const touch = options.isPhone ? layout.controlHTouch : layout.controlH
  return {
    ...textStyle(theme, "body", options.disabled ? colors.ink3 : colors.ink),
    backgroundColor: colors.surface1,
    borderColor: options.invalid ? colors.danger : colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.control,
    minHeight: options.multiline ? Math.max(touch, 88) : touch,
    paddingHorizontal: 12,
    paddingVertical: options.multiline ? 8 : 0,
    opacity: options.disabled ? 0.6 : undefined,
    textAlignVertical: options.multiline ? ("top" as const) : undefined,
  }
}

export function selectStyle(theme: Theme, options: { invalid?: boolean; disabled?: boolean; isPhone?: boolean }) {
  const { colors, radius, layout } = theme
  return {
    boxSizing: "border-box" as const,
    width: "100%",
    minHeight: options.isPhone ? layout.controlHTouch : layout.controlH,
    padding: "0 12px",
    background: colors.surface1,
    color: options.disabled ? colors.ink3 : colors.ink,
    border: `1px solid ${options.invalid ? colors.danger : colors.borderStrong}`,
    borderRadius: radius.control,
    font: "inherit",
    opacity: options.disabled ? 0.6 : 1,
  }
}

export function segmentedStyle(theme: Theme, options: { invalid?: boolean } = {}) {
  return {
    flexDirection: "row" as const,
    alignSelf: "flex-start" as const,
    flexWrap: "wrap" as const,
    gap: 2,
    padding: 2,
    borderWidth: 1,
    borderColor: options.invalid ? theme.colors.danger : theme.colors.border,
    borderRadius: theme.radius.control + 2,
    backgroundColor: theme.colors.surface2,
  }
}

export function segmentStyle(theme: Theme, options: { selected: boolean; disabled?: boolean; isPhone?: boolean }) {
  const { colors, radius, layout } = theme
  return {
    minHeight: options.isPhone ? layout.controlHTouch - 6 : 28,
    paddingHorizontal: 12,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    borderWidth: 0,
    borderRadius: radius.control,
    backgroundColor: options.selected ? colors.surface1 : "transparent",
    opacity: options.disabled ? 0.5 : undefined,
  }
}

export function switchStyle(theme: Theme, options: { checked: boolean; disabled?: boolean }) {
  const { colors } = theme
  return {
    track: {
      width: 40,
      height: 22,
      borderRadius: 11,
      borderWidth: 1,
      borderColor: options.checked ? colors.accent : colors.borderStrong,
      backgroundColor: options.checked ? colors.accent : colors.surface3,
      justifyContent: "center" as const,
      opacity: options.disabled ? 0.5 : undefined,
    },
    thumb: {
      width: 16,
      height: 16,
      borderRadius: 8,
      marginLeft: options.checked ? 20 : 2,
      backgroundColor: options.checked ? colors.accentInk : colors.ink2,
    },
  }
}
