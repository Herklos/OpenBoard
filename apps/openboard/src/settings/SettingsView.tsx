import { useEffect, useRef, useState } from "react"
import { Platform, Text, View, type LayoutChangeEvent } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { ApiError } from "@openboard/api"
import { FallbackSettings } from "../fallback"
import { useInstances } from "../instances/context"
import { CardDetailSheet } from "../board/CardDetailSheet"
import { Button, ErrorState, Field, Page, SegmentedControl, SettingsSection, SkeletonCard } from "../components/ui"
import { useRouteCard } from "../components/use-route-card"
import { useTheme, type SchemePreference } from "../theme"
import { applyWebDensity, DENSITY_STORAGE_KEY, parseSettingsFocus, readWebPref, storedDensity, writeWebPref } from "./model"
import { RoutingCard } from "./RoutingCard"
import { StorageCard } from "./StorageCard"
import { DevicesCard } from "./devices"
import { useSettingsData } from "./use-settings-data"

const THEMES: { value: SchemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
]
const DENSITY: { value: "comfortable" | "compact"; label: string }[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
]
const WEB = Platform.OS === "web"
const LINKS = [["Agents", "/agents"], ["Stats", "/stats"]] as const

export function SettingsView() {
  const { theme, preference, setPreference } = useTheme()
  const { client } = useInstances()
  const router = useRouter()
  const rawFocus = parseSettingsFocus(useLocalSearchParams<{ focus?: string; role?: string }>())
  const rawFocusKey = `${rawFocus.focus ?? ""}:${rawFocus.role ?? ""}`
  const [parsedFocus, setParsedFocus] = useState<ReturnType<typeof parseSettingsFocus>>({ focus: null, role: null })
  useEffect(() => { setParsedFocus(rawFocus) }, [rawFocusKey])
  const data = useSettingsData()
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
  const [density, setDensity] = useState<"comfortable" | "compact">("comfortable")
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

  const { cardId, openCard } = useRouteCard("/settings")
  const c = theme.colors, g = theme.space
  const hi = parsedFocus.focus === "daily-limit" ? { borderWidth: 2, borderColor: c.accent, borderRadius: theme.radius.card } : undefined
  const numInputStyle = {
    width: "100%",
    boxSizing: "border-box" as const,
    height: 36,
    padding: "0 12px",
    borderRadius: theme.radius.control,
    border: `1px solid ${c.borderStrong}`,
    background: c.surface2,
    color: c.ink,
    fontSize: theme.typography.body.fontSize,
  }

  return (
    <div data-settings="" style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <Page title="Settings" width="narrow">
        <View style={{ gap: g[5] }}>
          {data.error ? <ErrorState message={data.error} onRetry={data.refresh} /> : null}
          {saveErr ? (
            <ErrorState
              title="Could not save settings"
              message={saveErr}
              onRetry={() => { setSaveErr(""); data.refresh() }}
            />
          ) : null}
          {toast ? <Text accessibilityRole="alert" style={{ color: c.ok, fontSize: theme.typography.meta.fontSize }}>{toast}</Text> : null}
          {!data.writeMode && !data.loading && !data.error ? (
            <Text style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize }}>Read-only.</Text>
          ) : null}

          <SettingsSection title="Appearance">
            <Field label="Theme">
              <View style={{ alignSelf: "flex-start" }}>
                <SegmentedControl accessibilityLabel="Theme" value={preference} onChange={setPreference} options={THEMES} />
              </View>
            </Field>
            <Field label="Density">
              <View style={{ alignSelf: "flex-start" }}>
                <SegmentedControl
                  accessibilityLabel="Density"
                  value={density}
                  onChange={(id) => { setDensity(id); writeWebPref(DENSITY_STORAGE_KEY, id); applyWebDensity(id) }}
                  options={DENSITY}
                />
              </View>
            </Field>
          </SettingsSection>

          {data.error && !data.file ? null : data.loading && !data.file ? (
            <View style={{ gap: g[4] }}>
              <SkeletonCard lines={3} />
              <SkeletonCard lines={2} />
            </View>
          ) : (
            <>
              <RoutingCard routing={data.routing} writeMode={data.writeMode} saving={saving} onSave={saveChange} />

              <View onLayout={trackSection("daily-limit")} testID="settings-daily-limit" style={hi}>
                <SettingsSection
                  title="Runner"
                  description={data.limit.dailyLimit === null ? "No daily limit" : `${data.limit.dailyLimit}-session cap`}
                >
                  {data.writeMode ? (
                    <View style={{ gap: g[3] }}>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: g[3] }}>
                        <View style={{ flex: 1, minWidth: 160 }}>
                          <Field label="Sessions per day">
                            <input
                              id="max_sessions_per_day"
                              key={`s${data.limit.dailyLimit}`}
                              type="number"
                              min={0}
                              defaultValue={data.limit.dailyLimit ?? ""}
                              style={numInputStyle}
                              onBlur={(e) => saveLimit("runner.max_sessions_per_day", e.currentTarget.value)}
                            />
                          </Field>
                        </View>
                        <View style={{ flex: 1, minWidth: 160 }}>
                          <Field label="Usage stop ($)">
                            <input
                              id="usage.stop.cost"
                              key={`c${data.limit.cost}`}
                              type="number"
                              min={0}
                              step={0.01}
                              defaultValue={data.limit.cost ?? ""}
                              style={numInputStyle}
                              onBlur={(e) => saveLimit("usage.stop.cost", e.currentTarget.value)}
                            />
                          </Field>
                        </View>
                      </View>
                      <Text style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize }}>
                        {`${data.limit.startsToday} today · ${data.limit.paused ? "Paused" : "Running"}`}
                      </Text>
                    </View>
                  ) : (
                    <Text style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize }}>
                      {`${data.limit.startsToday} started today · ${data.limit.paused ? "Paused" : "Running"}${data.limit.cost === null ? "" : ` · stop $${data.limit.cost}`}`}
                    </Text>
                  )}
                </SettingsSection>
              </View>

              <View onLayout={trackSection("fallbacks")} style={parsedFocus.focus === "fallbacks" ? hi : undefined}>
                <FallbackSettings settingsVersion={settingsVersion ?? data.file?.version} />
              </View>

              <StorageCard storage={data.storage} onRefresh={data.refresh} />
            </>
          )}

          <DevicesCard writeMode={data.writeMode} saving={saving} settingsVersion={settingsVersion ?? data.file?.version} onSave={saveChange} />

          <SettingsSection title="Links">
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: g[2] }}>
              {LINKS.map(([label, href]) => (
                <Button key={href} variant="secondary" size="sm" onPress={() => router.push(href)}>{label}</Button>
              ))}
            </View>
          </SettingsSection>
        </View>
      </Page>
      <CardDetailSheet cardId={cardId} onClose={() => openCard(null)} onOpen={openCard} />
    </div>
  )
}
