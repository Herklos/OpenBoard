import { useEffect, useRef, useState } from "react"
import { Platform, Pressable, ScrollView, Text, View, type LayoutChangeEvent, type ScrollViewInstance } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { Card, Pill } from "../components/ui"
import { FallbackSettings } from "../fallback"
import { statusBadge } from "../instances/store"
import { useInstances } from "../instances/context"
import { useTheme, type SchemePreference } from "../theme"
import { applyWebDensity, DENSITY_STORAGE_KEY, parseSettingsFocus, readWebPref, storedDensity, writeWebPref } from "./model"
import { useSettingsData } from "./use-settings-data"

const THEMES: SchemePreference[] = ["system", "light", "dark"]
const DENSITY = ["comfortable", "compact"] as const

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
  const scrolledKey = useRef<string | null>(null)
  const [layoutVersion, setLayoutVersion] = useState(0)
  const focusKey = parsedFocus.focus === "daily-limit" || parsedFocus.focus === "fallbacks" ? `${parsedFocus.focus}:${parsedFocus.role ?? ""}` : null
  useEffect(() => {
    if (parsedFocus.focus !== "daily-limit" && parsedFocus.focus !== "fallbacks") return
    const y = sectionY.current[parsedFocus.focus]
    if (y === undefined || scrolledKey.current === focusKey) return
    scrolledKey.current = focusKey
    scrollRef.current?.scrollTo({ y, animated: true })
  }, [parsedFocus.focus, focusKey, layoutVersion])
  const trackSection = (id: "daily-limit" | "fallbacks") => (event: LayoutChangeEvent) => {
    const y = event.nativeEvent.layout.y
    if (sectionY.current[id] === y) return
    sectionY.current[id] = y
    setLayoutVersion((version) => version + 1)
  }
  const [density, setDensity] = useState<(typeof DENSITY)[number]>("comfortable")
  useEffect(() => { setDensity(storedDensity(readWebPref(DENSITY_STORAGE_KEY))) }, [])
  useEffect(() => { applyWebDensity(density) }, [density])
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const muted = { color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize }
  const hi = { borderWidth: 2, borderColor: theme.colors.accent }
  const badge = statusBadge(active.status)
  const go = (href: "/agents" | "/product/signals" | "/product/decisions" | "/product/context" | "/stats") => router.push(href)
  const saveLimit = (key: string, raw: string) => {
    if (!data.writeMode || !data.file) return
    const value = raw.trim() === "" ? null : Number(raw)
    if (value !== null && !Number.isFinite(value)) return
    void client.putSettings({ files: { [data.file.path]: data.file.version }, changes: [{ key, value }] }).then(() => data.refresh()).catch(() => {})
  }
  const editLimits = data.writeMode && Platform.OS === "web"
  const choice = (selected: boolean, label: string, onPress: () => void) => (
    <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected }} aria-pressed={selected} onPress={onPress}><Pill tone={selected ? "accent" : "neutral"}>{label}</Pill></Pressable>
  )
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView ref={scrollRef} contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3], maxWidth: 960, width: "100%", alignSelf: "center" }}>
        <Text accessibilityRole="header" style={{ ...ink, fontSize: 28, fontWeight: "700" }}>Settings</Text>
        {data.error ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{data.error}</Text> : null}

        {!data.writeMode && !data.loading ? <Text style={muted}>Read-only.</Text> : null}
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Appearance</Text>
          <Text style={muted}>Theme</Text>
          <View accessibilityLabel="Theme" style={{ flexDirection: "row", gap: theme.space[2] }}>{THEMES.map((id) => choice(preference === id, id[0]!.toUpperCase() + id.slice(1), () => setPreference(id)))}</View>
          <Text style={muted}>Density</Text>
          <View accessibilityLabel="Density" style={{ flexDirection: "row", gap: theme.space[2] }}>{DENSITY.map((id) => choice(density === id, id[0]!.toUpperCase() + id.slice(1), () => { setDensity(id); writeWebPref(DENSITY_STORAGE_KEY, id); applyWebDensity(id) }))}</View>
        </Card>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Instance</Text>
          <Text style={ink}>{active.name}</Text>
          <Pill tone={badge.tone}>{badge.label}</Pill>
        </Card>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Question routing</Text>
          <Text style={ink}>{data.routing.label}</Text>
          {data.routing.mode ? <Text style={muted}>{data.routing.mode}</Text> : null}
          {data.routing.threshold !== null ? <Text style={muted}>{`${data.routing.threshold} min`}</Text> : null}
        </Card>
        <View onLayout={trackSection("daily-limit")}>
          <Card testID="settings-daily-limit" style={parsedFocus.focus === "daily-limit" ? hi : undefined}>
            <Text style={{ ...ink, fontWeight: "700" }}>Runner & daily limit</Text>
            {editLimits ? (
              <>
                <label className="field">Sessions per day<input id="max_sessions_per_day" key={`s${data.limit.dailyLimit}`} type="number" min={0} defaultValue={data.limit.dailyLimit ?? ""} onBlur={(e) => saveLimit("runner.max_sessions_per_day", e.currentTarget.value)} /></label>
                <label className="field">Usage stop<input id="usage.stop.cost" key={`c${data.limit.cost}`} type="number" min={0} step={0.01} defaultValue={data.limit.cost ?? ""} onBlur={(e) => saveLimit("usage.stop.cost", e.currentTarget.value)} /></label>
                <Text style={muted}>{`${data.limit.startsToday} today · ${data.limit.paused ? "Paused" : "Running"}`}</Text>
              </>
            ) : (
              <>
                <Text style={ink}>{data.limit.dailyLimit === null ? "No daily limit" : `${data.limit.dailyLimit}-session cap`}</Text>
                <Text style={muted}>{`${data.limit.startsToday} started today · ${data.limit.paused ? "Paused" : "Running"}${data.limit.cost === null ? "" : ` · stop $${data.limit.cost}`}`}</Text>
              </>
            )}
          </Card>
        </View>
        <View onLayout={trackSection("fallbacks")} style={parsedFocus.focus === "fallbacks" ? hi : undefined}>
          {Platform.OS === "web" ? <FallbackSettings /> : (
            <Card>
              <Text style={{ ...ink, fontWeight: "700" }}>Model & provider fallbacks</Text>
              {data.chains.map((row) => (
                <View key={row.role} style={parsedFocus.focus === "fallbacks" && parsedFocus.role === row.role ? hi : undefined}>
                  <Text style={{ ...ink, fontWeight: "700" }}>{row.role}</Text>
                  <Text style={muted}>{row.model || "n/a"}</Text>
                  <Text style={ink}>{row.fallbacks.length ? row.fallbacks.join("\n") : "No fallbacks"}</Text>
                </View>
              ))}
            </Card>
          )}
        </View>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Attachment storage</Text>
          {data.storage ? <Text style={ink}>{`${data.storage.modeLabel}\n${data.storage.location}\n${data.storage.count} files\n${data.storage.usageText}`}</Text> : null}
        </Card>
        <Card>
          <Text style={{ ...ink, fontWeight: "700" }}>Links</Text>
          {([["Agents", "/agents"], ["Signals", "/product/signals"], ["Decisions", "/product/decisions"], ["Context", "/product/context"], ["Stats", "/stats"]] as const).map(([label, href]) => (
            <Pressable key={href} accessibilityRole="link" onPress={() => go(href)}><Text style={{ color: theme.colors.accent, fontFamily: theme.fonts.sans }}>{label}</Text></Pressable>
          ))}
        </Card>
      </ScrollView>
    </View>
  )
}
