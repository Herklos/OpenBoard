import type { Theme } from "../../../theme/tokens"
import { textStyle } from "../text-style.ts"

export const shimmerWeb = {
  animationName: "ob-shimmer",
  animationDuration: "1.4s",
  animationTimingFunction: "ease-in-out",
  animationIterationCount: "infinite",
}

export const textLineWidth = (index: number, lines: number) => (lines > 1 && index === lines - 1 ? "60%" : "100%")

export function feedbackStyles(theme: Theme) {
  const { colors, space } = theme
  return {
    block: { backgroundColor: colors.surface3, borderRadius: theme.radius.chip },
    state: { alignItems: "center" as const, alignSelf: "center" as const, maxWidth: 420, width: "100%", gap: space[2], paddingVertical: space[8], paddingHorizontal: space[6] },
    title: { ...textStyle(theme, "card", colors.ink, "600"), textAlign: "center" as const },
    body: { ...textStyle(theme, "body", colors.ink2), textAlign: "center" as const },
  }
}
