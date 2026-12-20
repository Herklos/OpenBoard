import { useEffect, useState, type ReactNode } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { useRouter, usePathname } from "expo-router"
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
    void subscribeLive({
      baseUrl: active.baseUrl,
      token,
      signal: ctrl.signal,
      onEvent: (event) => {
        if (event.type !== "reset" || !live) return
        setOn(true)
        void client.getHealth().finally(() => {
          if (live) setTimeout(() => setOn(false), 50)
        })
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
  const badge = statusBadge(status)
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

  const tabRow = (phoneBar: boolean) => (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center", gap: phoneBar ? 0 : theme.space[1], flexWrap: phoneBar ? "nowrap" : "wrap" }}>
      {items.map((item) => {
        const selected = item.key === tab
        return (
          <Pressable
            key={item.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            aria-selected={selected}
            accessibilityLabel={item.label}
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
              {item.label}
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
          <View style={{ flex: 1, alignItems: "flex-end" }}>{statusPill}</View>
        ) : (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space[2], flexShrink: 1 }}>
              <Text numberOfLines={1} style={{ color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }}>
                {active.name}
              </Text>
              {statusPill}
            </View>
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: theme.space[2] }}>
              {tabRow(false)}
              <Pressable accessibilityRole="link" accessibilityLabel="Product" onPress={() => router.push("/product/signals")} style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2] }}>
                <Text style={{ color: tab === null && pathname.includes("/product") ? theme.colors.accent : theme.colors.ink2, fontFamily: theme.fonts.sans, fontWeight: "600" }}>Product</Text>
              </Pressable>
            </View>
          </>
        )}
      </View>
      <View style={{ flex: 1 }}><RestartStrip />{children}</View>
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
