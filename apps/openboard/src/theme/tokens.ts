export type Scheme = "dark" | "light"
export type SchemePreference = "system" | Scheme

export type ColorPalette = {
  bg: string
  surface1: string
  surface2: string
  surface3: string
  border: string
  borderStrong: string
  ink: string
  ink2: string
  ink3: string
  accent: string
  accentInk: string
  accentSoft: string
  ok: string
  warn: string
  danger: string
  info: string
  okSoft: string
  warnSoft: string
  dangerSoft: string
  infoSoft: string
}

export type ShadowTokens = {
  card: string
  cardHover: string
  dialog: string
}

export type TypeStep = { fontSize: number; lineHeight: number }

export type PageTitleToken = TypeStep & { fontWeight: "650" | "700" }

export type TypographyScale = {
  section: TypeStep
  meta: TypeStep
  row: TypeStep
  body: TypeStep
  card: TypeStep
  drawer: TypeStep
  page: TypeStep
  metric: TypeStep
}

export type SpaceScale = Record<1 | 2 | 3 | 4 | 5 | 6 | 7 | 8, number>

export type RadiusScale = {
  chip: number
  control: number
  banner: number
  card: number
  dialog: number
  pill: number
}

export type LayoutTokens = {
  controlH: number
  controlHTouch: number
  barH: number
  pagePadX: number
  pagePadY: number
}

export type FontTokens = {
  sans: string
  mono: string
}

export type Theme = {
  scheme: Scheme
  colors: ColorPalette
  shadows: ShadowTokens
  fonts: FontTokens
  typography: TypographyScale
  pageTitle: PageTitleToken
  space: SpaceScale
  radius: RadiusScale
  layout: LayoutTokens
}

export const dark = {
  colors: {
    bg: "#0d1117",
    surface1: "#151b23",
    surface2: "#1d2631",
    surface3: "#252f3c",
    border: "#27303b",
    borderStrong: "#3a4655",
    ink: "#e6edf3",
    ink2: "#b4c0cc",
    ink3: "#8d9aa8",
    accent: "#7aa2ff",
    accentInk: "#0b1220",
    accentSoft: "#1a2a4a",
    ok: "#4cc38a",
    warn: "#e3b341",
    danger: "#ff7b72",
    info: "#6cc4e8",
    okSoft: "#1b3a2c",
    warnSoft: "#3a3020",
    dangerSoft: "#3d2224",
    infoSoft: "#1a3340",
  },
  shadows: {
    card: "none",
    cardHover: "0 6px 16px rgb(0 0 0 / 35%)",
    dialog: "0 16px 40px rgb(0 0 0 / 40%)",
  },
} as const satisfies { colors: ColorPalette; shadows: ShadowTokens }

export const light = {
  colors: {
    bg: "#f6f7f9",
    surface1: "#ffffff",
    surface2: "#f0f2f5",
    surface3: "#e6e9ee",
    border: "#e1e5ea",
    borderStrong: "#c7cdd6",
    ink: "#14181f",
    ink2: "#3b4552",
    ink3: "#586474",
    accent: "#2f5bd8",
    accentInk: "#ffffff",
    accentSoft: "#e6edfd",
    ok: "#17703f",
    warn: "#8a5200",
    danger: "#b42318",
    info: "#0b6d8f",
    okSoft: "#e5f4ec",
    warnSoft: "#fbf1df",
    dangerSoft: "#fdecea",
    infoSoft: "#e2f2f8",
  },
  shadows: {
    card: "0 1px 2px rgb(16 24 40 / 6%)",
    cardHover: "0 4px 12px rgb(16 24 40 / 8%), 0 1px 2px rgb(16 24 40 / 6%)",
    dialog: "0 16px 40px rgb(0 0 0 / 40%)",
  },
} as const satisfies { colors: ColorPalette; shadows: ShadowTokens }

const fonts: FontTokens = {
  sans: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
}

const typography: TypographyScale = {
  section: { fontSize: 11, lineHeight: 16 },
  meta: { fontSize: 12, lineHeight: 16 },
  row: { fontSize: 13, lineHeight: 20 },
  body: { fontSize: 14, lineHeight: 20 },
  card: { fontSize: 15, lineHeight: 22 },
  drawer: { fontSize: 20, lineHeight: 28 },
  page: { fontSize: 22, lineHeight: 28 },
  metric: { fontSize: 24, lineHeight: 32 },
}

const pageTitle: PageTitleToken = { ...typography.page, fontWeight: "650" }

const space: SpaceScale = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 7: 28, 8: 32 }

const radius: RadiusScale = { chip: 6, control: 8, banner: 10, card: 12, dialog: 14, pill: 999 }

const layout: LayoutTokens = { controlH: 36, controlHTouch: 44, barH: 56, pagePadX: 28, pagePadY: 24 }

export function resolveScheme(preference: SchemePreference, systemScheme: Scheme | null | undefined): Scheme {
  if (preference === "light" || preference === "dark") return preference
  return systemScheme === "light" ? "light" : "dark"
}

export function getTheme(scheme: Scheme): Theme {
  const palette = scheme === "light" ? light : dark
  return {
    scheme,
    colors: palette.colors,
    shadows: palette.shadows,
    fonts,
    typography,
    pageTitle,
    space,
    radius,
    layout,
  }
}
