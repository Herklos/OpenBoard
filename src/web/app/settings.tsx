import { useEffect, useState } from "preact/hooks"
import { DENSITY_KEY, SCHEME_KEY, schemeChoice, themeMode } from "../text.ts"
import { home } from "./data.ts"
import { takeFocus } from "./stall/act.ts"
import { AttachmentsSettings } from "./storage/settings.tsx"
import { Segmented } from "./ui/segmented.tsx"

function stored(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function prefersLight(): boolean {
  try { return window.matchMedia("(prefers-color-scheme: light)").matches } catch { return false }
}

function RunnerLimit() {
  const facts = home.value.todayFacts
  const used = facts?.sessions
  const limit = facts?.limit
  const hint = typeof used === "number" && typeof limit === "number" ? `Today: ${used} of ${limit} used. Raising it starts Ready cards right away.` : "Raising it starts Ready cards right away."
  useEffect(() => {
    const focus = takeFocus()
    const id = focus === "usage.stop.cost" || focus === "usage" ? "usage-stop" : focus === "max_sessions_per_day" ? "max_sessions_per_day" : ""
    if (!id) return
    const node = document.getElementById(id)
    node?.scrollIntoView({ block: "center" })
    if (node instanceof HTMLElement) node.focus()
  }, [])
  return (
    <div>
      <h2>Runner</h2>
      <label class="field">Sessions per day
        <input id="max_sessions_per_day" name="max_sessions_per_day" type="number" min="0" defaultValue={typeof limit === "number" ? String(limit) : ""} />
      </label>
      <p class="meta">{hint}</p>
      <h2>Usage</h2>
      <label class="field">Usage stop
        <input id="usage-stop" name="usage.stop.cost" type="number" min="0" step="0.01" />
      </label>
    </div>
  )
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
      <RunnerLimit />
      <AttachmentsSettings />
    </section>
  )
}
