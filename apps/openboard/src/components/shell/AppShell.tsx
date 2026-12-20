import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { domClass, webAttrs } from "../../web-attrs"
import { useRouter, usePathname } from "expo-router"
import { bindNewOpen, NewCardDialog } from "./NewCardDialog"
import { Orchestrator } from "./Orchestrator"
import { SearchDialog } from "./SearchDialog"
import { useShellMeta } from "./shell-meta"
import { useSafeAreaInsets } from "react-native-safe-area-context"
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
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault()
      openPanel("search")
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j") {
      event.preventDefault()
      event.stopPropagation()
      openPanel("orchestrator")
      return
    }
    const coarse = window.matchMedia("(pointer: coarse)").matches
    if (!typing && !event.metaKey && !event.ctrlKey && !event.altKey && event.key === "?" && !coarse) {
      event.preventDefault()
      openPanel((value) => value === "help" ? "" : "help")
      return
    }
    if (event.key === "Escape") {
      if (document.querySelector("[data-lb-next]")) return
      const searchInput = document.querySelector("[data-search] input") as HTMLInputElement | null
      const panel = shellKeys.live ? shellKeys.panel() : (queuedPanel ?? "")
      if (panel === "search" && searchInput?.value) return
      if (panel === "help" || panel === "search" || panel === "new" || panel === "orchestrator") openPanel("")
      return
    }
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === "/") {
      event.preventDefault()
      openPanel("search")
    } else if (event.key === "n" || event.key === "N") {
      event.preventDefault()
      if (shellKeys.write()) openPanel("new")
    }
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
  // Gate app-shell on hydration so SSR HTML cannot satisfy readiness before shortcuts bind.
  const [hydrated, setHydrated] = useState(false)
  const panelRef = useRef(panel)
  const writeRef = useRef(write)
  panelRef.current = panel
  writeRef.current = write
  // Bind during render so shortcuts work as soon as the shell hydrates.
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
    if (Platform.OS !== "web" || typeof document === "undefined" || document.querySelector('link[href="/app.css"]')) return
    const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "/app.css"; document.head.appendChild(link)
  }, [])
  useEffect(() => bindNewOpen(() => setPanel("new")), [])
  const badge = statusBadge(status)
  useEffect(() => {
    if (Platform.OS !== "web") return
    const node = document.querySelector("[data-testid='new']")
    if (node) node.setAttribute("title", write ? "New" : "Read-only")
  }, [write])
  const tab = resolveActiveTab(pathname)
  const items = getNavItems(viewport.navMode, Platform.OS)
  const phone = viewport.navMode === "tabs"
  // RNW can leave shell chrome on a stale background after a scheme flip; paint from the live theme.
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return
    const shell = document.querySelector(".shell")
    if (shell instanceof HTMLElement) shell.style.backgroundColor = theme.colors.bg
    const bar = shell?.firstElementChild
    if (bar instanceof HTMLElement) {
      bar.style.backgroundColor = theme.colors.surface1
      bar.style.borderBottomColor = theme.colors.border
    }
  }, [theme.colors.bg, theme.colors.surface1, theme.colors.border, theme.scheme, phone])

  const go = (href: NavItem["href"]) => router.replace(href)

  // Native HTML on web: RNW Text can keep a stale ink color across scheme flips.
  const brand = Platform.OS === "web" ? (
    <button
      type="button"
      aria-label="OpenBoard"
      onClick={() => go("/board")}
      style={{
        minHeight: theme.layout.controlHTouch,
        background: "transparent",
        border: 0,
        color: theme.colors.ink,
        fontFamily: theme.fonts.sans,
        fontSize: theme.typography.card.fontSize,
        lineHeight: `${theme.typography.card.lineHeight}px`,
        fontWeight: 700,
        padding: 0,
        cursor: "pointer",
      }}
    >
      OpenBoard
    </button>
  ) : (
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
      {Platform.OS === "web" ? (
        <span data-slot="search"><button type="button" aria-label="Search" onClick={() => setPanel("search")} style={{ minHeight: theme.layout.controlHTouch, background: "transparent", border: 0, color: theme.colors.ink, fontWeight: 600 }}>Search</button></span>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="Search" onPress={() => setPanel("search")} style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2] }}>
          <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontWeight: "600" }}>Search</Text>
        </Pressable>
      )}
      {Platform.OS === "web" ? (
        <span data-slot="new"><button type="button" data-testid="new" title={write ? "New" : "Read-only"} disabled={!write} onClick={() => { if (write) setPanel("new") }} style={{ minHeight: theme.layout.controlHTouch, paddingLeft: theme.space[2], paddingRight: theme.space[2], opacity: write ? 1 : 0.45, background: "transparent", border: 0, color: theme.colors.ink, fontWeight: 600 }}>New</button></span>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="New" accessibilityState={{ disabled: !write }} disabled={!write} testID="new" onPress={() => { if (write) setPanel("new") }} style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2], opacity: write ? 1 : 0.45 }}>
          <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontWeight: "600" }}>New</Text>
        </Pressable>
      )}
      {Platform.OS === "web" ? (
        <span data-slot="orchestrator"><button type="button" className="ask-bar" aria-label="Ask the orchestrator" onClick={() => setPanel("orchestrator")} style={{ minHeight: theme.layout.controlHTouch, background: "transparent", border: 0, color: theme.colors.ink, fontWeight: 600 }}>Ask</button></span>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="Ask the orchestrator" onPress={() => setPanel("orchestrator")} style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2] }}>
          <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans, fontWeight: "600" }}>Ask</Text>
        </Pressable>
      )}
    </View>
  )

  const tabRow = (phoneBar: boolean) => (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center", gap: phoneBar ? 0 : theme.space[1], flexWrap: phoneBar ? "nowrap" : "wrap" }}>
      {items.map((item) => {
        const selected = item.key === tab
        const label = item.key === "needs" && needs > 0 ? `${item.label} ${needs}` : item.label
        const tabStyle = {
          flex: phoneBar ? 1 : undefined,
          minHeight: theme.layout.controlHTouch,
          minWidth: phoneBar ? 0 : theme.layout.controlHTouch,
          paddingLeft: phoneBar ? theme.space[1] : theme.space[3],
          paddingRight: phoneBar ? theme.space[1] : theme.space[3],
          alignItems: "center" as const,
          justifyContent: "center" as const,
          borderRadius: theme.radius.control,
          backgroundColor: selected ? theme.colors.accentSoft : theme.colors.bg,
          color: selected ? theme.colors.accent : theme.colors.ink2,
          fontFamily: theme.fonts.sans,
          fontSize: theme.typography.row.fontSize,
          lineHeight: `${theme.typography.row.lineHeight}px`,
          fontWeight: selected ? 700 : 500,
          border: 0,
          textAlign: "center" as const,
          cursor: "pointer" as const,
        }
        return Platform.OS === "web" ? (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={label}
            onClick={() => go(item.href)}
            style={{ ...tabStyle, flex: phoneBar ? 1 : undefined, display: "flex" }}
          >
            {label}
          </button>
        ) : (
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

  const chrome = (
    <>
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
              {Platform.OS === "web" ? (
                <span style={{ color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: `${theme.typography.meta.lineHeight}px`, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {active.name}
                </span>
              ) : (
                <Text numberOfLines={1} style={{ color: theme.colors.ink2, fontFamily: theme.fonts.sans, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }}>
                  {active.name}
                </Text>
              )}
              {statusPill}
            </View>
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: theme.space[2] }}>
              {tools}
              {tabRow(false)}
              {Platform.OS === "web" ? (
                <button
                  type="button"
                  aria-label="Product"
                  onClick={() => router.push("/product/signals")}
                  style={{
                    minHeight: theme.layout.controlHTouch,
                    background: "transparent",
                    border: 0,
                    color: tab === null && pathname.includes("/product") ? theme.colors.accent : theme.colors.ink2,
                    fontFamily: theme.fonts.sans,
                    fontWeight: 600,
                    paddingLeft: theme.space[2],
                    paddingRight: theme.space[2],
                    cursor: "pointer",
                  }}
                >
                  Product
                </button>
              ) : (
                <Pressable accessibilityRole="link" accessibilityLabel="Product" onPress={() => router.push("/product/signals")} style={{ minHeight: theme.layout.controlHTouch, justifyContent: "center", paddingHorizontal: theme.space[2] }}>
                  <Text style={{ color: tab === null && pathname.includes("/product") ? theme.colors.accent : theme.colors.ink2, fontFamily: theme.fonts.sans, fontWeight: "600" }}>Product</Text>
                </Pressable>
              )}
            </View>
          </>
        )}
      </View>
      {Platform.OS === "web" ? <main data-dim="false" style={{ display: "contents" }}><View style={{ flex: 1 }}><RestartStrip />{children}</View></main> : <View style={{ flex: 1 }}><RestartStrip />{children}</View>}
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
      {phone ? (Platform.OS === "web" ? (
        <div data-bottom style={{ paddingBottom: Math.max(insets.bottom, theme.space[2]), paddingTop: theme.space[1], paddingLeft: theme.space[2], paddingRight: theme.space[2], borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
          {tabRow(true)}
          <button type="button" aria-label="More" onClick={() => setMore((value) => !value)}>More</button>
          {more ? <div role="menu">{(["Activity", "Stats", "Settings"] as const).map((label) => <button key={label} type="button" role="menuitemradio" onClick={() => { setMore(false); router.push(label === "Activity" ? "/activity" : label === "Stats" ? "/stats" : "/settings") }}>{label}</button>)}</div> : null}
        </div>
      ) : (
        <View style={{ paddingBottom: Math.max(insets.bottom, theme.space[2]), paddingTop: theme.space[1], paddingHorizontal: theme.space[2], borderTopWidth: 1, borderTopColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>{tabRow(true)}</View>
      )) : null}
    </>
  )
  if (Platform.OS === "web") {
    return <div key={theme.scheme} {...(hydrated ? { "data-testid": "app-shell" } : {})} className="shell" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: "100%", backgroundColor: theme.colors.bg }}>{chrome}</div>
  }
  return <View key={theme.scheme} testID={hydrated ? "app-shell" : undefined} ref={domClass("shell")} style={{ flex: 1, backgroundColor: theme.colors.bg }}>{chrome}</View>
}
