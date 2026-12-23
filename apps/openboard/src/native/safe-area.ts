export type EdgeInsetsLike = {
  top: number
  bottom: number
  left: number
  right: number
}

export type SheetInsetOptions = {
  sheetLayout: boolean
  placement: "center" | "top"
  basePadding?: number
}

export function computeSheetInsets(insets: EdgeInsetsLike, options: SheetInsetOptions) {
  const base = options.basePadding ?? 16
  const topBase = options.sheetLayout ? 12 : base
  return {
    paddingTop: options.placement === "top" ? topBase + insets.top : topBase,
    paddingBottom: options.sheetLayout ? base + insets.bottom : base,
    paddingLeft: base + insets.left,
    paddingRight: base + insets.right,
  }
}

export function mergeSafeAreaPadding(
  insets: EdgeInsetsLike,
  base: { top?: number; bottom?: number; horizontal?: number } = {},
) {
  const h = base.horizontal ?? 0
  return {
    paddingTop: (base.top ?? 0) + insets.top,
    paddingBottom: (base.bottom ?? 0) + insets.bottom,
    paddingLeft: h + insets.left,
    paddingRight: h + insets.right,
  }
}
