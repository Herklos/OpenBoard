import type { Theme, TypographyScale } from "../../theme/tokens"

type Weight = "400" | "500" | "600" | "700"

export function textStyle(theme: Theme, step: keyof TypographyScale, color: string, fontWeight: Weight = "400") {
  const { fontSize, lineHeight } = theme.typography[step]
  return { fontFamily: theme.fonts.sans, fontSize, lineHeight, color, fontWeight }
}
