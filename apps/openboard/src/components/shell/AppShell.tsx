import { useEffect, useState, type ReactNode } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { useRouter, usePathname } from "expo-router"
import { NewCardDialog } from "./NewCardDialog"
import { SearchDialog } from "./SearchDialog"
import { useShellMeta } from "./shell-meta"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { subscribeLive } from "@openboard/api"
import { useInstances } from "../../instances/context"
import { statusBadge } from "../../instances/store"
import { useTheme, useViewport } from "../../theme"
import { Pill } from "../ui"
import { getNavItems, resolveActiveTab, type NavItem } from "./nav"

function RestartStrip() {
  const { theme } = useTheme()
  const { token, active, client } = useInstances()
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!token) return
    const ctrl = new AbortController()
    let live = true
    let generation = 0
    void subscribeLive({
      baseUrl: active.baseUrl,
      token,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type !== "reset" || !live) return
        const ticket = ++generation
        setOn(true)
        const refresh = () => {
          client.getHealth()
            .then(() => client.getSnapshot())
            .then(() => { if (live && ticket === generation) setOn(false) })
            .catch(() => {
              if (!live || ticket !== generation) return
              setTimeout(() => { if (live && ticket === generation) refresh() }, 400)
            })
        }
        refresh()
      },
    })
    return () => {
      live = false
      ctrl.abort()
    }
  }, [active.baseUrl, client, token])
  if (!on) return null
  return (
    <Text testID="restart" accessibilityRole="alert" style={{ color: theme.colors.ink, backgroundColor: theme.colors.infoSoft, fontFamily: theme.fonts.sans, padding: theme.space[3] }}>
      Server restarted. openboard was restarted. Reloading data…
    </Text>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const { theme } = useTheme()
  const viewport = useViewport()
  const insets = useSafeAreaInsets()
  const pathname = usePathname()
  const router = useRouter()
  const { active, status } = useInstances()
  const { needs, write } = useShellMeta()
  const [panel, setPanel] = useState<"" | "search" | "new">("")
  const badge = statusBadge(status)
  useEffect(() => {
    if (Platform.OS !== "web") return
    const node = document.querySelector("[data-testid='new']")
    if (node) node.setAttribute("title", write ? "New" : "Read-only")
  }, [write])
  useEffect(() => {
    if (Platform.OS !== "web") return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const typing = Boolean(target?.closest("input, textarea, [contenteditable='true']"))
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setPanel("search")
        return
      }
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === "/") {
        event.preventDefault()
        setPanel("search")
      } else if (event.key === "n" || event.key === "N") {
        event.preventDefault()
        if (write) setPanel("new")
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [write])
  const tab = resolveActiveTab(pathname)
  const items = getNavItems(viewport.navMode, Platform.OS)
  const phone = viewport.navMode === "tabs"

  const go = (href: NavItem["href"]) => router.replace(href)

  const brand = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="OpenBoard"
      onPress={() => go("/board")}
      style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center" }}
    >
      <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontSize: theme.typography.card.fontSize, lineHeight: theme.typography.card.lineHeight, fontWeight: "700" }}>
        OpenBoard
      </Text>
    </Pressable>
  )

  const statusPill = <Pill tone={badge.tone}>{`${badge.glyph} ${badge.label}`}</Pill>
  const tools = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[1] }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Search" onPress={() => setPanel("search")} style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2] }}>
        <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontWeight: "600" }}>Search</Text>
      </Pressable>
      {Platform.OS === "web" ? (
        <button type="button" data-testid="new" title={write ? "New" : "Read-only"} disabled={!write} onClick={() => { if (write) setPanel("new") }} style={{ minHeight: theme.layout.controlHTouch, paddingLeft: theme.space[2], paddingRight: theme.space[2], opacity: write ? 1 : 0.45, background: "transparent", border: 0, color: theme.colors.ink, fontWeight: 600 }}>New</button>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="New" accessibilityState={{ disabled: !write }} disabled={!write} testID="new" onPress={() => { if (write) setPanel("new") }} style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2], opacity: write ? 1 : 0.45 }}>
          <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontWeight: "600" }}>New</Text>
        </Pressable>
      )}
    </View>
  )

  const tabRow = (phoneBar: boolean) => (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center", gap: phoneBar ? 0 : theme.space[1], flexWrap: phoneBar ? "nowrap" : "wrap" }}>
      {items.map((item) => {
        const selected = item.key === tab
        const label = item.key === "needs" && needs > 0 ? `${item.label} ${needs}` : item.label
        return (
          <Pressable
            key={item.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            aria-selected={selected}
            accessibilityLabel={label}
            onPress={() => go(item.href)}
            style={{
              flex: phoneBar ? 1 : undefined,
              minHeight: theme.layout.controlHTouch,
              minWidth: phoneBar ? 0 : theme.layout.controlHTouch,
              paddingHorizontal: phoneBar ? theme.space[1] : theme.space[3],
              alignItems: "center",
              justifyContent: "center",
              borderRadius: theme.radius.control,
              backgroundColor: selected ? theme.colors.accentSoft : theme.colors.bg,
            }}
          >
            <Text style={{ textAlign: "center", color: selected ? theme.colors.accent : theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.row.fontSize, lineHeight: theme.typography.row.lineHeight, fontWeight: selected ? "700" : "500" }}>
              {label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )

  return (
    <View testID="app-shell" style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <View
        style={{
          paddingTop: insets.top,
          paddingHorizontal: phone ? theme.space[4] : theme.layout.pagePadX,
          minHeight: theme.layout.barH + insets.top,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          flexDirection: "row",
          alignItems: "center",
          gap: theme.space[3],
        }}
      >
        {brand}
        {phone ? (
          <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: theme.space[1] }}>{tools}{statusPill}</View>
        ) : (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], flexShrink: 1 }}>
              <Text numberOfLines={1} style={{ color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }}>
                {active.name}
              </Text>
              {statusPill}
            </View>
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: theme.space[2] }}>
              {tools}
              {tabRow(false)}
              <Pressable accessibilityRole="link" accessibilityLabel="Product" onPress={() => router.push("/product/signals")} style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2] }}>
                <Text style={{ color: tab === null && pathname.includes("/product") ? theme.colors.accent : theme.colors.ink2, fontFamily: theme.fonts.sans, fontWeight: "600" }}>Product</Text>
              </Pressable>
            </View>
          </>
        )}
      </View>
      <View style={{ flex: 1 }}><RestartStrip />{children}</View>
      <SearchDialog open={panel === "search"} onClose={() => setPanel("")} />
      <NewCardDialog open={panel === "new"} onClose={() => setPanel("")} />
      {phone ? (
        <View
          style={{
            paddingBottom: Math.max(insets.bottom, theme.space[2]),
            paddingTop: theme.space[1],
            paddingHorizontal: theme.space[2],
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          {tabRow(true)}
        </View>
      ) : null}
    </View>
  )
}
