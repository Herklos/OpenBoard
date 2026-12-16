import { useEffect, useState } from "preact/hooks"
import { Bot, Ellipsis, Home, Inbox, Moon, Plus, Search as SearchIcon, Sun, X } from "lucide-preact"
import { HELP_GROUPS, SCHEME_KEY, helpHint, helpNote, helpTitle, nextThemeMode, schemeChoice, schemeToDark, schemeToLight, schemeToSystem, themeMode } from "../text.ts"
import { agentRunning, bootState, go, needsCount, newLabel, offline, openId, panel, restarted, retryIn, routeKey, routeName, skeletonOn, statusKind, statusText, statusTone, viewErrorPath, viewErrorStatus } from "./data.ts"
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
import { Dialog } from "./ui/dialog.tsx"
import { MenuItem } from "./ui/menu.tsx"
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

function Glyph({ d }: { d: string }) {
  return <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
}

const HINT_KEY = "openboard-list-hint"
const GO_HASH: Record<string, string> = {
  h: "#/",
  p: "#/product/signals",
  b: "#/board",
  n: "#/needs",
  s: "#/stats",
  a: "#/activity",
}

function finePointer(): boolean {
  try { return window.matchMedia("(hover: hover) and (pointer: fine)").matches } catch { return false }
}

function narrowBoard(): boolean {
  try { return window.matchMedia("(max-width: 479px)").matches } catch { return false }
}

function listRows(): HTMLElement[] {
  const needs = document.querySelector("[data-needs-page]")
  if (needs) return [...needs.querySelectorAll<HTMLElement>("[data-row]")]
  if (document.querySelector("[data-board]")) {
    const selector = narrowBoard() ? "[data-board] .bcol.is-on .bcard" : "[data-board] .bcard"
    return [...document.querySelectorAll<HTMLElement>(selector)]
  }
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
  if (active instanceof HTMLElement && rows.some((row) => row === active || row.contains(active))) active.blur()
}

function focusRow(row: HTMLElement): void {
  const link = row.classList.contains("bcard") ? row.querySelector<HTMLElement>("a.st") : null
  ;(link ?? row).focus()
  row.scrollIntoView({ block: "nearest" })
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
  focusRow(next)
  if (next.classList.contains("signal-row")) next.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
  return true
}

function moveColumn(delta: number): boolean {
  if (!document.querySelector("[data-board]")) return false
  if (narrowBoard()) {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-col-switch] [data-col]")]
    const index = buttons.findIndex((button) => button.getAttribute("aria-pressed") === "true")
    const next = buttons[index + delta]
    if (!next) return false
    const stage = next.getAttribute("data-col")
    for (const card of document.querySelectorAll<HTMLElement>("[data-board] .bcard")) card.removeAttribute("aria-current")
    next.click()
    queueMicrotask(() => {
      const card = document.querySelector<HTMLElement>(`[data-board] [data-stage="${stage}"] .bcard`)
      if (!card) return
      card.setAttribute("aria-current", "true")
      focusRow(card)
    })
    return true
  }
  const rows = listRows()
  if (!rows.length) return false
  const current = rows.findIndex(marked)
  const row = rows[Math.max(0, current)]
  const cols = [...document.querySelectorAll<HTMLElement>("[data-board] [data-stage]")]
  const index = cols.indexOf(row?.closest("[data-stage]") as HTMLElement)
  const next = cols[index + delta]?.querySelector<HTMLElement>(".bcard")
  if (!next) return false
  clearList()
  next.setAttribute("aria-current", "true")
  focusRow(next)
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
  const [menu, setMenu] = useState<"more" | "">("")
  const [scheme, setScheme] = useState(themeMode(storedScheme()))
  const [hint, setHint] = useState(false)
  const fine = useMedia("(hover: hover) and (pointer: fine)")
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
    let armed = false
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      const typing = Boolean(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable))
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
      if (typing || panel.value || openId.value) { armed = false; return }
      const goKey = event.key.toLowerCase()
      if (armed) {
        armed = false
        const dest = GO_HASH[goKey]
        if (dest) { event.preventDefault(); go(dest) }
        return
      }
      if (goKey === "g" && !meta && !event.altKey) { armed = true; return }
      if (event.key === "/") { event.preventDefault(); panel.value = "search"; return }
      if (event.key === "n" || event.key === "N") { event.preventDefault(); panel.value = "new"; return }
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !meta && !event.altKey) {
        event.preventDefault()
        moveList(event.key === "ArrowDown" ? 1 : -1)
        return
      }
      if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !meta && !event.altKey && document.querySelector("[data-board]")) {
        event.preventDefault()
        moveColumn(event.key === "ArrowRight" ? 1 : -1)
        return
      }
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
        if (!row) return
        event.preventDefault()
        const signalId = row.dataset.id
        if (row.classList.contains("signal-row") && signalId) {
          noteDrawerOpener(row)
          openId.value = signalId
          return
        }
        row.click()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  const themeNext = nextThemeMode(scheme, prefersLight())
  const themeLabel = themeNext === "light" ? schemeToLight : themeNext === "dark" ? schemeToDark : schemeToSystem
  const toggleTheme = () => {
    const next = nextThemeMode(storedScheme(), prefersLight())
    try { localStorage.setItem(SCHEME_KEY, next) } catch { /* ignore */ }
    document.documentElement.dataset.theme = schemeChoice(next, prefersLight())
    setScheme(next)
  }
  if (bootState.value === "expired") return <ExpiredLink />
  const productOn = routeKey.value.startsWith("product:")
  const boardOn = routeKey.value === "board" || routeKey.value === "board:roadmap"
  const homeOn = routeKey.value === "home"
  const needsOn = routeKey.value === "needs"
  return (
    <>
      <header class="shell">
        <div class="bar">
          <a class="brand" href="#/" aria-label="OpenBoard Home" title="Home" aria-current={homeOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/") }}>
            <Mark />
            <span class="wordmark">OpenBoard</span>
          </a>
          <nav class="nav-links" aria-label="Surfaces">
            <a class="nav-link" href="#/product/signals" aria-current={productOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/product/signals") }}><Glyph d="M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 10h5v5h-5z" /><span>Product</span></a>
            <a class="nav-link" href="#/board" aria-current={boardOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/board") }}><Glyph d="M4 3v12M9 3v12M14 3v12" /><span>Board</span></a>
            <a class="nav-link" href="#/needs" data-needs aria-current={needsOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/needs") }}>
              <Inbox size={18} aria-hidden="true" />
              <span class="needs-label">Needs me</span>
              {needsCount.value > 0 ? <span class="needs-badge" aria-hidden="true">{needsCount.value}</span> : null}
            </a>
          </nav>
          <span class="screen-title">{routeName.value}</span>
          <div class="grow" />
          <div class="cluster" data-cluster="right">
            <span class="slot slot-new" data-slot="new"><Button textClass="new-label" label={newLabel.value} icon={Plus} variant="accent" onClick={() => { panel.value = "new" }} /></span>
            <button type="button" class="status-ctl slot slot-status" data-slot="status" data-status data-tone={statusTone.value} aria-label={statusText.value} title={statusText.value}>
              <span class="status-dot" aria-hidden="true" />
              <span class="status-text">{statusText.value}</span>
            </button>
            <span class="slot slot-wide" data-slot="agents">
              <Button label="Agents" icon={Bot} iconOnly current={routeKey.value === "agents"} onClick={() => go("#/agents")} />
              {agentRunning.value ? <span class="agent-dot" aria-hidden="true" /> : null}
            </span>
            <span class="slot slot-wide" data-slot="theme"><Button label={themeLabel} icon={scheme === "light" ? Sun : Moon} iconOnly onClick={toggleTheme} /></span>
            <span class="slot slot-search" data-slot="search"><Button label="Search" icon={SearchIcon} iconOnly onClick={() => { panel.value = "search" }} /></span>
          </div>
        </div>
      </header>
      {restarted.value ? <RestartStrip /> : null}
      {offline.value ? <OfflineBanner seconds={retryIn.value} /> : null}
      {statusKind.value === "stopped" ? <StoppedBanner /> : null}
      <main class="screen" data-dim={offline.value ? "true" : undefined}>
        {bootState.value === "loading" && skeletonOn.value ? <Skeleton /> : null}
        {bootState.value === "error" ? <ViewError status={viewErrorStatus.value} path={viewErrorPath.value} /> : null}
        {bootState.value === "ready" && routeKey.value === "home" ? <HomeScreen /> : null}
        {bootState.value === "ready" && routeKey.value === "agents" ? <AgentsScreen /> : null}
        {bootState.value === "ready" && routeKey.value === "needs" ? <Screen /> : null}
        {bootState.value === "ready" && routeKey.value === "states" ? <StatesSheet /> : null}
        {bootState.value === "ready" && !["home", "agents", "needs", "states"].includes(routeKey.value) ? <ScreenView /> : null}
      </main>
      <nav class="bottom" data-bottom aria-label="Primary">
        <a href="#/" aria-current={homeOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/") }}><Home size={18} aria-hidden="true" /><span>Home</span></a>
        <a href="#/product/signals" aria-current={productOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/product/signals") }}><Glyph d="M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 10h5v5h-5z" /><span>Product</span></a>
        <a href="#/board" aria-current={boardOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/board") }}><Glyph d="M4 3v12M9 3v12M14 3v12" /><span>Board</span></a>
        <a href="#/needs" aria-current={needsOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/needs") }}><Inbox size={18} aria-hidden="true" /><span>Needs me</span>{needsCount.value > 0 ? <span class="needs-badge" aria-hidden="true">{needsCount.value}</span> : null}</a>
        <button type="button" aria-label="More" title="More" aria-expanded={menu === "more" ? "true" : "false"} onClick={() => setMenu(menu === "more" ? "" : "more")}><Ellipsis size={18} aria-hidden="true" /><span>More</span></button>
      </nav>
      {menu === "more" ? (
        <ul class="menu" role="menu" style="position:fixed;right:8px;bottom:64px">
          <MenuItem label="Agents" onSelect={() => { setMenu(""); go("#/agents") }} />
          <MenuItem label={themeLabel} onSelect={() => { toggleTheme(); setMenu("") }} />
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
