import { useEffect, useState } from "preact/hooks"
import { Activity, BarChart3, Bot, Ellipsis, Home, Inbox, Moon, Plus, Search as SearchIcon, Sun } from "lucide-preact"
import { SCHEME_KEY, nextThemeMode, schemeChoice, schemeToDark, schemeToLight, schemeToSystem, themeMode } from "../text.ts"
import { agentRunning, bootState, domainName, domains, go, needsCount, newLabel, offline, openId, panel, restarted, retryIn, routeKey, routeName, skeletonOn, statusKind, statusShort, statusText, statusTone, viewErrorPath, viewErrorStatus } from "./data.ts"
import { AgentsScreen } from "./agents.tsx"
import { HomeScreen } from "./home.tsx"
import { ScreenView } from "./screens.tsx"
import { Screen } from "./screen.tsx"
import { Composer } from "./composer.tsx"
import { Search } from "./search.tsx"
import { CardDrawer, openFromHash } from "./card-drawer.tsx"
import { Button } from "./ui/button.tsx"
import { Card } from "./ui/card.tsx"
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
        const hash = `#domain=${encodeURIComponent(domain.name)}&dscreen=${encodeURIComponent(screen.id)}`
        const on = routeKey.value === `domain:${domain.name}:${screen.id}`
        return <a class="tab" href={hash} aria-current={on ? "page" : undefined} onClick={(event) => { event.preventDefault(); go(hash) }}>{screen.title}</a>
      })}
    </nav>
  )
}

function moveList(delta: number): void {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-needs-page] [data-row]")]
  if (!rows.length) return
  const current = rows.findIndex((row) => row.getAttribute("aria-selected") === "true")
  const next = rows[Math.max(0, Math.min(rows.length - 1, (current < 0 ? 0 : current) + delta))]
  if (!next) return
  for (const row of rows) row.removeAttribute("aria-selected")
  next.setAttribute("aria-selected", "true")
  next.focus()
}

export function Shell() {
  const [menu, setMenu] = useState<"domain" | "more" | "">("")
  const [scheme, setScheme] = useState(themeMode(storedScheme()))
  useEffect(() => {
    openFromHash()
    window.addEventListener("hashchange", openFromHash)
    window.addEventListener("popstate", openFromHash)
    return () => { window.removeEventListener("hashchange", openFromHash); window.removeEventListener("popstate", openFromHash) }
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      const typing = Boolean(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT"))
      const metaK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k"
      if (event.key === "Escape") { setMenu(""); panel.value = "" }
      if (metaK) { event.preventDefault(); panel.value = "search"; return }
      if (typing || panel.value || openId.value) return
      if (event.key === "/") { event.preventDefault(); panel.value = "search"; return }
      if (event.key === "n" || event.key === "N") { event.preventDefault(); panel.value = "new"; return }
      if (event.key === "j") { event.preventDefault(); moveList(1) }
      if (event.key === "k") { event.preventDefault(); moveList(-1) }
      if (event.key === "Enter") document.querySelector<HTMLElement>("[data-needs-page] [data-row][aria-selected='true']")?.click()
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
  const others = domains.value.filter((item) => item.scope !== "global" && item.name !== domainName.value)
  return (
    <>
      <header class="shell">
        <div class="bar">
          <a class="brand" href="#screen=home" aria-label="OpenBoard" title="Home" onClick={(event) => { event.preventDefault(); go("#screen=home") }}>
            <Mark />
            <span class="wordmark">OpenBoard</span>
          </a>
          <button type="button" class="needs" data-needs aria-label="Needs me" title="Needs me" onClick={() => go("#screen=needs")}>
            <Inbox size={18} aria-hidden="true" />
            <span class="needs-label">Needs me</span>
            {needsCount.value > 0 ? <span class="needs-badge">{needsCount.value}</span> : null}
          </button>
          <span class="divider" aria-hidden="true" />
          <Menu class="domain" label={domain?.title ?? "Domain"} icon={domain?.icon} open={menu === "domain"} onToggle={() => setMenu(menu === "domain" ? "" : "domain")}>
            {domains.value.filter((item) => item.scope !== "global").map((item) => (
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
          {others.map((item) => (
            <MenuItem label={item.title} detail={item.waiting ? String(item.waiting) : ""} onSelect={() => { setMenu(""); go(`#domain=${encodeURIComponent(item.name)}&dscreen=${encodeURIComponent(item.screens[0]?.id ?? "board")}`) }} />
          ))}
        </ul>
      ) : null}
      {panel.value === "search" ? <Search onClose={() => { panel.value = "" }} /> : null}
      {panel.value === "new" ? <Composer onClose={() => { panel.value = "" }} /> : null}
      {openId.value ? <CardDrawer id={openId.value} onClose={() => { openId.value = "" }} /> : null}
      <ToastHost />
    </>
  )
}
