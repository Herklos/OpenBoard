export type ViewportKind = "phone" | "tablet" | "desktop"
export type NavMode = "tabs" | "topbar"
export type DetailMode = "sheet" | "drawer"

export type ViewportInfo = {
  kind: ViewportKind
  isPhone: boolean
  isTablet: boolean
  isDesktop: boolean
  isWide: boolean
  navMode: NavMode
  detailMode: DetailMode
}

export const BREAKPOINTS = {
  phoneMax: 599,
  tabletMin: 600,
  tabletMax: 819,
  desktopMin: 820,
  wideMin: 1280,
} as const

export function classifyViewport(width: number): ViewportInfo {
  if (width <= BREAKPOINTS.phoneMax) {
    return { kind: "phone", isPhone: true, isTablet: false, isDesktop: false, isWide: false, navMode: "tabs", detailMode: "sheet" }
  }
  if (width < BREAKPOINTS.desktopMin) {
    return { kind: "tablet", isPhone: false, isTablet: true, isDesktop: false, isWide: false, navMode: "topbar", detailMode: "sheet" }
  }
  return {
    kind: "desktop",
    isPhone: false,
    isTablet: false,
    isDesktop: true,
    isWide: width >= BREAKPOINTS.wideMin,
    navMode: "topbar",
    detailMode: "drawer",
  }
}
