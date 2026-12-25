import { useEffect, useLayoutEffect, useState, type ReactNode } from "react"
import { Platform, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native"
import { domClass } from "../../web-attrs"
import { useRouter, usePathname } from "expo-router"
import { bindNewOpen, NewCardDialog } from "./NewCardDialog"
import { Orchestrator } from "./Orchestrator"
import { SearchDialog } from "./SearchDialog"
import { useShellMeta } from "./shell-meta"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { recoveryRestarting, subscribeRecovery } from "../../instances/recovery"
import { useInstances } from "../../instances/context"
import { canDecide } from "../../instances/store"
import { AddInstanceDialog } from "../../instances/AddInstanceDialog"
import { InstanceBanner } from "../ui/feedback/InstanceBanner"
import { InstanceSwitcher } from "../../instances/InstanceSwitcher"
import { AgentsToggle, GlobalAgentsRail } from "../../team/AgentsRail"
import { useAgentsRail } from "../../team/rail-pref"
import { useRailAgents } from "../../team/use-rail-agents"
import { triggerHaptic } from "../../native/haptics"
import { useNotificationPolling } from "../../notifications"
import { useTheme, useViewport } from "../../theme"
import { Dialog } from "../ui"
import { getNavItems, resolveActiveTab, type NavItem } from "./nav"
import { hidesContent } from "./content-gate"

type ShellPanel = "" | "search" | "new" | "help" | "orchestrator"

function RestartStrip() {
  const [on, setOn] = useState(recoveryRestarting)
  useLayoutEffect(() => subscribeRecovery(() => setOn(recoveryRestarting())), [])
  if (!on) return null
  return <Text testID="restart" accessibilityRole="alert">Server restarted. Reloading…</Text>
}

function GhostBtn(props: { label: string; "aria-label"?: string; onPress: () => void; testID?: string; disabled?: boolean; color?: string; weight?: TextStyle["fontWeight"]; role?: "button" | "link"; iconOnly?: boolean }) {
  const { theme } = useTheme()
  return (
    <Pressable accessibilityRole={props.role ?? "button"} accessibilityLabel={props["aria-label"] ?? props.label}
      accessibilityState={props.disabled != null ? { disabled: props.disabled } : undefined}
      disabled={props.disabled} testID={props.testID} onPress={props.onPress}
      style={{ minHeight: theme.layout.controlHTouch, minWidth: theme.layout.controlHTouch, justifyContent: "center", alignItems: "center", paddingHorizontal: theme.space[2], borderRadius: theme.radius.control, opacity: props.disabled ? 0.45 : undefined }}>
      <Text style={{ color: props.color ?? theme.colors.ink, fontWeight: props.weight ?? "600", fontSize: theme.typography.row.fontSize }}>{props.label}</Text>
    </Pressable>
  )
}

function Divider() {
  const { theme } = useTheme()
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 1, alignSelf: "stretch", marginVertical: 10, backgroundColor: theme.colors.border }} />
}

export function AppShell({ children }: { children: ReactNode }) {
  const { theme } = useTheme()
  const viewport = useViewport()
  const insets = useSafeAreaInsets()
  const pathname = usePathname()
  const router = useRouter()
  const { status , generation } = useInstances()
  const { needs, write } = useShellMeta()
  useNotificationPolling()
  const [panel, setPanel] = useState<ShellPanel>("")
  const [hydrated, setHydrated] = useState(false)
  const rail = useAgentsRail(viewport.width, panel === "orchestrator")
  const railData = useRailAgents()
  useLayoutEffect(() => { setHydrated(true) }, [])
  useEffect(() => bindNewOpen(() => setPanel("new")), [])
  const tab = resolveActiveTab(pathname)
  const items = getNavItems(viewport.navMode, Platform.OS)
  const phone = viewport.navMode === "tabs"
  const go = (href: NavItem["href"]) => { void triggerHaptic("selection"); router.replace(href) }
  const touch = theme.layout.controlHTouch
  const { colors, space, radius, layout } = theme
  const row = theme.typography.row
  const brand = (
    <Pressable accessibilityRole="button" accessibilityLabel="OpenBoard" onPress={() => go("/board")} style={{ minHeight: touch, flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 6 }}>
      <View style={{ width: 18, height: 18, borderRadius: 5, backgroundColor: colors.ink }} />
      {phone ? null : <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 20, fontWeight: "600" }}>OpenBoard</Text>}
    </Pressable>
  )
  const newBtn = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="New"
      accessibilityState={{ disabled: !write }}
      disabled={!write}
      testID="new"
      onPress={() => { if (write) setPanel("new") }}
      style={{ minHeight: touch, minWidth: touch, paddingHorizontal: phone ? 0 : space[3], alignItems: "center", justifyContent: "center", borderRadius: radius.control, backgroundColor: colors.accent, opacity: write ? 1 : 0.45 }}
    >
      <Text style={{ color: colors.accentInk, fontWeight: "700" }}>{phone ? "+" : "+ New"}</Text>
    </Pressable>
  )
  const tools = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      <GhostBtn label="Search" onPress={() => setPanel("search")} />
      {!phone ? <GhostBtn label="Ask" aria-label="Ask the orchestrator" onPress={() => setPanel("orchestrator")} /> : null}
      <AgentsToggle open={rail.open} onPress={rail.toggle} dot={railData.dot} compact={phone} />
      {newBtn}
    </View>
  )
  const tabRow = (phoneBar: boolean) => (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center", gap: phoneBar ? 0 : space[1], flexWrap: phoneBar ? "nowrap" : "wrap", ...(phoneBar ? { flex: 1 } : {}) }}>
      {items.map((item) => {
        const selected = item.key === tab
        const label = item.key === "needs" && needs > 0 ? `${item.label} ${needs}` : item.label
        const pad = phoneBar ? space[1] : space[3]
        const box: ViewStyle = { flex: phoneBar ? 1 : undefined, minHeight: touch, minWidth: phoneBar ? 0 : touch, paddingHorizontal: pad, alignItems: "center", justifyContent: "center", borderRadius: radius.control, backgroundColor: selected ? colors.accentSoft : colors.bg }
        return (
          <Pressable key={item.key} accessibilityRole="tab" accessibilityState={{ selected }} aria-selected={selected} accessibilityLabel={label} onPress={() => go(item.href)} style={box}>
            <Text style={{ textAlign: "center", color: selected ? colors.accent : colors.ink2, fontSize: row.fontSize, lineHeight: row.lineHeight, fontWeight: selected ? "700" : "500" }}>{label}</Text>
          </Pressable>
        )
      })}
      {phoneBar ? (
        <Pressable accessibilityRole="tab" accessibilityLabel="Ask the orchestrator" accessibilityState={{ selected: panel === "orchestrator" }} onPress={() => setPanel("orchestrator")} style={{ flex: 1, minHeight: touch, alignItems: "center", justifyContent: "center", borderRadius: radius.control, backgroundColor: panel === "orchestrator" ? colors.accentSoft : colors.bg }}>
          <Text style={{ color: panel === "orchestrator" ? colors.accent : colors.ink2, fontSize: row.fontSize, fontWeight: "500" }}>Ask</Text>
        </Pressable>
      ) : null}
    </View>
  )
  const barStyle: ViewStyle = { paddingTop: insets.top, paddingLeft: Math.max(insets.left, phone ? space[2] : layout.pagePadX), paddingRight: Math.max(insets.right, phone ? space[2] : layout.pagePadX), minHeight: layout.barH + insets.top, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface1, flexDirection: "row", flexWrap: phone ? "wrap" : "nowrap", alignItems: "center", rowGap: space[1], columnGap: phone ? space[2] : space[3] }
  const endRow: ViewStyle = { flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: "row", flexWrap: phone ? "wrap" : "nowrap", alignItems: "center", justifyContent: "flex-end", gap: phone ? space[1] : space[2] }
  const productOn = tab === null && pathname.includes("/product")
  return (
    <View testID={hydrated ? "app-shell" : undefined} ref={domClass("shell")} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={barStyle}>
        {brand}
        <Divider />
        {phone ? <View style={endRow}>{tools}<GhostBtn label="Activity" role="link" testID="util-activity" color={tab === "activity" ? colors.accent : colors.ink2} onPress={() => router.replace("/activity")} /><Divider /><GhostBtn label="Settings" role="link" testID="util-settings" color={tab === "settings" ? colors.accent : colors.ink2} onPress={() => router.replace("/settings")} /><InstanceSwitcher compact iconOnly /></View> : (
          <>
            <InstanceSwitcher />
            <Divider />
            {tabRow(false)}
            <View style={endRow}>
              {tools}
              <GhostBtn label="Home" role="link" color={pathname.includes("/home") ? colors.accent : colors.ink2} onPress={() => router.push("/home")} />
              <GhostBtn label="Product" role="link" color={productOn ? colors.accent : colors.ink2} onPress={() => router.push("/product/signals")} />
              <GhostBtn label="Activity" role="link" color={tab === "activity" ? colors.accent : colors.ink2} onPress={() => router.replace("/activity")} />
              <Divider />
              <GhostBtn label="Settings" role="link" testID="util-settings" color={tab === "settings" ? colors.accent : colors.ink2} onPress={() => router.replace("/settings")} />
            </View>
          </>
        )}
      </View>
      <InstanceBanner />
      <View style={{ flex: 1, flexDirection: "row", paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: phone ? 0 : insets.bottom }}><GlobalAgentsRail seed={railData.seed} team={railData.team} runner={railData.runner} canWrite={write && canDecide(status)} toggling={railData.toggling} askOpen={panel === "orchestrator"} onOpen={(agent) => router.push({ pathname: "/agents", params: { agent } })} onHub={() => router.replace("/agents")} onTogglePause={() => { void railData.togglePause() }} /><View style={{ flex: 1 }}>{hidesContent(status, pathname) ? null : <><RestartStrip />{children}</>}</View></View>
      <Dialog open={panel === "help"} onClose={() => setPanel("")} title="Keyboard shortcuts" testID="help">
        <Text>Shortcuts work everywhere except ⌘K, ⌘J and Esc.</Text>
      </Dialog>
      <SearchDialog key={generation} open={panel === "search"} onClose={() => setPanel("")} />
      <NewCardDialog key={generation} open={panel === "new"} onClose={() => setPanel("")} />
      <Orchestrator key={generation} open={panel === "orchestrator"} onClose={() => setPanel("")} />
      <AddInstanceDialog />
      {phone ? <View style={{ paddingBottom: Math.max(insets.bottom, space[2]), paddingTop: space[1], paddingLeft: Math.max(insets.left, space[2]), paddingRight: Math.max(insets.right, space[2]), borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface1 }}>{tabRow(true)}</View> : null}
    </View>
  )
}
