import { useEffect, useState } from "preact/hooks"
import { DENSITY_KEY, SCHEME_KEY, schemeChoice, themeMode } from "../text.ts"
import { home, needs, token, writeMode } from "./data.ts"
import { takeFocus } from "./stall/act.ts"
import { announceLimit } from "./stall/hold.ts"
import { FallbackSettingsCard } from "./fallback/settings-card.tsx"
import { AttachmentsSettings } from "./storage/settings.tsx"
import { Segmented } from "./ui/segmented.tsx"
import { RoutingSettings } from "./settled/routing-settings.tsx"
import { toast } from "./ui/toast.tsx"
import { Div } from "./log/dom.tsx"

function stored(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function prefersLight(): boolean {
  try { return window.matchMedia("(prefers-color-scheme: light)").matches } catch { return false }
}

export type SettingsBody = { version?: string; path?: string; values?: Record<string, unknown>; defaults?: Record<string, unknown> }

function shown(body: SettingsBody, key: string): string {
  const value = body.values?.[key] ?? body.defaults?.[key]
  return typeof value === "number" ? String(value) : ""
}

function RunnerLimit({ settings, onSettingsChange }: { settings: SettingsBody | null; onSettingsChange: (next: SettingsBody) => void }) {
  const [sessions, setSessions] = useState("")
  const [cost, setCost] = useState("")
  const facts = home.value.todayFacts
  const used = facts?.sessions
  const limit = facts?.limit
  const hint = typeof used === "number" && typeof limit === "number" ? `Today: ${used} of ${limit} used. Starts Ready cards now.` : "Starts Ready cards now."
  useEffect(() => {
    if (!settings) return
    setSessions(shown(settings, "runner.max_sessions_per_day"))
    setCost(shown(settings, "usage.stop.cost"))
  }, [settings])
  useEffect(() => {
    if (!settings) return
    const focus = takeFocus()
    const id = focus === "usage.stop.cost" || focus === "usage" ? "usage.stop.cost" : focus === "max_sessions_per_day" ? "max_sessions_per_day" : ""
    if (!id) return
    const node = document.getElementById(id)
    node?.scrollIntoView({ block: "center" })
    if (node instanceof HTMLElement) node.focus()
  }, [settings])
  const save = (key: string, raw: string) => {
    if (!settings?.version || !settings.path || !writeMode.value) return
    const value = raw.trim() === "" ? null : Number(raw)
    if (value !== null && !Number.isFinite(value)) return
    const prior = settings.values?.[key]
    const headers = new Headers({ "Content-Type": "application/json" })
    if (token) headers.set("Authorization", `Bearer ${token}`)
    void fetch("/api/settings", { method: "PUT", headers, body: JSON.stringify({ files: { [settings.path]: settings.version }, changes: [{ key, value }] }) }).then(async (res) => {
      if (!res.ok) return
      const next = await res.json().catch(() => null) as { files?: { version?: string }[] } | null
      const version = next?.files?.[0]?.version
      if (version) onSettingsChange({ ...settings, version, values: { ...settings.values, [key]: value } })
      if (key === "runner.max_sessions_per_day" && typeof value === "number") {
        toast(`Daily limit set to ${value}.`)
        const rows = Array.isArray(needs.value.blockers) ? needs.value.blockers as { readyBlockedCount?: number }[] : []
        const ready = rows.reduce((best, row) => Math.max(best, row?.readyBlockedCount ?? 0), 0)
        if (typeof prior !== "number" || value > prior) announceLimit(value, ready)
      }
    }).catch(() => {})
  }
  if (!settings) return null
  return (
    <Div>
      <h2>Runner</h2>
      <label class="field">Sessions per day
        <input id="max_sessions_per_day" name="runner.max_sessions_per_day" type="number" min="0" readOnly={!writeMode.value} value={sessions} onInput={(event) => setSessions((event.currentTarget as HTMLInputElement).value)} onBlur={() => save("runner.max_sessions_per_day", sessions)} />
      </label>
      <p class="meta">{hint}</p>
      <h2>Usage</h2>
      <label class="field">Usage stop
        <input id="usage.stop.cost" name="usage.stop.cost" type="number" min="0" step="0.01" readOnly={!writeMode.value} value={cost} onInput={(event) => setCost((event.currentTarget as HTMLInputElement).value)} onBlur={() => save("usage.stop.cost", cost)} />
      </label>
    </Div>
  )
}

export function SettingsScreen() {
  const [scheme, setScheme] = useState(themeMode(stored(SCHEME_KEY)))
  const [density, setDensity] = useState(stored(DENSITY_KEY) === "compact" ? "compact" : "comfortable")
  const [settings, setSettings] = useState<SettingsBody | null>(null)
  const reloadSettings = async () => {
    const headers = new Headers()
    if (token) headers.set("Authorization", `Bearer ${token}`)
    const res = await fetch("/api/settings", { headers })
    if (!res.ok) return
    setSettings(await res.json() as SettingsBody)
  }
  useEffect(() => { void reloadSettings().catch(() => {}) }, [])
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
      <Div class="field">Theme<Segmented label="Theme" value={scheme} options={[{ id: "system", label: "System" }, { id: "light", label: "Light" }, { id: "dark", label: "Dark" }]} onChange={applyScheme} /></Div>
      <Div class="field">Density<Segmented label="Density" value={density} options={[{ id: "comfortable", label: "Comfortable" }, { id: "compact", label: "Compact" }]} onChange={applyDensity} /></Div>
      <RoutingSettings settings={settings} onSettingsChange={setSettings} reload={reloadSettings} />
      <RunnerLimit settings={settings} onSettingsChange={setSettings} />
      <FallbackSettingsCard />
      <AttachmentsSettings />
    </section>
  )
}
