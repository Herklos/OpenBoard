import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useRouter, usePathname } from "expo-router"
import { bindNewOpen, NewCardDialog } from "./NewCardDialog"
import { Orchestrator } from "./Orchestrator"
import { SearchDialog } from "./SearchDialog"
import { useShellMeta } from "./shell-meta"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { StallBanner } from "../../fallback"
import { AddInstanceDialog } from "../../instances/AddInstanceDialog"
import { InstanceBanner } from "../../instances/InstanceBanner"
import { InstanceSwitcher } from "../../instances/InstanceSwitcher"
import { useInstances } from "../../instances/context"
import { canDecide } from "../../instances/store"
import { AgentsToggle, GlobalAgentsRail } from "../../team/AgentsRail"
import { readRailOpen, setAgentsRail, toggleAgentsRailForWidth, useAgentsRail } from "../../team/rail-pref"
import { useRailAgents } from "../../team/use-rail-agents"
import { useViewport } from "../../theme"
import { HelpDialog, NavButton, RestartStrip } from "./shell-chrome"
import { getNavItems, resolveActiveTab, resolvePageTitle, type NavItem } from "./nav"
import { routeModules } from "./route-modules"
import { hidesContent } from "./content-gate"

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

export function AppShell({ children }: { children: ReactNode }) {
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
    if (typeof document === "undefined") return
    for (const href of ["/expo.css", "/shell.css"]) {
      if (document.querySelector('link[href="' + href + '"]')) continue
      const link = document.createElement("link"); link.rel = "stylesheet"; link.href = href; document.head.appendChild(link)
    }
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
  useEffect(() => {
    const node = document.querySelector("[data-testid='new']")
    if (node) node.setAttribute("title", write ? "New" : "Read-only")
  }, [write])
  const tab = resolveActiveTab(pathname)
  const pageTitle = resolvePageTitle(pathname)
  const items = getNavItems(viewport.navMode, "web")
  const phone = viewport.navMode === "tabs"
  const compact = !phone && viewport.width < 1120
  const go = (href: NavItem["href"]) => router.replace(href)
  const tools = (
    <div className="ob-tools" data-phone={phone ? "true" : undefined}>
      <NavButton label="Search" data-slot="search" compact={compact || phone} hint={!compact && !phone ? "⌘K" : undefined} onPress={() => setPanel("search")} />
      <NavButton label="New" data-slot="new" testID="new" title={write ? "New" : "Read-only"} disabled={!write} compact={compact || phone} onPress={() => { if (write) setPanel("new") }} />
      <NavButton label="Ask" aria-label="Ask the orchestrator" data-slot="orchestrator" className="ask-bar" secondary compact={compact || phone} hint={!compact && !phone ? "⌘J" : undefined} onPress={() => setPanel("orchestrator")} />
    </div>
  )
  const needsSummary = `: ${stuckNow} stuck now, ${approvals} approvals, ${rejected} rejected ${rejected === 1 ? "file" : "files"}${unacked > 0 ? `, ${unacked} settled without you` : ""}${suggestions > 0 ? `: ${cards} cards, ${suggestions} suggestions` : ""}`
  const tabRow = (phoneBar: boolean) => (
    <div role="tablist" className="ob-tabs" data-phone={phoneBar ? "true" : undefined} data-compact={compact ? "true" : undefined}>
      {items.map((item) => {
        const selected = item.key === tab
        const icon = item.key === "needs" ? "◉" : "▦"
        if (item.key === "needs") {
          return (
            <button key={item.key} type="button" role="tab" className="tab ob-tab" data-needs aria-selected={selected} aria-current={selected ? "page" : undefined} onClick={() => go(item.href)}>
              {phoneBar ? <span aria-hidden="true" className="ob-tab-icon">{icon}</span> : null}
              <span className="needs-label">{item.label}</span>
              <span className="vh">{needsSummary}</span>
              {badgeCount > 0 ? (
                <span
                  className="needs-badge"
                  data-tone={stuckNow > 0 ? "warn" : undefined}
                  aria-hidden="true"
                >
                  {badgeCount}
                </span>
              ) : null}
            </button>
          )
        }
        return (
          <button key={item.key} type="button" role="tab" className="tab ob-tab" aria-label={item.label} aria-selected={selected} aria-current={selected ? "page" : undefined} onClick={() => go(item.href)}>
            {phoneBar ? <span aria-hidden="true" className="ob-tab-icon">{icon}</span> : null}
            <span className="needs-label">{item.label}</span>
          </button>
        )
      })}
    </div>
  )
  const homeOn = tab === null && pathname.includes("/home")
  const productOn = tab === null && pathname.includes("/product")
  return (
    <div {...(hydrated ? { "data-testid": "app-shell" } : {})} className="shell">
      <title>OpenBoard</title>
      <header className="shell bar" data-phone={phone ? "true" : undefined} data-compact={compact ? "true" : undefined} style={insets.top ? { paddingTop: insets.top, height: 56 + insets.top, minHeight: 56 + insets.top } : undefined} {...(rail.mode === "drawer" ? { inert: true } : {})}>
        <AgentsToggle open={rail.open} onPress={rail.toggle} dot={railData.dot} compact={compact || phone} />
        <button
          type="button"
          aria-label={phone ? "OpenBoard, " + pageTitle : "OpenBoard"}
          onClick={() => go("/board")} className="ob-brand"
        >
          {phone ? pageTitle : "OpenBoard"}
        </button>
        {phone ? <div className="ob-bar-end" data-phone={phone ? "true" : undefined}>{tools}<span aria-hidden="true" className="ob-divider" /><InstanceSwitcher compact iconOnly /></div> : (
          <>
            <InstanceSwitcher compact={compact} />
            {tabRow(false)}
            <div className="ob-bar-end" data-phone={phone ? "true" : undefined}>
              {tools}
              <span aria-hidden="true" className="ob-divider" />
              <NavButton label="Home" role="link" compact={compact} active={homeOn} onPress={() => router.push("/home")} />
              <NavButton label="Product" role="link" compact={compact} active={productOn} onPress={() => router.push("/product/signals")} />
              <NavButton label="Activity" role="link" testID="util-activity" aria-current={tab === "activity" ? "page" : undefined} compact={compact} active={tab === "activity"} onPress={() => go("/activity")} />
              <NavButton label="Settings" role="link" testID="util-settings" aria-current={tab === "settings" ? "page" : undefined} compact={compact} active={tab === "settings"} onPress={() => go("/settings")} />
            </div>
          </>
        )}
      </header>
      <div {...(rail.mode === "drawer" ? { inert: true } : {})}><InstanceBanner /></div>
      <div className="ob-body">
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
        <main className="screen ob-fill" data-dim="false" {...(rail.mode === "drawer" ? { inert: true } : {})}>{hidesContent(status, pathname) ? null : <><RestartStrip /><StallBanner /><div className="ob-fill">{children}</div></>}</main>
      </div>
      <HelpDialog open={panel === "help"} onClose={() => setPanel("")} />
      <SearchDialog key={generation} open={panel === "search"} onClose={() => setPanel("")} />
      <NewCardDialog key={generation} open={panel === "new"} onClose={() => setPanel("")} />
      <Orchestrator key={generation} open={panel === "orchestrator"} onClose={() => setPanel("")} />
      <AddInstanceDialog />
      {phone ? (
        <nav className="bottom" data-bottom aria-label="Primary" style={insets.bottom > 8 ? { paddingBottom: insets.bottom } : undefined} {...(rail.mode === "drawer" ? { inert: true } : {})}>
          {tabRow(true)}
          <button
            type="button"
            ref={moreRef}
            aria-label="More"
            aria-haspopup="menu"
            aria-expanded={more}
            onClick={() => setMore((value) => !value)}
            onKeyDown={(event) => { if (!more || event.key !== "Escape") return; event.preventDefault(); event.stopPropagation(); setMore(false) }} className="ob-tab"
            data-phone="true"
          >
            <span aria-hidden="true" className="ob-tab-icon">⋯</span>
            <span>More</span>
          </button>
          {more ? <div ref={moreMenuRef} role="menu" onKeyDown={onMoreKey} onBlur={(e) => { if (!moreMenuRef.current?.contains(e.relatedTarget as Node) && e.relatedTarget !== moreRef.current) setMore(false) }} className="ob-more-menu" style={insets.bottom ? { bottom: 66 + insets.bottom } : undefined}>{([["Home", "/home"], ["Product", "/product/signals"], ["Activity", "/activity"], ["Stats", "/stats"], ["Settings", "/settings"]] as const).map(([label, href]) => {
            const checked = href === "/product/signals" ? pathname.startsWith("/product") : pathname === href
            return (
              <button key={label} type="button" role="menuitemradio" tabIndex={-1} aria-checked={checked} onClick={() => { setMore(false); router.push(href) }} className="ob-more-item">{label}</button>
            )
          })}</div> : null}
        </nav>
      ) : null}
    </div>
  )
}
