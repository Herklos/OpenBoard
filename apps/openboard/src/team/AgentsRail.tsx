import { useEffect, useRef, type ComponentRef } from "react"
import { Modal, Platform, Pressable, ScrollView, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { mergeSafeAreaPadding } from "../native/safe-area"
import { computeHitSlop, ensureTouchTargetSize } from "../native/touch-target"
import { useTheme, useViewport } from "../theme"
import { domClass, webAttrs } from "../web-attrs"
import { PresenceAvatar } from "./PresenceAvatar"
import { byNeed, presenceTone } from "./presence"
import { useAgentsRail } from "./rail-pref"
import { avatar } from "./tokens"
import type { RailRunner, RailTeammate } from "./use-rail-agents"

export type Teammate = RailTeammate

export function AgentsToggle({ open, onPress, dot, compact = false }: {
  open: boolean
  onPress: () => void
  dot?: "ok" | "warn" | "danger" | null
  compact?: boolean
}) {
  const { theme } = useTheme()
  const c = theme.colors
  const dotColor = dot === "danger" ? c.danger : dot === "warn" ? c.warn : dot === "ok" ? c.ok : null
  const touch = Platform.OS !== "web"
  const side = ensureTouchTargetSize(compact ? 32 : 34, touch)
  const slop = touch ? computeHitSlop(compact ? 32 : 34, compact ? 32 : 34) : undefined
  return (
    <Pressable
      onPress={onPress}
      hitSlop={slop}
      testID="agents-rail-toggle"
      ref={domClass("agents-pill")}
      role="button"
      aria-label="Agents"
      aria-expanded={open}
      aria-controls="agents-rail"
      {...webAttrs({ title: open ? "Hide Agents sidebar (a)" : "Show Agents sidebar (a)" })}
      style={{
        position: "relative",
        flexDirection: "row",
        gap: 6,
        minWidth: side,
        height: side,
        paddingHorizontal: compact ? 8 : 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: open ? c.accent : c.border,
        backgroundColor: open ? c.accentSoft : "transparent",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Text aria-hidden style={{ color: open ? c.accent : c.ink2, fontSize: 14, fontWeight: "700", lineHeight: 16 }}>◎</Text>
      {!compact ? (
        <Text numberOfLines={1} style={{ color: open ? c.accent : c.ink2, fontSize: 13, fontWeight: "600", lineHeight: 16 }}>Agents</Text>
      ) : null}
      {dotColor && !open ? (
        <View style={{ position: "absolute", right: 4, top: 4, width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor, borderWidth: 1, borderColor: c.surface1 }} />
      ) : null}
    </Pressable>
  )
}



export function GlobalAgentsRail({
  seed,
  team,
  runner,
  canWrite,
  toggling,
  askOpen,
  selected,
  onOpen,
  onHub,
  onTogglePause,
}: {
  seed: string
  team: RailTeammate[]
  runner: RailRunner
  canWrite: boolean
  toggling: boolean
  askOpen: boolean
  selected?: string
  onOpen: (agent: string) => void
  onHub: () => void
  onTogglePause: () => void
}) {
  const { theme } = useTheme()
  const c = theme.colors
  const insets = useSafeAreaInsets()
  const touch = Platform.OS !== "web"
  const closeSide = ensureTouchTargetSize(28, touch)
  const linkSide = ensureTouchTargetSize(28, touch)
  const runnerSide = ensureTouchTargetSize(32, touch)
  const linkSlop = touch ? computeHitSlop(28, 28) : undefined
  const runnerSlop = touch ? computeHitSlop(32, 32) : undefined
  const viewport = useViewport()
  const rail = useAgentsRail(viewport.width, askOpen)
  const mini = rail.mode === "rail"
  const drawer = rail.mode === "drawer"
  const drawerRef = useRef<ComponentRef<typeof View>>(null)
  const closeRef = useRef(rail.closeDrawer)
  closeRef.current = rail.closeDrawer
  useEffect(() => {
    if (!drawer || Platform.OS !== "web" || typeof document === "undefined") return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const host = drawerRef.current as unknown as HTMLElement | null
    const focusables = () => host ? [...host.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [role="button"]')]
      .filter((el) => !el.hasAttribute("disabled") && el.getAttribute("aria-disabled") !== "true") : []
    focusables()[0]?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); closeRef.current(); return }
      if (e.key !== "Tab") return
      const list = focusables()
      if (!list.length) return
      const first = list[0]!, last = list[list.length - 1]!
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener("keydown", onKey)
    return () => { document.removeEventListener("keydown", onKey); opener?.focus() }
  }, [drawer])
  if (rail.mode === "hidden") return null
  const width = drawer ? Math.min(320, Math.max(240, viewport.width - 48)) : mini ? 64 : 256
  const sorted = [...team].sort((a, b) => byNeed(a.presence, b.presence))

  const pick = (agent: string) => { if (drawer) rail.closeDrawer(); onOpen(agent) }
  const openHub = () => { if (drawer) rail.closeDrawer(); onHub() }

  const body = (
    <View
      id="agents-rail"
      testID="agents-rail"
      role="complementary"
      aria-label="Agents"
      style={{
        width,
        flexShrink: 0,
        backgroundColor: c.surface1,
        borderRightWidth: 1,
        borderRightColor: c.border,
        display: "flex",
        flexDirection: "column",
        ...(drawer ? { height: "100%", shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 16 } : {}),
        ...(drawer && Platform.OS !== "web" ? mergeSafeAreaPadding(insets) : {}),
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: mini ? "center" : "space-between", paddingHorizontal: mini ? 6 : 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: c.border }}>
        <Pressable
          onPress={openHub}
          role="link"
          aria-label="Agents"
          hitSlop={linkSlop}
          style={{ minHeight: linkSide, minWidth: linkSide, justifyContent: "center" }}
        >
          <Text numberOfLines={1} style={{ color: c.ink, fontSize: 13, fontWeight: "700" }}>{mini ? "All" : "Agents"}</Text>
        </Pressable>
        {Platform.OS === "web" ? <a href="/activity" ref={domClass(mini ? "rail-activity rail-activity-mini" : "rail-activity")} onClick={() => { if (drawer) rail.closeDrawer() }}>Activity</a> : null}
        {!mini ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ color: c.ink3, fontSize: 12, fontWeight: "600" }}>{team.length}</Text>
            {drawer ? (
              <Pressable onPress={rail.closeDrawer} role="button" aria-label="Close Agents" testID="agents-rail-close" style={{ minWidth: closeSide, minHeight: closeSide, alignItems: "center", justifyContent: "center", borderRadius: 6 }}>
                <Text style={{ color: c.ink2, fontSize: 16 }}>×</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: mini ? 8 : 10, gap: 4 }}>
        {sorted.length === 0 ? (
          !mini ? <Text style={{ color: c.ink3, fontSize: 12, padding: 8 }}>No active agents.</Text> : null
        ) : sorted.map((t) => {
          const on = t.agent === selected
          const tone = presenceTone(t.presence)
          return (
            <Pressable
              key={t.agent}
              onPress={() => pick(t.agent)}
              role="link"
              aria-current={on ? "page" : undefined}
              aria-label={mini ? t.agent + ", " + t.line : undefined}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                justifyContent: mini ? "center" : "flex-start",
                gap: 10,
                padding: mini ? 6 : 8,
                borderRadius: 10,
                minHeight: 44,
                backgroundColor: on ? c.surface3 : pressed ? c.surface2 : "transparent",
              })}
            >
              <PresenceAvatar seed={seed} agent={t.agent} presence={t.presence} size={avatar.sizes.rail} on={on ? c.surface3 : c.surface1} />
              {!mini ? (
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: c.ink, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{t.agent}</Text>
                  <Text numberOfLines={2} style={{ color: tone === "danger" ? c.danger : tone === "warn" ? c.warn : c.ink3, fontSize: 12, lineHeight: 16 }}>{t.line}</Text>
                </View>
              ) : null}
            </Pressable>
          )
        })}
      </ScrollView>

      <View
        testID="agents-rail-runner"
        style={{
          borderTopWidth: 1,
          borderTopColor: c.border,
          padding: mini ? 8 : 12,
          gap: 8,
          alignItems: mini ? "center" : "stretch",
        }}
      >
        {!mini ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text numberOfLines={1} style={{ color: c.ink2, fontSize: 12, fontWeight: "600" }}>Runner slots</Text>
            <Text numberOfLines={1} style={{ color: c.ink3, fontSize: 12, fontWeight: "600" }}>{runner.busy}/{runner.max}</Text>
          </View>
        ) : (
          <Text aria-label={`Runner slots ${runner.busy} of ${runner.max}`} style={{ color: c.ink3, fontSize: 11, fontWeight: "600" }}>{runner.busy}/{runner.max}</Text>
        )}
        <Pressable
          onPress={onTogglePause}
          disabled={!canWrite || toggling}
          testID="agents-rail-pause"
          role="button"
          aria-label={runner.paused ? "Resume runner" : "Pause runner"}
          hitSlop={runnerSlop}
          style={{
            minHeight: runnerSide,
            paddingHorizontal: mini ? 6 : 12,
            paddingVertical: 6,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: c.borderStrong,
            backgroundColor: c.surface2,
            alignItems: "center",
            justifyContent: "center",
            opacity: !canWrite || toggling ? 0.5 : 1,
          }}
        >
          <Text numberOfLines={1} style={{ color: c.ink, fontSize: 12, fontWeight: "600", lineHeight: 16 }}>
            {mini ? (runner.paused ? "▶" : "❚❚") : (runner.paused ? "Resume runner" : "Pause runner")}
          </Text>
        </Pressable>
      </View>
    </View>
  )

  if (drawer) {
    const overlay = (
      <View ref={drawerRef} role="dialog" aria-modal={true} aria-label="Agents" style={{ position: Platform.OS === "web" ? ("fixed" as unknown as "absolute") : "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 55, flexDirection: "row" }}>
        {body}
        <Pressable aria-label="Close agents sidebar" onPress={rail.closeDrawer} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.48)" }} />
      </View>
    )
    return Platform.OS === "web" ? overlay : <Modal transparent visible animationType="fade" onRequestClose={rail.closeDrawer}>{overlay}</Modal>
  }
  return body
}
