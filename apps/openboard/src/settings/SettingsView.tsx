import { useEffect, useRef, useState } from "react"
import { Platform, ScrollView, Text, View, type LayoutChangeEvent, type ScrollViewInstance } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { ApiError } from "@openboard/api"
import { FallbackSettings } from "../fallback"
import { useInstances } from "../instances/context"
import { useTheme, type SchemePreference } from "../theme"
import { applyWebDensity, DENSITY_STORAGE_KEY, parseSettingsFocus, readWebPref, storedDensity, writeWebPref } from "./model"
import { RoutingCard } from "./RoutingCard"
import { StorageCard } from "./StorageCard"
import { useSettingsData } from "./use-settings-data"

const THEMES: SchemePreference[] = ["system", "light", "dark"]
const DENSITY = ["comfortable", "compact"] as const
const WEB = Platform.OS === "web"
const LINKS = [["Agents", "/agents"], ["Stats", "/stats"]] as const

export function SettingsView() {
  const { theme, preference, setPreference } = useTheme()
  const { active, client } = useInstances()
  const router = useRouter()
  const rawFocus = parseSettingsFocus(useLocalSearchParams<{ focus?: string; role?: string }>())
  const rawFocusKey = `${rawFocus.focus ?? ""}:${rawFocus.role ?? ""}`
  const [parsedFocus, setParsedFocus] = useState<ReturnType<typeof parseSettingsFocus>>({ focus: null, role: null })
  useEffect(() => { setParsedFocus(rawFocus) }, [rawFocusKey])
  const data = useSettingsData()
  const scrollRef = useRef<ScrollViewInstance>(null)
  const sectionY = useRef<Partial<Record<"daily-limit" | "fallbacks", number>>>({})
  const scrolled = useRef<{ key: string; y: number } | null>(null)
  const fileRef = useRef(data.file)
  fileRef.current = data.file
  const [settingsVersion, setSettingsVersion] = useState(data.file?.version)
  useEffect(() => { setSettingsVersion(data.file?.version) }, [data.file?.version])
  const saveChain = useRef(Promise.resolve())
  const [layoutVersion, setLayoutVersion] = useState(0)
  const [saveErr, setSaveErr] = useState("")
  const [toast, setToast] = useState("")
  const [saving, setSaving] = useState(false)
  const [density, setDensity] = useState<(typeof DENSITY)[number]>("comfortable")
  const focusKey = parsedFocus.focus === "daily-limit" || parsedFocus.focus === "fallbacks" ? `${parsedFocus.focus}:${parsedFocus.role ?? ""}` : null
  useEffect(() => {
    if (parsedFocus.focus !== "daily-limit" && parsedFocus.focus !== "fallbacks") return
    if (!focusKey || data.loading) return
    const y = sectionY.current[parsedFocus.focus]
    if (y === undefined) return
    if (scrolled.current?.key === focusKey && scrolled.current.y === y) return
    scrolled.current = { key: focusKey, y }
    if (WEB) {
      const sel = parsedFocus.focus === "daily-limit" ? '[data-testid="settings-daily-limit"]' : "[data-fallback-settings], [data-testid='fallback-settings']"
      requestAnimationFrame(() => { document.querySelector(sel)?.scrollIntoView({ block: "start", inline: "nearest" }) })
    } else {
      scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: false })
    }
  }, [parsedFocus.focus, focusKey, layoutVersion, data.writeMode, data.loading])
  useEffect(() => { setDensity(storedDensity(readWebPref(DENSITY_STORAGE_KEY))) }, [])
  useEffect(() => { applyWebDensity(density) }, [density])
  const trackSection = (id: "daily-limit" | "fallbacks") => (event: LayoutChangeEvent) => {
    const y = event.nativeEvent.layout.y
    if (sectionY.current[id] === y) return
    sectionY.current[id] = y
    setLayoutVersion((v) => v + 1)
  }
  const saveChange = (key: string, value: unknown, okMsg?: string) => {
    if (!data.writeMode) return
    saveChain.current = saveChain.current.catch(() => {}).then(async () => {
      const file = fileRef.current
      if (!file) return
      setSaving(true); setSaveErr("")
      try {
        const result = await client.putSettings({ files: { [file.path]: file.version }, changes: [{ key, value }] })
        const files = Array.isArray(result.files) ? result.files as { path?: string; version?: string }[] : []
        const next = files.find((row) => row.path === file.path) ?? files[0]
        if (next?.version) {
          fileRef.current = { path: file.path, version: next.version }
          setSettingsVersion(next.version)
        }
        data.refresh()
        if (okMsg) { setToast(okMsg); window.setTimeout(() => setToast(""), 2500) }
      } catch (reason) {
        setSaveErr(reason instanceof ApiError && reason.kind === "conflict" ? "Settings changed. Reload" : reason instanceof Error ? reason.message : "Couldn't save. Try again")
        data.refresh()
      } finally { setSaving(false) }
    })
  }
  const saveLimit = (key: string, raw: string) => {
    const value = raw.trim() === "" ? null : Number(raw)
    if (value !== null && !Number.isFinite(value)) return
    saveChange(key, value)
  }
  const pill = (selected: boolean, label: string, onClick: () => void) =>
    <button key={label} type="button" role="button" aria-pressed={selected} onClick={onClick} className={selected ? "pill pill-accent" : "pill pill-neutral"}>{label}</button>
  if (!WEB) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.bg, padding: theme.space[4] }}>
        <Text style={{ color: theme.colors.ink, fontSize: 28, fontWeight: "700" }}>Settings</Text>
        <Text style={{ color: theme.colors.ink }}>{active.name}</Text>
        <Text style={{ color: theme.colors.ink }}>{data.limit.dailyLimit === null ? "No daily limit" : `${data.limit.dailyLimit}-session cap`}</Text>
      </View>
    )
  }
  const hi = parsedFocus.focus === "daily-limit" ? { borderWidth: 2, borderColor: theme.colors.accent } : undefined
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <div data-settings="" style={{ display: "contents" }}>
        <ScrollView ref={scrollRef} contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3], maxWidth: 960, width: "100%", alignSelf: "center" }}>
          <h1>Settings</h1>
          {data.error ? <p role="alert">{data.error}</p> : null}
          {saveErr ? <p role="alert">{saveErr} {saveErr.includes("Reload") ? <button type="button" className="linkish" onClick={() => { setSaveErr(""); data.refresh() }}>Reload</button> : null}</p> : null}
          {toast ? <p className="toast" role="status">{toast}</p> : null}
          {!data.writeMode && !data.loading ? <p className="meta">Read-only.</p> : null}
          <div className="card">
            <h2>Appearance</h2>
            <p className="meta">Theme</p>
            <div aria-label="Theme">{THEMES.map((id) => pill(preference === id, id[0]!.toUpperCase() + id.slice(1), () => setPreference(id)))}</div>
            <p className="meta">Density</p>
            <div aria-label="Density">{DENSITY.map((id) => pill(density === id, id[0]!.toUpperCase() + id.slice(1), () => { setDensity(id); writeWebPref(DENSITY_STORAGE_KEY, id); applyWebDensity(id) }))}</div>
          </div>
          <RoutingCard routing={data.routing} writeMode={data.writeMode} saving={saving} onSave={saveChange} />
          <View onLayout={trackSection("daily-limit")}>
            <div className="card" data-testid="settings-daily-limit" style={hi}>
              <h2>Runner</h2>
              <p>{data.limit.dailyLimit === null ? "No daily limit" : `${data.limit.dailyLimit}-session cap`}</p>
              {data.writeMode ? (
                <>
                  <label className="field">Sessions per day<input id="max_sessions_per_day" key={`s${data.limit.dailyLimit}`} type="number" min={0} defaultValue={data.limit.dailyLimit ?? ""} onBlur={(e) => saveLimit("runner.max_sessions_per_day", e.currentTarget.value)} /></label>
                  <label className="field">Usage stop<input id="usage.stop.cost" key={`c${data.limit.cost}`} type="number" min={0} step={0.01} defaultValue={data.limit.cost ?? ""} onBlur={(e) => saveLimit("usage.stop.cost", e.currentTarget.value)} /></label>
                  <p className="meta">{`${data.limit.startsToday} today · ${data.limit.paused ? "Paused" : "Running"}`}</p>
                </>
              ) : (
                <p className="meta">{`${data.limit.startsToday} started today · ${data.limit.paused ? "Paused" : "Running"}${data.limit.cost === null ? "" : ` · stop $${data.limit.cost}`}`}</p>
              )}
            </div>
          </View>
          <View onLayout={trackSection("fallbacks")} style={parsedFocus.focus === "fallbacks" ? hi : undefined}>
            <FallbackSettings settingsVersion={settingsVersion ?? data.file?.version} />
          </View>
          <StorageCard storage={data.storage} onRefresh={data.refresh} />
          <div className="card"><h2>Links</h2>{LINKS.map(([label, href]) => <a key={href} href={href} role="link" onClick={(e) => { e.preventDefault(); router.push(href) }}>{label}</a>)}</div>
        </ScrollView>
      </div>
    </View>
  )
}
