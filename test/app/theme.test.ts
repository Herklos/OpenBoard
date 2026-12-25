import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { parseSchemePreference, readStoredScheme, SCHEME_STORAGE_KEY, writeStoredScheme } from "../../apps/openboard/src/theme/scheme-pref.ts"
import { getTheme, resolveScheme } from "../../apps/openboard/src/theme/tokens.ts"
import { classifyViewport } from "../../apps/openboard/src/theme/viewport.ts"

const css = readFileSync(fileURLToPath(new URL("../../src/web/app/styles/tokens.css", import.meta.url)), "utf8")

function block(selector: string): Record<string, string> {
  const source = css.slice(css.indexOf(selector))
  const body = source.slice(source.indexOf("{") + 1, source.indexOf("}"))
  const vars: Record<string, string> = {}
  for (const line of body.split("\n")) {
    const match = line.match(/^\s*(--[\w-]+)\s*:\s*(.+?)\s*;\s*$/)
    if (match) vars[match[1]!] = match[2]!
  }
  return vars
}

const dark = block(':root[data-theme="dark"]')
const light = block(':root[data-theme="light"]')
const root = block(":root {")

const colorKeys = {
  "--bg": "bg",
  "--surface-1": "surface1",
  "--surface-2": "surface2",
  "--surface-3": "surface3",
  "--border": "border",
  "--border-strong": "borderStrong",
  "--ink": "ink",
  "--ink-2": "ink2",
  "--ink-3": "ink3",
  "--accent": "accent",
  "--accent-ink": "accentInk",
  "--accent-soft": "accentSoft",
  "--ok": "ok",
  "--warn": "warn",
  "--danger": "danger",
  "--info": "info",
  "--ok-soft": "okSoft",
  "--warn-soft": "warnSoft",
  "--danger-soft": "dangerSoft",
  "--info-soft": "infoSoft",
} as const

const shadowKeys = {
  "--shadow-card": "card",
  "--shadow-card-hover": "cardHover",
  "--shadow-dialog": "dialog",
} as const

const typeKeys = ["section", "meta", "row", "body", "card", "drawer", "page", "metric"] as const

function px(value: string): number {
  assert.match(value, /^\d+px$/)
  return Number(value.slice(0, -2))
}

test("resolveScheme follows an explicit preference and falls back to dark", () => {
  assert.equal(resolveScheme("system", "light"), "light")
  assert.equal(resolveScheme("system", "dark"), "dark")
  assert.equal(resolveScheme("system", null), "dark")
  assert.equal(resolveScheme("system", undefined), "dark")
  assert.equal(resolveScheme("dark", "light"), "dark")
  assert.equal(resolveScheme("light", "dark"), "light")
})

test("getTheme mirrors tokens.css for dark and light", () => {
  for (const scheme of ["dark", "light"] as const) {
    const theme = getTheme(scheme)
    const palette = scheme === "dark" ? dark : light
    assert.equal(theme.scheme, scheme)
    assert.deepEqual(Object.keys(theme).sort(), ["colors", "fonts", "layout", "pageTitle", "radius", "scheme", "shadows", "space", "typography"])
    for (const [cssName, key] of Object.entries(colorKeys)) {
      assert.equal(theme.colors[key], palette[cssName], `${scheme} ${cssName}`)
    }
    for (const [cssName, key] of Object.entries(shadowKeys)) {
      assert.equal(theme.shadows[key], palette[cssName], `${scheme} ${cssName}`)
    }
    assert.equal(theme.fonts.sans, root["--font-sans"])
    assert.equal(theme.fonts.mono, root["--font-mono"])
    for (const name of typeKeys) {
      const [size, line] = root[`--t-${name}`]!.split(" / ")
      assert.deepEqual(theme.typography[name], { fontSize: px(size!), lineHeight: px(line!) }, name)
    }
    for (let i = 1; i <= 8; i++) assert.equal(theme.space[i], px(root[`--space-${i}`]!))
    assert.equal(theme.radius.chip, px(root["--r-chip"]!))
    assert.equal(theme.radius.control, px(root["--r-control"]!))
    assert.equal(theme.radius.banner, px(root["--r-banner"]!))
    assert.equal(theme.radius.card, px(root["--r-card"]!))
    assert.equal(theme.radius.dialog, px(root["--r-dialog"]!))
    assert.equal(theme.radius.pill, px(root["--r-pill"]!))
    assert.equal(theme.layout.controlH, px(root["--control-h"]!))
    assert.equal(theme.layout.controlHTouch, px(root["--control-h-touch"]!))
    assert.equal(theme.layout.barH, px(root["--bar-h"]!))
    assert.equal(theme.layout.pagePadX, px(root["--page-pad-x"]!))
    assert.equal(theme.layout.pagePadY, px(root["--page-pad-y"]!))
  }
})

test("classifyViewport switches at 480, 820, and 1280", () => {
  const phone = { kind: "phone", isPhone: true, isTablet: false, isDesktop: false, isWide: false, navMode: "tabs", detailMode: "sheet" }
  const tablet = { kind: "tablet", isPhone: false, isTablet: true, isDesktop: false, isWide: false, navMode: "topbar", detailMode: "sheet" }
  const desktop = { kind: "desktop", isPhone: false, isTablet: false, isDesktop: true, isWide: false, navMode: "topbar", detailMode: "drawer" }
  const wide = { ...desktop, isWide: true }
  assert.deepEqual(classifyViewport(390), phone)
  assert.deepEqual(classifyViewport(479), phone)
  assert.deepEqual(classifyViewport(480), tablet)
  assert.deepEqual(classifyViewport(599), tablet)
  assert.deepEqual(classifyViewport(819), tablet)
  assert.deepEqual(classifyViewport(820), desktop)
  assert.deepEqual(classifyViewport(1279), desktop)
  assert.deepEqual(classifyViewport(1280), wide)
  assert.deepEqual(classifyViewport(1440), wide)
})

test("scheme preference reads and validates openboard-scheme", () => {
  assert.equal(parseSchemePreference("dark"), "dark")
  assert.equal(parseSchemePreference("light"), "light")
  assert.equal(parseSchemePreference("system"), "system")
  assert.equal(parseSchemePreference("neon"), null)
  assert.equal(parseSchemePreference(""), null)
  assert.equal(parseSchemePreference(null), null)
  assert.equal(SCHEME_STORAGE_KEY, "openboard-scheme")

  const memory = new Map<string, string>()
  const previousWindow = globalThis.window
  Object.assign(globalThis, {
    window: {
      localStorage: {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => { memory.set(key, value) },
      },
    },
  })
  try {
    assert.equal(readStoredScheme(), null)
    memory.set(SCHEME_STORAGE_KEY, "nope")
    assert.equal(readStoredScheme(), null)
    assert.equal(writeStoredScheme("dark"), true)
    assert.equal(readStoredScheme(), "dark")
    memory.set(SCHEME_STORAGE_KEY, "light")
    assert.equal(readStoredScheme(), "light")
    Object.assign(globalThis.window.localStorage, { setItem: () => { throw new Error("blocked") } })
    assert.equal(writeStoredScheme("dark"), false)
    assert.equal(readStoredScheme(), "light")
  } finally {
    Object.assign(globalThis, { window: previousWindow })
  }
})

test("fresh theme preference stays system and follows prefers-color-scheme", () => {
  const source = readFileSync(fileURLToPath(new URL("../../apps/openboard/src/theme/theme-context.tsx", import.meta.url)), "utf8")
  assert.match(source, /prefers-color-scheme: dark/)
  assert.match(source, /addEventListener\("change"/)
  assert.match(source, /root\.dataset\.theme = scheme/)
  assert.match(source, /readStoredScheme/)
  // Browser tests set data-theme before React; observe it so colors match for axe.
  assert.match(source, /MutationObserver/)
  assert.match(source, /dataset\.theme/)
  assert.match(source, /flushSync/)
  assert.match(source, /seenStored/)
  assert.match(source, /saved === seenStored\.current/)
  assert.match(source, /if \(writeStoredScheme\(next\)\) seenStored\.current = next/)
  assert.equal(resolveScheme("system", "light"), "light")
  assert.equal(resolveScheme("system", "dark"), "dark")
})
