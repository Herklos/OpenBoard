import type { Theme } from "../../theme/tokens"

export type ButtonVariant = "accent" | "danger" | "secondary" | "ghost"
export type ButtonSize = "md" | "sm"
export type PillTone = "accent" | "ok" | "warn" | "danger" | "info" | "neutral"
export type CardTone = "warn" | "danger"
export type CardPadding = "default" | "compact"

export type ButtonStyleOptions = {
  variant: ButtonVariant
  size: ButtonSize
  iconOnly: boolean
  isPhone: boolean
  disabled: boolean
  busy: boolean
  pressed: boolean
}

type Style = Record<string, string | number | undefined>

const fills = (colors: Theme["colors"], variant: ButtonVariant) => {
  if (variant === "accent") return { backgroundColor: colors.accent, color: colors.accentInk, borderColor: "transparent" }
  if (variant === "danger") return { backgroundColor: colors.danger, color: colors.accentInk, borderColor: "transparent" }
  if (variant === "secondary") return { backgroundColor: colors.surface2, color: colors.ink, borderColor: colors.border }
  return { backgroundColor: "transparent", color: colors.ink, borderColor: "transparent" }
}

export function buttonStyle(theme: Theme, options: ButtonStyleOptions): Style {
  const { colors, radius, layout } = theme
  const baseHeight = options.size === "sm" ? 32 : layout.controlH
  const height = options.isPhone ? Math.max(baseHeight, layout.controlHTouch) : baseHeight
  const fill = fills(colors, options.variant)
  const soft = options.variant === "secondary" || options.variant === "ghost"
  const blocked = options.disabled || options.busy
  return {
    height,
    width: options.iconOnly ? height : undefined,
    borderRadius: radius.control,
    paddingHorizontal: options.iconOnly ? 0 : options.size === "sm" ? 10 : 12,
    backgroundColor: options.pressed && soft ? colors.surface3 : fill.backgroundColor,
    color: options.disabled && soft ? colors.ink3 : fill.color,
    borderColor: fill.borderColor,
    borderWidth: options.variant === "secondary" ? 1 : 0,
    opacity: options.pressed && !soft ? 0.92 : undefined,
    pointerEvents: blocked ? "none" : "auto",
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
  }
}

export function pillStyle(theme: Theme, tone: PillTone): Style {
  const { colors, radius } = theme
  const map = {
    accent: [colors.accentSoft, colors.accent],
    ok: [colors.okSoft, colors.ok],
    warn: [colors.warnSoft, colors.warn],
    danger: [colors.dangerSoft, colors.danger],
    info: [colors.infoSoft, colors.info],
    neutral: [colors.surface2, colors.ink2],
  } as const
  const [backgroundColor, color] = map[tone]
  return {
    backgroundColor,
    color,
    height: 22,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "flex-start",
    flexDirection: "row",
  }
}

export function cardStyle(theme: Theme, options: { tone?: CardTone; padding?: CardPadding } = {}): Style {
  const { colors, radius } = theme
  const compact = options.padding === "compact"
  const tone = options.tone
  return {
    backgroundColor: tone === "warn" ? colors.warnSoft : tone === "danger" ? colors.dangerSoft : colors.surface1,
    borderColor: tone === "warn" ? colors.warn : tone === "danger" ? colors.danger : colors.border,
    borderWidth: 1,
    borderRadius: radius.card,
    paddingVertical: compact ? 12 : 16,
    paddingHorizontal: compact ? 12 : 18,
  }
}

export function dialogStyle(theme: Theme, options: { isPhone: boolean }): Style {
  const { colors, radius } = theme
  if (options.isPhone) {
    return {
      alignSelf: "stretch",
      bottom: 0,
      backgroundColor: colors.surface1,
      color: colors.ink,
      borderTopLeftRadius: radius.dialog,
      borderTopRightRadius: radius.dialog,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      paddingVertical: 16,
      paddingHorizontal: 18,
    }
  }
  return {
    alignSelf: "center",
    maxWidth: 600,
    width: "100%",
    backgroundColor: colors.surface1,
    color: colors.ink,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.dialog,
    paddingVertical: 16,
    paddingHorizontal: 18,
  }
}
