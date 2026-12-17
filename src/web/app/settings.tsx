import { useState } from "preact/hooks"
import { DENSITY_KEY, SCHEME_KEY, schemeChoice, themeMode } from "../text.ts"
import { AttachmentsSettings } from "./storage/settings.tsx"
import { Segmented } from "./ui/segmented.tsx"

function stored(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function prefersLight(): boolean {
  try { return window.matchMedia("(prefers-color-scheme: light)").matches } catch { return false }
}

export function SettingsScreen() {
  const [scheme, setScheme] = useState(themeMode(stored(SCHEME_KEY)))
  const [density, setDensity] = useState(stored(DENSITY_KEY) === "compact" ? "compact" : "comfortable")
  const applyScheme = (next: string) => {
    const mode = themeMode(next)
    try { localStorage.setItem(SCHEME_KEY, mode) } catch { /* ignore */ }
    document.documentElement.dataset.theme = schemeChoice(mode, prefersLight())
    setScheme(mode)
  }
  const applyDensity = (next: string) => {
    const mode = next === "compact" ? "compact" : "comfortable"
    try { localStorage.setItem(DENSITY_KEY, mode) } catch { /* ignore */ }
    document.documentElement.dataset.density = mode
    setDensity(mode)
  }
  return (
    <section data-settings>
      <h1 data-screen-name>Settings</h1>
      <h2>Appearance</h2>
      <div class="field">Theme<Segmented label="Theme" value={scheme} options={[{ id: "system", label: "System" }, { id: "light", label: "Light" }, { id: "dark", label: "Dark" }]} onChange={applyScheme} /></div>
      <div class="field">Density<Segmented label="Density" value={density} options={[{ id: "comfortable", label: "Comfortable" }, { id: "compact", label: "Compact" }]} onChange={applyDensity} /></div>
      <AttachmentsSettings />
    </section>
  )
}
