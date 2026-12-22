import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useRouter, usePathname } from "expo-router"
import { webAttrs } from "../../web-attrs"
import { bindNewOpen, NewCardDialog } from "./NewCardDialog"
import { Orchestrator } from "./Orchestrator"
import { SearchDialog } from "./SearchDialog"
import { useShellMeta } from "./shell-meta"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { StallBanner } from "../../fallback"
import { AddInstanceDialog } from "../../instances/AddInstanceDialog"
import { InstanceBanner } from "../../instances/InstanceBanner"
import { InstanceSwitcher } from "../../instances/InstanceSwitcher"
import { recoveryRestarting, subscribeRecovery } from "../../instances/recovery"
import { useInstances } from "../../instances/context"
import { canDecide, statusBadge } from "../../instances/store"
import { AgentsToggle, GlobalAgentsRail } from "../../team/AgentsRail"
import { readRailOpen, setAgentsRail, toggleAgentsRailForWidth, useAgentsRail } from "../../team/rail-pref"
import { useRailAgents } from "../../team/use-rail-agents"
import { useTheme, useViewport } from "../../theme"
import { Dialog, Pill } from "../ui"
import { getNavItems, resolveActiveTab, type NavItem } from "./nav"
import { hidesContent } from "./content-gate"
import { routeModules } from "./route-modules"

type ShellPanel = "" | "search" | "new" | "help" | "orchestrator"
type ShellKeys = { setPanel: (panel: ShellPanel | ((value: ShellPanel) => ShellPanel)) => void; panel: () => ShellPanel; write: () => boolean; live: boolean }

const shellKeys: ShellKeys = { setPanel: () => {}, panel: () => "", write: () => false, live: false }
let queuedPanel: ShellPanel | null = null
export const shellHome = routeModules.HomeDashboard
void routeModules

function openPanel(panel: ShellPanel | ((value: ShellPanel) => ShellPanel)) {
  if (!shellKeys.live) { queuedPanel = typeof panel === "function" ? panel(queuedPanel ?? "") : panel; return }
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
      event.preventDefault(); openPanel((value) => value === "help" ? "" : "help"); return
    }
    if (event.key === "Escape") {
      if (document.querySelector("[data-lb-next]")) return
      const searchInput = document.querySelector("[data-search] input") as HTMLInputElement | null
      const panel = shellKeys.live ? shellKeys.panel() : (queuedPanel ?? "")
      if (panel === "search" && searchInput?.value) return
      if (panel) { openPanel(""); return }
      if (window.innerWidth < 600 && readRailOpen()) { event.preventDefault(); setAgentsRail(false) }
      return
    }
    if (typing || mod || event.altKey) return
    if (event.key === "/") { event.preventDefault(); openPanel("search") }
    else if (event.key === "n" || event.key === "N") { event.preventDefault(); if (shellKeys.write()) openPanel("new") }
    else if (event.key === "a" || event.key === "A") { event.preventDefault(); toggleAgentsRailForWidth(window.innerWidth) }
  }, true)
}

function RestartStrip() {
  const [on, setOn] = useState(recoveryRestarting)
  useLayoutEffect(() => subscribeRecovery(() => setOn(recoveryRestarting())), [])
  return on ? <p data-testid="restart" role="alert" className="banner banner-info">Server restarted. Reloading…</p> : null
}

function GhostBtn(props: { label: string; "aria-label"?: string; "aria-current"?: "page"; onPress: () => void; "data-slot"?: string; testID?: string; title?: string; disabled?: boolean; className?: string; color?: string; role?: "button" | "link"; pad?: number }) {
  const { theme } = useTheme()
  const color = props.color ?? theme.colors.ink
  const btn = (
    <button type="button" role={props.role} aria-label={props["aria-label"] ?? props.label} aria-current={props["aria-current"]} data-testid={props.testID} title={props.title} disabled={props.disabled}
      className={props.className || "btn btn-ghost"} onClick={props.onPress}
      style={props.color || props.disabled || props.pad != null ? { color, opacity: props.disabled ? 0.45 : undefined, paddingInline: props.pad } : undefined}>
      {props.label}
    </button>
  )
  return props["data-slot"] ? <span data-slot={props["data-slot"]}>{btn}</span> : btn
}

export function AppShell({ children }: { children: ReactNode }) {
  const { theme } = useTheme()
  const viewport = useViewport()
  const insets = useSafeAreaInsets()
  const pathname = usePathname()
  const router = useRouter()
  const { status, generation } = useInstances()
  const { write, stuckNow, approvals, rejected, unacked, cards, suggestions, badgeCount } = useShellMeta()
  const [panel, setPanel] = useState<ShellPanel>("")
  const [more, setMore] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  const [hydrated, setHydrated] = useState(false)
  const rail = useAgentsRail(viewport.width, panel === "orchestrator")
  const railData = useRailAgents()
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
    if (queuedPanel !== null) { const next = queuedPanel; queuedPanel = null; setPanel(next) }
    return () => { shellKeys.live = false; shellKeys.setPanel = () => {}; shellKeys.panel = () => ""; shellKeys.write = () => false }
  }, [])
  useLayoutEffect(() => {
    if (typeof document === "undefined" || document.querySelector('link[href="/app.css"]')) return
    const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "/app.css"; document.head.appendChild(link)
  }, [])
  useEffect(() => bindNewOpen(() => setPanel("new")), [])
  useEffect(() => {
    if (!more || typeof window === "undefined") return
    const list = [...(moreMenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])]
    ;(list.find((el) => el.getAttribute("aria-checked") === "true") ?? list[0])?.focus()
    const onPointer = (event: Event) => {
      const node = event.target
      if (!(node instanceof Node) || moreMenuRef.current?.contains(node) || moreRef.current?.contains(node)) return
      setMore(false)
    }
    window.addEventListener("pointerdown", onPointer, true)
    return () => window.removeEventListener("pointerdown", onPointer, true)
  }, [more])
  useEffect(() => {
    if (panel === "search" || panel === "new" || panel === "orchestrator") setMore(false)
  }, [panel])
  const onMoreKey = (event: { key: string; preventDefault: () => void; stopPropagation: () => void; target: EventTarget | null }) => {
    if (!moreMenuRef.current?.contains(event.target as Node)) return
    const list = [...moreMenuRef.current.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    if (event.key === "Tab") { setMore(false); return }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      setMore(false)
      moreRef.current?.focus()
      return
    }
    if (!list.length || (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End")) return
    event.preventDefault()
    event.stopPropagation()
    const index = list.indexOf(document.activeElement as HTMLElement)
    const next = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : event.key === "ArrowDown" ? (index < 0 ? 0 : (index + 1) % list.length) : (index <= 0 ? list.length - 1 : index - 1)
    list[next]?.focus()
  }
  const badge = statusBadge(status)
  useEffect(() => {
    const node = document.querySelector("[data-testid='new']")
    if (node) node.setAttribute("title", write ? "New" : "Read-only")
  }, [write])
  const tab = resolveActiveTab(pathname)
  const items = getNavItems(viewport.navMode, "web")
  const phone = viewport.navMode === "tabs"
  const compact = !phone && viewport.width < 1040
  const go = (href: NavItem["href"]) => router.replace(href)
  const touch = theme.layout.controlHTouch
  const { colors, space, layout } = theme
  const statusPill = <Pill tone={badge.tone}>{`${badge.glyph} ${badge.label}`}</Pill>
  const tools = (
    <div style={{ display: "flex", alignItems: "center", gap: space[1] }}>
      <GhostBtn label="Search" data-slot="search" pad={compact ? 6 : undefined} onPress={() => setPanel("search")} />
      <GhostBtn label="New" data-slot="new" testID="new" title={write ? "New" : "Read-only"} disabled={!write} pad={compact ? 6 : undefined} onPress={() => { if (write) setPanel("new") }} />
      <GhostBtn label="Ask" aria-label="Ask the orchestrator" data-slot="orchestrator" className="ask-bar" pad={compact ? 6 : undefined} onPress={() => setPanel("orchestrator")} />
    </div>
  )
  const needsSummary = `: ${stuckNow} stuck now, ${approvals} approvals, ${rejected} rejected ${rejected === 1 ? "file" : "files"}${unacked > 0 ? `, ${unacked} settled without you` : ""}${suggestions > 0 ? `: ${cards} cards, ${suggestions} suggestions` : ""}`
  const tabRow = (phoneBar: boolean) => (
    <div role="tablist" style={{ display: "flex", alignItems: "center", gap: phoneBar ? 0 : compact ? 2 : space[1], flexWrap: "nowrap", ...(phoneBar ? { flex: 1 } : {}) }}>
      {items.map((item) => {
        const selected = item.key === tab
        const tabStyle = { flex: phoneBar ? 1 : undefined, minHeight: touch, color: selected ? colors.accent : colors.ink2, fontWeight: selected ? 700 : 500, border: 0, background: selected ? colors.accentSoft : "transparent", cursor: "pointer", whiteSpace: compact ? "nowrap" as const : undefined, paddingInline: compact && !phoneBar ? 6 : undefined } as const
        if (item.key === "needs") {
          return (
            <button key={item.key} type="button" role="tab" className="tab" data-needs aria-selected={selected} aria-current={selected ? "page" : undefined} onClick={() => go(item.href)} style={tabStyle}>
              <span className="needs-label">{item.label}</span>
              <span className="vh">{needsSummary}</span>
              {badgeCount > 0 ? <> <span className="needs-badge" data-tone={stuckNow > 0 ? "warn" : undefined} aria-hidden="true">{badgeCount}</span></> : null}
            </button>
          )
        }
        return (
          <button key={item.key} type="button" role="tab" className="tab" aria-label={item.label} aria-selected={selected} aria-current={selected ? "page" : undefined} onClick={() => go(item.href)} style={tabStyle}>
            {item.label}
          </button>
        )
      })}
    </div>
  )
  const barStyle = { paddingTop: insets.top, paddingInline: phone ? space[4] : compact ? space[2] : layout.pagePadX, gap: compact ? space[1] : space[2], minHeight: layout.barH + insets.top, borderBottom: `1px solid ${colors.border}`, backgroundColor: colors.surface1 } as const
  const endRow = { flex: 1, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: phone || compact ? space[1] : space[2] } as const
  const productOn = tab === null && pathname.includes("/product")
  const fill = { flex: 1, minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column" } as const
  return (
    <div {...(hydrated ? { "data-testid": "app-shell" } : {})} className="shell" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: "100%", backgroundColor: colors.bg }}>
      <header className="shell bar" style={barStyle} {...(rail.mode === "drawer" ? { inert: true } : {})}>
        <AgentsToggle open={rail.open} onPress={rail.toggle} dot={railData.dot} compact={compact || phone} />
        <button type="button" className="brand" aria-label="OpenBoard" onClick={() => go("/board")}>OpenBoard</button>
        {phone ? <div style={endRow}>{tools}<InstanceSwitcher compact iconOnly /></div> : (
          <>
            <InstanceSwitcher compact={compact} />
            {tabRow(false)}
            <div style={endRow}>
              {tools}
              <GhostBtn label="Home" role="link" pad={compact ? 6 : undefined} color={pathname.includes("/home") ? colors.accent : colors.ink2} onPress={() => router.push("/home")} />
              <GhostBtn label="Product" role="link" pad={compact ? 6 : undefined} color={productOn ? colors.accent : colors.ink2} onPress={() => router.push("/product/signals")} />
              <GhostBtn label="Activity" role="link" testID="util-activity" aria-current={tab === "activity" ? "page" : undefined} pad={compact ? 6 : undefined} color={tab === "activity" ? colors.accent : colors.ink2} onPress={() => go("/activity")} />
              <GhostBtn label="Settings" role="link" testID="util-settings" aria-current={tab === "settings" ? "page" : undefined} pad={compact ? 6 : undefined} color={tab === "settings" ? colors.accent : colors.ink2} onPress={() => go("/settings")} />
            </div>
          </>
        )}
      </header>
      <div {...(rail.mode === "drawer" ? { inert: true } : {})}><InstanceBanner /></div>
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "row" }}>
        <GlobalAgentsRail
          seed={railData.seed}
          team={railData.team}
          runner={railData.runner}
          canWrite={write && canDecide(status)}
          toggling={railData.toggling}
          askOpen={panel === "orchestrator"}
          onOpen={(agent) => router.push({ pathname: "/agents", params: { agent } })}
          onHub={() => go("/agents")}
          onTogglePause={() => { void railData.togglePause() }}
        />
        <main className="screen" data-dim="false" style={fill} {...(rail.mode === "drawer" ? { inert: true } : {})}>{hidesContent(status, pathname) ? null : <><RestartStrip /><StallBanner /><div style={fill}>{children}</div></>}</main>
      </div>
      <Dialog open={panel === "help"} onClose={() => setPanel("")} title="Keyboard shortcuts" testID="help" className="dialog" asSheet={false}>
        <div {...webAttrs({ className: "shortcuts" })}>
          <h3>Anywhere</h3><dl><dt>New card</dt><dd>n</dd><dt>Agents sidebar</dt><dd>a</dd><dt>Search</dt><dd>⌘ K or /</dd><dt>Orchestrator</dt><dd>⌘ J</dd></dl>
          <h3>Lists</h3><dl><dt>Next / previous</dt><dd>j k</dd><dt>Leave the list</dt><dd>Esc</dd></dl>
          <h3>Dialogs and drawers</h3><dl><dt>Submit</dt><dd>Enter</dd><dt>Next field</dt><dd>Tab</dd></dl>
        </div>
        <p>Shortcuts work everywhere except ⌘K, ⌘J and Esc.</p>
      </Dialog>
      <SearchDialog key={generation} open={panel === "search"} onClose={() => setPanel("")} />
      <NewCardDialog key={generation} open={panel === "new"} onClose={() => setPanel("")} />
      <Orchestrator key={generation} open={panel === "orchestrator"} onClose={() => setPanel("")} />
      <AddInstanceDialog />
      {phone ? (
        <nav className="bottom" data-bottom aria-label="Primary" {...(rail.mode === "drawer" ? { inert: true } : {})} style={{ display: "flex", paddingBottom: Math.max(insets.bottom, space[2]), paddingTop: space[1], paddingInline: space[2], borderTop: `1px solid ${colors.border}`, background: colors.surface1 }}>
          {tabRow(true)}
          <button type="button" ref={moreRef} aria-label="More" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore((value) => !value)} onKeyDown={(event) => { if (!more || event.key !== "Escape") return; event.preventDefault(); event.stopPropagation(); setMore(false) }}>More</button>
          {more ? <div ref={moreMenuRef} role="menu" onKeyDown={onMoreKey} onBlur={(e) => { if (!moreMenuRef.current?.contains(e.relatedTarget as Node) && e.relatedTarget !== moreRef.current) setMore(false) }} style={{ position: "fixed", right: space[2], bottom: 56 + insets.bottom + space[2], zIndex: 30, display: "flex", flexDirection: "column", minWidth: 168, padding: space[1], borderRadius: 10, border: `1px solid ${colors.border}`, backgroundColor: colors.surface1, boxShadow: "0 8px 24px rgba(0,0,0,0.28)" }}>{([["Home", "/home"], ["Product", "/product/signals"], ["Activity", "/activity"], ["Stats", "/stats"], ["Settings", "/settings"]] as const).map(([label, href]) => <button key={label} type="button" role="menuitemradio" tabIndex={-1} aria-checked={href === "/product/signals" ? pathname.startsWith("/product") : pathname === href} onClick={() => { setMore(false); router.push(href) }} style={{ flex: "0 0 auto", width: "100%", minWidth: 0, display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "flex-start", minHeight: 36, font: "500 14px/20px var(--font-sans)", textAlign: "left", whiteSpace: "nowrap" }}>{label}</button>)}</div> : null}
        </nav>
      ) : null}
    </div>
  )
}
