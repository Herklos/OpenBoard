import type { Theme } from "../../../theme/tokens"
import { textStyle } from "../text-style.ts"

export type PageWidth = "narrow" | "wide" | "full"

export const PAGE_WIDTHS: Record<PageWidth, number | undefined> = { narrow: 760, wide: 1120, full: undefined }

export function pageMetrics(theme: Theme, options: { width: PageWidth; isPhone: boolean }) {
  const padX = options.isPhone ? theme.space[4] : theme.layout.pagePadX
  return {
    maxWidth: PAGE_WIDTHS[options.width],
    padX,
    bodyPadX: options.width === "full" ? 0 : padX,
    padTop: theme.layout.pagePadY,
    padBottom: theme.layout.pagePadY,
  }
}

export function pageTitleStyle(theme: Theme) {
  const { fontSize, lineHeight, fontWeight } = theme.pageTitle
  return { ...textStyle(theme, "page", theme.colors.ink), fontSize, lineHeight, fontWeight }
}
