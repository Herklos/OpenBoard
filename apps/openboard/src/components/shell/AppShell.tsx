import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Platform, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native"
import { domClass, webAttrs } from "../../web-attrs"
import { useRouter, usePathname } from "expo-router"
import { bindNewOpen, NewCardDialog } from "./NewCardDialog"
import { Orchestrator } from "./Orchestrator"
import { SearchDialog } from "./SearchDialog"
import { useShellMeta } from "./shell-meta"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { StallBanner } from "../../fallback"
import { recoveryRestarting, subscribeRecovery } from "../../instances/recovery"
import { useInstances } from "../../instances/context"
import { statusBadge } from "../../instances/store"
import { useTheme, useViewport } from "../../theme"
import { Dialog, Pill } from "../ui"
import { getNavItems, resolveActiveTab, type NavItem } from "./nav"

type ShellPanel = "" | "search" | "new" | "help" | "orchestrator"
type ShellKeys = {
  setPanel: (panel: ShellPanel | ((value: ShellPanel) => ShellPanel)) => void
  panel: () => ShellPanel
  write: () => boolean
  live: boolean
}

const shellKeys: ShellKeys = {
  setPanel: () => {},
  panel: () => "",
  write: () => false,
  live: false,
}
let queuedPanel: ShellPanel | null = null
const web = Platform.OS === "web"

function openPanel(panel: ShellPanel | ((value: ShellPanel) => ShellPanel)) {
  if (!shellKeys.live) {
    queuedPanel = typeof panel === "function" ? panel(queuedPanel ?? "") : panel
    return
  }
  shellKeys.setPanel(panel)
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", (event) => {
    const target = event.target instanceof Element ? event.target : null
    const typing = Boolean(target?.closest("input, textarea, [contenteditable='true']"))
    const mod = event.metaKey || event.ctrlKey
    if (mod && event.key.toLowerCase() === "k") { event.preventDefault(); openPanel("search"); return }
    if (mod && event.key.toLowerCase() === "j") { event.preventDefault(); event.stopPropagation(); openPanel("orchestrator"); return }
    if (!typing && !mod && !event.altKey && event.key === "?" && !window.matchMedia("(pointer: coarse)").matches) {
      event.preventDefault()
      openPanel((value) => value === "help" ? "" : "help")
      return
    }
    if (event.key === "Escape") {
      if (document.querySelector("[data-lb-next]")) return
      const searchInput = document.querySelector("[data-search] input") as HTMLInputElement | null
      const panel = shellKeys.live ? shellKeys.panel() : (queuedPanel ?? "")
      if (panel === "search" && searchInput?.value) return
      if (panel) openPanel("")
      return
    }
    if (typing || mod || event.altKey) return
    if (event.key === "/") { event.preventDefault(); openPanel("search") }
    else if (event.key === "n" || event.key === "N") { event.preventDefault(); if (shellKeys.write()) openPanel("new") }
  }, true)
}

function RestartStrip() {
  const { theme } = useTheme()
  const [on, setOn] = useState(recoveryRestarting)
  useLayoutEffect(() => subscribeRecovery(() => setOn(recoveryRestarting())), [])
  if (!on) return null
  return (
    <Text testID="restart" accessibilityRole="alert" style={{ color: theme.colors.ink, backgroundColor: theme.colors.infoSoft, fontFamily: theme.fonts.sans, padding: theme.space[3] }}>
      Server restarted. openboard was restarted. Reloading data…
    </Text>
  )
}

function GhostBtn(props: {
  label: string
  "aria-label"?: string
  onPress: () => void
  "data-slot"?: string
  testID?: string
  title?: string
  disabled?: boolean
  className?: string
  pad?: boolean
  color?: string
  weight?: TextStyle["fontWeight"]
  role?: "button" | "link"
}) {
  const { theme } = useTheme()
  const aria = props["aria-label"] ?? props.label
  const color = props.color ?? theme.colors.ink
  const pad = props.pad ? theme.space[2] : undefined
  const slot = props["data-slot"]
  if (web) {
    const btn = (
      <button
        type="button"
        aria-label={aria}
        data-testid={props.testID}
        title={props.title}
        disabled={props.disabled}
        className={props.className}
        onClick={props.onPress}
        style={{
          minHeight: theme.layout.controlHTouch,
          background: "transparent",
          border: 0,
          color,
          fontWeight: props.weight === "700" ? 700 : 600,
          paddingLeft: pad,
          paddingRight: pad,
          opacity: props.disabled ? 0.45 : undefined,
        }}
      >
        {props.label}
      </button>
    )
    return slot ? <span data-slot={slot}>{btn}</span> : btn
  }
  return (
    <Pressable
      accessibilityRole={props.role ?? "button"}
      accessibilityLabel={aria}
      accessibilityState={props.disabled != null ? { disabled: props.disabled } : undefined}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2], opacity: props.disabled ? 0.45 : undefined }}
    >
      <Text style={{ color, fontFamily: theme.fonts.sans, fontWeight: props.weight ?? "600" }}>{props.label}</Text>
    </Pressable>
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
  const [panel, setPanel] = useState<ShellPanel>("")
  const [more, setMore] = useState(false)
  const [hydrated, setHydrated] = useState(false)
  const panelRef = useRef(panel)
  const writeRef = useRef(write)
  panelRef.current = panel
  writeRef.current = write
  shellKeys.setPanel = setPanel
  shellKeys.panel = () => panelRef.current
  shellKeys.write = () => writeRef.current
  shellKeys.live = true
  useLayoutEffect(() => {
    setHydrated(true)
    if (queuedPanel !== null) {
      const next = queuedPanel
      queuedPanel = null
      setPanel(next)
    }
    return () => {
      shellKeys.live = false
      shellKeys.setPanel = () => {}
      shellKeys.panel = () => ""
      shellKeys.write = () => false
    }
  }, [])
  useLayoutEffect(() => {
    if (!web || typeof document === "undefined" || document.querySelector('link[href="/app.css"]')) return
    const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "/app.css"; document.head.appendChild(link)
  }, [])
  useEffect(() => bindNewOpen(() => setPanel("new")), [])
  const badge = statusBadge(status)
  useEffect(() => {
    if (!web) return
    const node = document.querySelector("[data-testid='new']")
    if (node) node.setAttribute("title", write ? "New" : "Read-only")
  }, [write])
  const tab = resolveActiveTab(pathname)
  const items = getNavItems(viewport.navMode, Platform.OS)
  const phone = viewport.navMode === "tabs"
  useLayoutEffect(() => {
    if (!web || typeof document === "undefined") return
    const shell = document.querySelector(".shell")
    if (shell instanceof HTMLElement) shell.style.backgroundColor = theme.colors.bg
    const bar = shell?.firstElementChild
    if (bar instanceof HTMLElement) {
      bar.style.backgroundColor = theme.colors.surface1
      bar.style.borderBottomColor = theme.colors.border
    }
  }, [theme.colors.bg, theme.colors.surface1, theme.colors.border, theme.scheme, phone])

  const go = (href: NavItem["href"]) => router.replace(href)
  const touch = theme.layout.controlHTouch
  const row = theme.typography.row
  const card = theme.typography.card
  const meta = theme.typography.meta
  const { colors, fonts, space, radius, layout } = theme

  const brand = web ? (
    <button type="button" className="brand" aria-label="OpenBoard" onClick={() => go("/board")} style={{ minHeight: touch, background: "transparent", border: 0, color: colors.ink, fontFamily: fonts.sans, fontSize: card.fontSize, lineHeight: `${card.lineHeight}px`, fontWeight: 700, padding: 0, cursor: "pointer" }}>
      OpenBoard
    </button>
  ) : (
    <Pressable accessibilityRole="button" accessibilityLabel="OpenBoard" onPress={() => go("/board")} style={{ minHeight: touch, justifyContent: "center" }}>
      <Text style={{ color: colors.ink, fontFamily: fonts.sans, fontSize: card.fontSize, lineHeight: card.lineHeight, fontWeight: "700" }}>OpenBoard</Text>
    </Pressable>
  )

  const statusPill = <Pill tone={badge.tone}>{`${badge.glyph} ${badge.label}`}</Pill>
  const tools = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      <GhostBtn label="Search" data-slot="search" onPress={() => setPanel("search")} />
      <GhostBtn label="New" data-slot="new" testID="new" title={write ? "New" : "Read-only"} disabled={!write} pad onPress={() => { if (write) setPanel("new") }} />
      <GhostBtn label="Ask" aria-label="Ask the orchestrator" data-slot="orchestrator" className="ask-bar" onPress={() => setPanel("orchestrator")} />
    </View>
  )

  const tabRow = (phoneBar: boolean) => (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center", gap: phoneBar ? 0 : space[1], flexWrap: phoneBar ? "nowrap" : "wrap" }}>
      {items.map((item) => {
        const selected = item.key === tab
        const label = item.key === "needs" && needs > 0 ? `${item.label} ${needs}` : item.label
        const pad = phoneBar ? space[1] : space[3]
        const box: ViewStyle = {
          flex: phoneBar ? 1 : undefined,
          minHeight: touch,
          minWidth: phoneBar ? 0 : touch,
          paddingHorizontal: pad,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: radius.control,
          backgroundColor: selected ? colors.accentSoft : colors.bg,
        }
        const ink = selected ? colors.accent : colors.ink2
        if (web) {
          return (
            <button key={item.key} type="button" role="tab" aria-selected={selected} aria-label={label} onClick={() => go(item.href)} style={{ ...box, paddingLeft: pad, paddingRight: pad, color: ink, fontFamily: fonts.sans, fontSize: row.fontSize, lineHeight: `${row.lineHeight}px`, fontWeight: selected ? 700 : 500, border: 0, textAlign: "center", cursor: "pointer", display: "flex" } as object}>
              {label}
            </button>
          )
        }
        return (
          <Pressable key={item.key} accessibilityRole="tab" accessibilityState={{ selected }} aria-selected={selected} accessibilityLabel={label} onPress={() => go(item.href)} style={box}>
            <Text style={{ textAlign: "center", color: ink, fontFamily: fonts.sans, fontSize: row.fontSize, lineHeight: row.lineHeight, fontWeight: selected ? "700" : "500" }}>{label}</Text>
          </Pressable>
        )
      })}
    </View>
  )

  const barStyle: ViewStyle = {
    paddingTop: insets.top,
    paddingHorizontal: phone ? space[4] : layout.pagePadX,
    minHeight: layout.barH + insets.top,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface1,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
  }
  const endRow: ViewStyle = { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: phone ? space[1] : space[2] }
  const productOn = tab === null && pathname.includes("/product")
  const barInner = (
    <>
      {brand}
      {phone ? (
        <View style={endRow}>{tools}{statusPill}</View>
      ) : (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], flexShrink: 1 }}>
            {web ? (
              <span style={{ color: colors.ink2, fontFamily: fonts.sans, fontSize: meta.fontSize, lineHeight: `${meta.lineHeight}px`, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{active.name}</span>
            ) : (
              <Text numberOfLines={1} style={{ color: colors.ink2, fontFamily: fonts.sans, fontSize: meta.fontSize, lineHeight: meta.lineHeight }}>{active.name}</Text>
            )}
            {statusPill}
          </View>
          <View style={endRow}>
            {tools}
            {tabRow(false)}
            <GhostBtn label="Product" role="link" color={productOn ? colors.accent : colors.ink2} pad onPress={() => router.push("/product/signals")} />
          </View>
        </>
      )}
    </>
  )
  const fillCol = { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" } as const
  const chrome = (
    <>
      {web ? <header className="shell" style={barStyle as object}>{barInner}</header> : <View style={barStyle}>{barInner}</View>}
      {web ? <main className="screen" data-dim="false" style={fillCol}><RestartStrip /><StallBanner /><div style={fillCol}>{children}</div></main> : <View style={{ flex: 1 }}><RestartStrip />{children}</View>}
      <Dialog open={panel === "help"} onClose={() => setPanel("")} title="Keyboard shortcuts" testID="help" className="dialog" asSheet={false}>
        <div {...webAttrs({ className: "shortcuts" })}>
          <h3>Anywhere</h3><dl><dt>New card</dt><dd>n</dd><dt>Search</dt><dd>⌘ K or /</dd><dt>Orchestrator</dt><dd>⌘ J</dd></dl>
          <h3>Lists</h3><dl><dt>Next / previous</dt><dd>j k</dd><dt>Leave the list</dt><dd>Esc</dd></dl>
          <h3>Dialogs and drawers</h3><dl><dt>Submit</dt><dd>Enter</dd><dt>Next field</dt><dd>Tab</dd></dl>
        </div>
        <p>Shortcuts work everywhere except ⌘K, ⌘J and Esc.</p>
      </Dialog>
      <SearchDialog open={panel === "search"} onClose={() => setPanel("")} />
      <NewCardDialog open={panel === "new"} onClose={() => setPanel("")} />
      <Orchestrator open={panel === "orchestrator"} onClose={() => setPanel("")} />
      {phone ? (web ? (
        <nav className="bottom" data-bottom aria-label="Primary" style={{ paddingBottom: Math.max(insets.bottom, space[2]), paddingTop: space[1], paddingLeft: space[2], paddingRight: space[2], borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: colors.border, backgroundColor: colors.surface1 }}>
          {tabRow(true)}
          <button type="button" aria-label="More" onClick={() => setMore((value) => !value)}>More</button>
          {more ? <div role="menu">{(["Activity", "Stats", "Settings"] as const).map((label) => <button key={label} type="button" role="menuitemradio" onClick={() => { setMore(false); router.push(label === "Activity" ? "/activity" : label === "Stats" ? "/stats" : "/settings") }}>{label}</button>)}</div> : null}
        </nav>
      ) : (
        <View style={{ paddingBottom: Math.max(insets.bottom, space[2]), paddingTop: space[1], paddingHorizontal: space[2], borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface1 }}>{tabRow(true)}</View>
      )) : null}
    </>
  )
  if (web) {
    return <div {...(hydrated ? { "data-testid": "app-shell" } : {})} className="shell" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: "100%", backgroundColor: colors.bg }}>{chrome}</div>
  }
  return <View testID={hydrated ? "app-shell" : undefined} ref={domClass("shell")} style={{ flex: 1, backgroundColor: colors.bg }}>{chrome}</View>
}
