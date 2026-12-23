import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const css = readFileSync(fileURLToPath(new URL("../src/web/app/styles/tokens.css", import.meta.url)), "utf8")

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

function parseThemes(source: string): Record<string, Record<string, string>> {
  const themes: Record<string, Record<string, string>> = {}
  const pattern = /:root\[data-theme="(dark|light)"\]\s*\{([^}]+)\}/g
  for (const match of source.matchAll(pattern)) {
    const name = match[1]!
    const vars: Record<string, string> = {}
    for (const entry of match[2]!.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\b/g)) vars[entry[1]!] = entry[2]!
    themes[name] = vars
  }
  return themes
}

const TEXT = ["ink", "ink-2", "ink-3", "accent", "ok", "warn", "danger", "info"] as const
const SURFACES = ["bg", "surface-1", "surface-2", "surface-3", "accent-soft"] as const

test("next tokens match the 0.9 palette and clear contrast on every surface", () => {
  const themes = parseThemes(css)
  assert.deepEqual(
    ["bg", "surface-1", "surface-2", "surface-3", "border", "border-strong", "ink", "ink-2", "ink-3", "accent", "accent-ink", "accent-soft", "ok", "warn", "danger", "info", "ok-soft", "warn-soft", "danger-soft", "info-soft"].map((key) => themes.dark?.[key]),
    ["#0d1117", "#151b23", "#1d2631", "#252f3c", "#27303b", "#3a4655", "#e6edf3", "#b4c0cc", "#8d9aa8", "#7aa2ff", "#0b1220", "#1a2a4a", "#4cc38a", "#e3b341", "#ff7b72", "#6cc4e8", "#1b3a2c", "#3a3020", "#3d2224", "#1a3340"],
  )
  assert.deepEqual(
    ["bg", "surface-1", "surface-2", "surface-3", "border", "border-strong", "ink", "ink-2", "ink-3", "accent", "accent-ink", "accent-soft", "ok", "warn", "danger", "info", "ok-soft", "warn-soft", "danger-soft", "info-soft"].map((key) => themes.light?.[key]),
    ["#f6f7f9", "#ffffff", "#f0f2f5", "#e6e9ee", "#e1e5ea", "#c7cdd6", "#14181f", "#3b4552", "#586474", "#2f5bd8", "#ffffff", "#e6edfd", "#17703f", "#8a5200", "#b42318", "#0b6d8f", "#e5f4ec", "#fbf1df", "#fdecea", "#e2f2f8"],
  )
  for (const name of ["dark", "light"] as const) {
    const vars = themes[name]!
    for (const fg of TEXT) {
      for (const bg of SURFACES) {
        const score = ratio(vars[fg]!, vars[bg]!)
        assert.ok(score >= 4.5, `${name} --${fg} on --${bg}: ${score.toFixed(2)}`)
      }
    }
    for (const tone of ["ok", "warn", "danger", "info"] as const) {
      const score = ratio(vars[tone]!, vars[`${tone}-soft`]!)
      assert.ok(score >= 4.5, `${name} --${tone} on --${tone}-soft: ${score.toFixed(2)}`)
    }
    const accentInk = ratio(vars["accent-ink"]!, vars.accent!)
    assert.ok(accentInk >= 4.5, `${name} accent-ink on accent: ${accentInk.toFixed(2)}`)
    for (const bg of ["bg", "surface-1", "surface-2", "surface-3"] as const) {
      const score = ratio(vars.accent!, vars[bg]!)
      assert.ok(score >= 3, `${name} accent on --${bg}: ${score.toFixed(2)}`)
    }
  }
  assert.match(css, /--font-sans:\s*ui-sans-serif/)
  assert.match(css, /--t-page:\s*22px \/ 28px/)
  assert.match(css, /--control-h:\s*36px/)
  assert.match(css, /--control-h-touch:\s*44px/)
  assert.match(css, /--shadow-card:\s*none/)
  assert.match(css, /:root\[data-theme="light"\][\s\S]*--shadow-card:\s*0 1px 2px rgb\(16 24 40 \/ 6%\)/)
  assert.match(css, /--shadow-dialog:\s*0 16px 40px rgb\(0 0 0 \/ 40%\)/)
})
