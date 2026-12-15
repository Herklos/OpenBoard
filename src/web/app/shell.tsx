import { useEffect, useState } from "preact/hooks"
import { Activity, BarChart3, Bot, Ellipsis, Home, Inbox, Moon, Plus, Search as SearchIcon, Sun, X } from "lucide-preact"
import { HELP_GROUPS, SCHEME_KEY, helpHint, helpNote, helpTitle, nextThemeMode, schemeChoice, schemeToDark, schemeToLight, schemeToSystem, themeMode } from "../text.ts"
import { agentRunning, bootState, domainName, domains, go, needsCount, newLabel, offline, openId, panel, restarted, retryIn, routeKey, routeName, skeletonOn, statusKind, statusShort, statusText, statusTone, viewErrorPath, viewErrorStatus } from "./data.ts"
import { AgentsScreen } from "./agents.tsx"
import { HomeScreen } from "./home.tsx"
import { ScreenView } from "./screens.tsx"
import { Screen } from "./screen.tsx"
import { Composer } from "./composer.tsx"
import { Search } from "./search.tsx"
import { CardDrawer, openFromHash } from "./card-drawer.tsx"
import { Orchestrator } from "./orchestrator.tsx"
import { isOrchestratorShortcut } from "./orchestrator-model.ts"
import { noteDrawerOpener } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import { Card } from "./ui/card.tsx"
import { Dialog } from "./ui/dialog.tsx"
import { Menu, MenuItem } from "./ui/menu.tsx"
import { ToastHost } from "./ui/toast.tsx"
import { ExpiredLink, OfflineBanner, RestartStrip, Skeleton, StatesSheet, StoppedBanner, ViewError } from "./states.tsx"

function storedScheme(): string | null {
  try { return localStorage.getItem(SCHEME_KEY) } catch { return null }
}

function prefersLight(): boolean {
  try { return window.matchMedia("(prefers-color-scheme: light)").matches } catch { return false }
}

function Mark() {
  return (
    <svg class="mark" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect width="18" height="18" rx="5" fill="currentColor" />
      <path d="M4 9h10M4 6h6M4 12h8" stroke="var(--bg)" stroke-width="1.4" />
    </svg>
  )
}

function Tabs({ row }: { row?: boolean }) {
  const current = domainName.value
  const domain = domains.value.find((item) => item.name === current)
  if (!domain) return null
  return (
    <nav class={row ? "tabs tabs-row" : "tabs tabs-inline"} aria-label={row ? undefined : "Sections"}>
      {domain.screens.map((screen) => {
        const home = screen.builtin === "home"
        const hash = home
          ? `#screen=home&domain=${encodeURIComponent(domain.name)}`
          : `#domain=${encodeURIComponent(domain.name)}&dscreen=${encodeURIComponent(screen.id)}`
        const on = home ? routeKey.value === "home" && domainName.value === domain.name : routeKey.value === `domain:${domain.name}:${screen.id}`
        return <a class="tab" href={hash} aria-current={on ? "page" : undefined} onClick={(event) => { event.preventDefault(); go(hash) }}>{screen.title}</a>
      })}
    </nav>
  )
}

const HINT_KEY = "openboard-list-hint"

function finePointer(): boolean {
  try { return window.matchMedia("(hover: hover) and (pointer: fine)").matches } catch { return false }
}

function listRows(): HTMLElement[] {
  const needs = document.querySelector("[data-needs-page]")
  if (needs) return [...needs.querySelectorAll<HTMLElement>("[data-row]")]
  if (document.querySelector(".board-cols")) return [...document.querySelectorAll<HTMLElement>(".board-cols .bcard")]
  if (document.querySelector("ul.rows")) return [...document.querySelectorAll<HTMLElement>("ul.rows .row")]
  if (document.querySelector(".feed")) return [...document.querySelectorAll<HTMLElement>(".feed [data-list-item]")]
  return []
}

function marked(row: HTMLElement): boolean {
  return row.getAttribute("aria-current") === "true" || row.getAttribute("aria-selected") === "true"
}

function clearList(): void {
  const rows = listRows()
  const active = document.activeElement
  for (const row of rows) {
    row.removeAttribute("aria-current")
    row.removeAttribute("aria-selected")
  }
  if (active instanceof HTMLElement && rows.includes(active)) active.blur()
}

function moveList(delta: number): boolean {
  const rows = listRows()
  if (!rows.length) return false
  const current = rows.findIndex(marked)
  const next = rows[current < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, current + delta))]
  if (!next) return false
  clearList()
  next.setAttribute("aria-current", "true")
  if (next.hasAttribute("data-row")) next.setAttribute("aria-selected", "true")
  next.focus()
  next.scrollIntoView({ block: "nearest" })
  return true
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => {
    try { return window.matchMedia(query).matches } catch { return false }
  })
  useEffect(() => {
    const media = window.matchMedia(query)
    const apply = () => setOn(media.matches)
    apply()
    media.addEventListener("change", apply)
    return () => media.removeEventListener("change", apply)
  }, [query])
  return on
}

function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title={helpTitle} bare onClose={onClose}>
      <Button class="dialog-x" label="Close" icon={X} iconOnly onClick={onClose} />
      <div class="shortcuts">
        {HELP_GROUPS.map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.rows.map((row) => (
                <div class="cut" key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>
                    {row.chords.map((chord, index) => (
                      <span class="chord" key={chord.join()}>
                        {index > 0 && chord.length === 1 && row.chords[0]!.length > 1 ? <span class="or">or</span> : null}
                        {chord.map((key) => <kbd key={key}>{key}</kbd>)}
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p class="shortcut-note">{helpNote}</p>
    </Dialog>
  )
}

export function Shell() {
  const [menu, setMenu] = useState<"domain" | "more" | "">("")
  const [scheme, setScheme] = useState(themeMode(storedScheme()))
  const [hint, setHint] = useState(false)
  const fine = useMedia("(hover: hover) and (pointer: fine)")
  const narrow = useMedia("(max-width: 479px)")
  useEffect(() => {
    openFromHash()
    window.addEventListener("hashchange", openFromHash)
    window.addEventListener("popstate", openFromHash)
    return () => { window.removeEventListener("hashchange", openFromHash); window.removeEventListener("popstate", openFromHash) }
  }, [])
  useEffect(() => {
    if (!hint) return
    const id = window.setTimeout(() => setHint(false), 4000)
    return () => window.clearTimeout(id)
  }, [hint])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      const typing = Boolean(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT"))
      const meta = event.metaKey || event.ctrlKey
      const metaK = meta && event.key.toLowerCase() === "k"
      if (event.key === "Escape") { setMenu(""); panel.value = ""; if (!event.defaultPrevented) clearList(); return }
      if (metaK) { event.preventDefault(); panel.value = "search"; return }
      if (!typing && !openId.value && !meta && !event.altKey && event.key === "?" && finePointer() && (panel.value === "" || panel.value === "help")) {
        event.preventDefault()
        panel.value = panel.value === "help" ? "" : "help"
        return
      }
      if (isOrchestratorShortcut(event)) { event.preventDefault(); noteDrawerOpener(document.activeElement); panel.value = "orchestrator"; return }
      if (typing || panel.value || openId.value) return
      if (event.key === "/") { event.preventDefault(); panel.value = "search"; return }
      if (event.key === "n" || event.key === "N") { event.preventDefault(); panel.value = "new"; return }
      if ((event.key === "j" || event.key === "k") && !meta && !event.altKey) {
        event.preventDefault()
        const moved = moveList(event.key === "j" ? 1 : -1)
        if (event.key === "j" && moved && finePointer()) {
          try {
            if (!sessionStorage.getItem(HINT_KEY)) {
              sessionStorage.setItem(HINT_KEY, "1")
              setHint(true)
            }
          } catch { /* private mode */ }
        }
        return
      }
      if (event.key === "Enter") {
        const row = listRows().find(marked)
        if (row) { event.preventDefault(); row.click() }
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  const domain = domains.value.find((item) => item.name === domainName.value)
  const themeNext = nextThemeMode(scheme, prefersLight())
  const themeLabel = themeNext === "light" ? schemeToLight : themeNext === "dark" ? schemeToDark : schemeToSystem
  const toggleTheme = () => {
    const next = nextThemeMode(storedScheme(), prefersLight())
    try { localStorage.setItem(SCHEME_KEY, next) } catch { /* ignore */ }
    document.documentElement.dataset.theme = schemeChoice(next, prefersLight())
    setScheme(next)
  }
  if (bootState.value === "expired") return <ExpiredLink />
  const globalOn = (id: string) => routeKey.value === id
  const listed = (item: { scope?: string; name: string }) => item.scope !== "global" || item.name === "general"
  const others = domains.value.filter((item) => item.name !== domainName.value && listed(item))
  return (
    <>
      <header class="shell">
        <div class="bar">
          <a class="brand" href="#screen=home" aria-label="OpenBoard Home" title="Home" onClick={(event) => { event.preventDefault(); go("#screen=home") }}>
            <Mark />
            <span class="wordmark">OpenBoard</span>
          </a>
          <button type="button" class="needs" data-needs title="Needs me" onClick={() => go("#screen=needs")}>
            <Inbox size={18} aria-hidden="true" />
            <span class="needs-label">Needs me</span>
            {needsCount.value > 0 ? <span class="needs-badge" aria-hidden="true">{needsCount.value}</span> : null}
          </button>
          <span class="divider" aria-hidden="true" />
          <Menu class="domain" label={domain?.title ?? "Domain"} icon={domain?.icon} open={menu === "domain"} onToggle={() => setMenu(menu === "domain" ? "" : "domain")}>
            {domains.value.filter((item) => listed(item)).map((item) => (
              <MenuItem
                label={item.title}
                detail={item.waiting ? String(item.waiting) : ""}
                checked={item.name === domainName.value}
                onSelect={() => { setMenu(""); go(`#domain=${encodeURIComponent(item.name)}&dscreen=${encodeURIComponent(item.screens[0]?.id ?? "board")}`) }}
              />
            ))}
          </Menu>
          <Tabs />
          <div class="grow" />
          <div class="cluster" data-cluster="right">
            <span class="slot slot-new" data-slot="new"><Button textClass="new-label" label={newLabel.value} icon={Plus} variant="accent" onClick={() => { panel.value = "new" }} /></span>
            <button type="button" class="status-ctl slot slot-status" data-slot="status" data-status data-tone={statusTone.value} aria-label={statusText.value} title={statusText.value}>
              <span class="status-dot" aria-hidden="true" />
              <span class="status-text">{statusText.value}</span>
              <span class="status-short">{statusShort.value}</span>
            </button>
            <span class="slot slot-wide" data-slot="activity"><Button label="Activity" icon={Activity} iconOnly current={globalOn("activity")} onClick={() => go("#screen=activity")} /></span>
            <span class="slot slot-wide" data-slot="stats"><Button label="Stats" icon={BarChart3} iconOnly current={globalOn("stats")} onClick={() => go("#screen=stats")} /></span>
            <span class="slot slot-wide" data-slot="agents">
              <Button label="Agents" icon={Bot} iconOnly current={globalOn("agents")} onClick={() => go("#screen=agents")} />
              {agentRunning.value ? <span class="agent-dot" aria-hidden="true" /> : null}
            </span>
            <span class="slot slot-wide" data-slot="theme"><Button label={themeLabel} icon={scheme === "light" ? Sun : Moon} iconOnly onClick={toggleTheme} /></span>
            <span class="slot slot-search" data-slot="search"><Button label="Search" icon={SearchIcon} iconOnly onClick={() => { panel.value = "search" }} /></span>
          </div>
        </div>
        <Tabs row />
      </header>
      {restarted.value ? <RestartStrip /> : null}
      {offline.value ? <OfflineBanner seconds={retryIn.value} /> : null}
      {statusKind.value === "stopped" ? <StoppedBanner /> : null}
      <main class="screen" data-dim={offline.value ? "true" : undefined}>
        {bootState.value === "loading" && skeletonOn.value ? <Skeleton /> : null}
        {bootState.value === "error" ? <ViewError status={viewErrorStatus.value} path={viewErrorPath.value} /> : null}
        {bootState.value === "ready" && routeKey.value === "home" ? <HomeScreen /> : null}
        {bootState.value === "ready" && routeKey.value === "agents" ? <AgentsScreen /> : null}
        {bootState.value === "ready" && routeKey.value.startsWith("card:") ? <Card><h1 data-screen-name>{routeName.value}</h1><p>Card timeline</p></Card> : null}
        {bootState.value === "ready" && routeKey.value === "needs" ? <Screen /> : null}
        {bootState.value === "ready" && routeKey.value === "states" ? <StatesSheet /> : null}
        {bootState.value === "ready" && !["home", "agents", "needs", "states"].includes(routeKey.value) && !routeKey.value.startsWith("card:") ? <ScreenView /> : null}
      </main>
      <nav class="bottom" data-bottom aria-label="Primary">
        <a href="#screen=home" aria-current={globalOn("home") ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#screen=home") }}><Home size={18} aria-hidden="true" /><span>Home</span></a>
        <a href="#screen=needs" aria-current={globalOn("needs") ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#screen=needs") }}><Inbox size={18} aria-hidden="true" /><span>Needs me</span></a>
        <a href="#screen=activity" aria-current={globalOn("activity") ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#screen=activity") }}><Activity size={18} aria-hidden="true" /><span>Activity</span></a>
        <a href="#screen=agents" aria-current={globalOn("agents") ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#screen=agents") }}><Bot size={18} aria-hidden="true" /><span>Agents</span></a>
        <button type="button" aria-label="More" title="More" aria-expanded={menu === "more" ? "true" : "false"} onClick={() => setMenu(menu === "more" ? "" : "more")}><Ellipsis size={18} aria-hidden="true" /><span>More</span></button>
      </nav>
      {menu === "more" ? (
        <ul class="menu" role="menu" style="position:fixed;right:8px;bottom:64px">
          <MenuItem label="Stats" onSelect={() => { setMenu(""); go("#screen=stats") }} />
          <MenuItem label={themeLabel} onSelect={() => { toggleTheme(); setMenu("") }} />
          {fine && narrow ? <MenuItem label={helpTitle} onSelect={() => { setMenu(""); panel.value = "help" }} /> : null}
          {others.map((item) => (
            <MenuItem label={item.title} detail={item.waiting ? String(item.waiting) : ""} onSelect={() => { setMenu(""); go(`#domain=${encodeURIComponent(item.name)}&dscreen=${encodeURIComponent(item.screens[0]?.id ?? "board")}`) }} />
          ))}
        </ul>
      ) : null}
      {panel.value === "search" ? <Search onClose={() => { panel.value = "" }} /> : null}
      {panel.value === "help" ? <Shortcuts onClose={() => { panel.value = "" }} /> : null}
      {hint && fine ? <p class="list-hint">{helpHint}</p> : null}
      {panel.value === "orchestrator" ? <Orchestrator onClose={() => { panel.value = "" }} /> : null}
      {panel.value === "new" ? <Composer onClose={() => { panel.value = "" }} /> : null}
      {openId.value ? <CardDrawer id={openId.value} onClose={() => { openId.value = "" }} /> : null}
      <ToastHost />
    </>
  )
}
