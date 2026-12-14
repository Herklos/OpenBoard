import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const webDir = fileURLToPath(new URL("../src/web", import.meta.url))
const tokensPath = join(webDir, "css", "tokens.css")
const appCssPath = join(webDir, "app.css")
const cssDir = join(webDir, "css")

function loadCss(): string {
  if (existsSync(tokensPath)) return readFileSync(tokensPath, "utf8")
  if (existsSync(cssDir)) {
    const parts = readdirSync(cssDir).filter((name) => name.endsWith(".css")).sort().map((name) => readFileSync(join(cssDir, name), "utf8"))
    if (parts.length) return parts.join("\n")
  }
  return readFileSync(appCssPath, "utf8")
}

const css = loadCss()
const basePath = join(cssDir, "base.css")
const motionCss = existsSync(basePath) ? readFileSync(basePath, "utf8") : loadCss()

function lin(channel: number): number {
  const x = channel / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}

function lum(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16)
  const r = lin((n >> 16) & 255)
  const g = lin((n >> 8) & 255)
  const b = lin(n & 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function ratio(a: string, b: string): number {
  const left = lum(a)
  const right = lum(b)
  const hi = Math.max(left, right)
  const lo = Math.min(left, right)
  return (hi + 0.05) / (lo + 0.05)
}

function parseThemeBlocks(source: string): Record<string, Record<string, string>> {
  const themes: Record<string, Record<string, string>> = {}
  const pattern = /(?:html\[data-theme="(dark|light)"\]|:root)\s*\{([^}]+)\}/g
  for (const match of source.matchAll(pattern)) {
    const name = match[1] ?? "root"
    const body = match[2] ?? ""
    const vars: Record<string, string> = {}
    for (const entry of body.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\b/g)) {
      vars[entry[1]!] = entry[2]!
    }
    if (Object.keys(vars).length) themes[name] = { ...(themes[name] ?? {}), ...vars }
  }
  return themes
}

test("theme token hex values meet WCAG contrast in dark and light", () => {
  const themes = parseThemeBlocks(css)
  const dark = { ...themes.root, ...themes.dark }
  assert.deepEqual(["bg", "surface-1", "surface-2", "border", "ink", "ink-2", "ink-3", "accent", "ok", "warn", "danger", "info"].map((key) => dark[key]),
    ["#0d1117", "#151b23", "#1d2631", "#27303b", "#e6edf3", "#b4c0cc", "#8d9aa8", "#7aa2ff", "#4cc38a", "#e3b341", "#ff7b72", "#6cc4e8"])
  assert.ok(themes.light, "light theme tokens")
  const textOnSurface = ["ink", "ink-2", "ink-3", "accent", "ok", "warn", "danger", "info"] as const
  for (const name of ["dark", "light"] as const) {
    const vars = themes[name]!
    for (const key of [...textOnSurface, "bg", "surface-1", "surface-2", "surface-3", "accent-soft", "accent-ink"]) {
      assert.ok(vars[key], `${name} missing --${key}`)
    }
    for (const fg of textOnSurface) {
      for (const bg of ["bg", "surface-1", "surface-2", "surface-3", "accent-soft"] as const) {
        const score = ratio(vars[fg]!, vars[bg]!)
        assert.ok(score >= 4.5, `${name} --${fg} on --${bg}: ${score.toFixed(2)}`)
      }
    }
    for (const fg of ["ink", "ink-2"] as const) {
      for (const bg of ["bg", "surface-3", "accent-soft"] as const) {
        const score = ratio(vars[fg]!, vars[bg]!)
        assert.ok(score >= 4.5, `${name} --${fg} on --${bg}: ${score.toFixed(2)}`)
      }
    }
    const accentInk = ratio(vars["accent-ink"]!, vars.accent!)
    assert.ok(accentInk >= 4.5, `${name} --accent-ink on --accent: ${accentInk.toFixed(2)}`)
    const focus = ratio(vars.accent!, vars.bg!)
    assert.ok(focus >= 3, `${name} --accent on --bg: ${focus.toFixed(2)}`)
  }
})

test("soft tokens use color-mix against surface-1", () => {
  for (const name of ["ok-soft", "warn-soft", "danger-soft"]) {
    assert.match(css, new RegExp(`--${name}\\s*:\\s*color-mix\\(in srgb,\\s*var\\(--${name.replace(/-soft$/, "")}\\)\\s*14%,\\s*var\\(--surface-1\\)\\)`))
  }
})

test("reduced motion disables animation and transition", () => {
  assert.match(motionCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*animation:\s*none[\s\S]*transition:\s*none/)
})

test("h treats markup as a text node and rejects unsafe attributes", async () => {
  const { h } = await import("../src/web/ui/dom.ts")
  const children: unknown[] = []
  const fake = {
    createElement: () => ({ append: (child: unknown) => children.push(child), setAttribute() {} }),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
  }
  Object.defineProperty(globalThis, "document", { value: fake, configurable: true })
  try {
    const payload = '<img src=x onerror="window.__xss=1">'
    h("p", null, payload)
    assert.deepEqual(children, [{ nodeType: 3, textContent: payload }])
    for (const attr of ["onclick", "onerror", "innerHTML", "style"]) {
      assert.throws(() => h("p", { [attr]: payload }))
    }
  } finally {
    Reflect.deleteProperty(globalThis, "document")
  }
})
