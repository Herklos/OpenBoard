import { useEffect, useRef, useState } from "preact/hooks"
import { Bot, Ellipsis, Home, Inbox, Plus, Search as SearchIcon, X } from "lucide-preact"
import { HELP_GROUPS, helpHint, helpNote, helpTitle } from "../text.ts"
import { bootState, go, home, liveAgents, needs, needsCount, newLabel, offline, openId, panel, restarted, retryIn, routeKey, routeName, shellStatus, skeletonOn, statusKind, viewErrorPath, viewErrorStatus, writeMode } from "./data.ts"
import { stallActive } from "./stall/copy.ts"
import { StallStrip } from "./stall/strip.tsx"
import { limitRaise, stallHeld } from "./stall/hold.ts"
import { useStallNarration } from "./stall/live.tsx"

import { stuckOrder } from "./stall/order.ts"
import { asBlockers } from "./stall/types.ts"
import { needSection, type NeedRow } from "./model.ts"
import { agentPill, limitBack } from "./states.ts"
import { HomeScreen } from "./home.tsx"
import { ScreenView } from "./screens.tsx"
import { Screen } from "./screen.tsx"
import { Composer } from "./composer/composer.tsx"
import { readOnlyReason } from "../text.ts"
import { CardDrawer, openFromHash } from "./card-drawer.tsx"
import { openSession } from "./route.ts"
import { isOrchestratorShortcut } from "./orchestrator-model.ts"
import { noteDrawerOpener } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import { Dialog } from "./ui/dialog.tsx"
import { MenuItem } from "./ui/menu.tsx"
import { ToastHost } from "./ui/toast.tsx"
import { LiveRegion } from "./ui/use-action.tsx"
import { ExpiredLink, OfflineBanner, RestartStrip, Skeleton, StatesSheet, StoppedBanner, ViewError, loadScreen } from "./states.tsx"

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

function Gear() {
  return <Glyph d="M9 6.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM9 2.2v2.2M9 13.6V16M2.2 9h2.2M13.6 9H16M4.1 4.1l1.6 1.6M12.3 12.3l1.6 1.6M13.9 4.1l-1.6 1.6M5.7 12.3l-1.6 1.6" />
}

const SettingsScreen = loadScreen(() => import("./settings.tsx").then((mod) => ({ default: mod.SettingsScreen })))
const AgentsScreen = loadScreen(() => import("./agents.tsx").then((mod) => ({ default: mod.AgentsScreen })))
const Search = loadScreen(() => import("./search.tsx").then((mod) => ({ default: mod.Search })), "quiet")
const Orchestrator = loadScreen(() => import("./orchestrator.tsx").then((mod) => ({ default: mod.Orchestrator })), "quiet")
const AgentsPop = loadScreen(() => import("./stall/agents-pop.tsx").then((mod) => ({ default: mod.AgentsPop })), "quiet")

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
  const [menu, setMenu] = useState<"more" | "agents" | "">("")
  const menuRef = useRef(menu)
  menuRef.current = menu
  const [hint, setHint] = useState(false)
  const fine = useMedia("(hover: hover) and (pointer: fine)")
  useStallNarration()
  useEffect(() => {
    openFromHash()
    const openAgents = () => setMenu("agents")
    window.addEventListener("hashchange", openFromHash)
    window.addEventListener("popstate", openFromHash)
    window.addEventListener("openboard-agents", openAgents)
    return () => { window.removeEventListener("hashchange", openFromHash); window.removeEventListener("popstate", openFromHash); window.removeEventListener("openboard-agents", openAgents) }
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
      if (document.querySelector("[data-switch-pop]")) return
      const typing = Boolean(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable))
      const meta = event.metaKey || event.ctrlKey
      const metaK = meta && event.key.toLowerCase() === "k"
      if (event.key === "Escape") {
        if (menuRef.current === "agents" && !panel.value && !openId.value) { event.preventDefault(); event.stopPropagation(); setMenu(""); return }
        setMenu(""); panel.value = ""; if (!event.defaultPrevented) clearList(); return
      }
      if (menuRef.current === "agents" && event.key === "Tab" && !panel.value) {
        const root = document.querySelector("[data-agents-pop]")
        const list = [...(root?.querySelectorAll<HTMLElement>("button:not(:disabled), a") ?? [])]
        if (root && !root.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? list[list.length - 1] : list[0])?.focus(); return }
        if (!root || !list.length) return
        const first = list[0]!
        const last = list[list.length - 1]!
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
      }
      if (metaK) { event.preventDefault(); panel.value = "search"; return }
      const logOpen = openId.value || openSession.value
      if (menuRef.current === "agents" && !panel.value && !logOpen && document.querySelector("[data-agents-pop]") && !meta && ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "j", "k", "n", "N", "/", "a", "d", "c", "A", "D", "C"].includes(event.key)) { event.stopPropagation(); return }
      if (!typing && !logOpen && !meta && !event.altKey && event.key === "?" && finePointer() && (panel.value === "" || panel.value === "help")) {
        event.preventDefault()
        panel.value = panel.value === "help" ? "" : "help"
        return
      }
      if (isOrchestratorShortcut(event)) { event.preventDefault(); noteDrawerOpener(document.activeElement); panel.value = "orchestrator"; return }
      if (typing || panel.value || logOpen) { armed = false; return }
      const goKey = event.key.toLowerCase()
      if (armed) {
        armed = false
        const dest = GO_HASH[goKey]
        if (dest) { event.preventDefault(); go(dest) }
        return
      }
      if (goKey === "g" && !meta && !event.altKey) { armed = true; return }
      if (event.key === "/") { event.preventDefault(); panel.value = "search"; return }
      if (event.key === "n" || event.key === "N") { event.preventDefault(); if (writeMode.value) panel.value = "new"; return }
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
        if (menuRef.current === "agents" && document.querySelector("[data-agents-pop]")?.contains(document.activeElement)) return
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
    const guard = (event: KeyboardEvent) => {
      if (menuRef.current !== "agents" || panel.value || openId.value || event.metaKey || event.ctrlKey || !document.querySelector("[data-agents-pop]")) return
      if (["a", "d", "c"].includes(event.key.toLowerCase())) event.stopPropagation()
    }
    window.addEventListener("keydown", guard, true)
    window.addEventListener("keydown", onKey)
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keydown", guard, true) }
  }, [])
  if (bootState.value === "expired") return <ExpiredLink />
  const productOn = routeKey.value.startsWith("product:")
  const boardOn = routeKey.value === "board" || routeKey.value === "board:roadmap"
  const homeOn = routeKey.value === "home"
  const needsOn = routeKey.value === "needs"
  const agentsOn = routeKey.value === "agents"
  const settingsOn = routeKey.value === "settings"
  const why = liveAgents.value.find((agent) => agent.reason === "quota_paused")?.why
  const usage = shellStatus.value.usage
  const blockers = asBlockers(shellStatus.value.blockers ?? needs.value?.blockers)
  const readyBlocked = blockers.reduce((sum, row) => Math.max(sum, row.readyBlockedCount), 0)
  const pill = agentPill({ ...shellStatus.value, failures: home.value.todayFacts?.failures ?? 0, back: limitBack(why, usage), blockers, readyBlocked })
  const runningNow = shellStatus.value.running
  const showStall = !offline.value && statusKind.value !== "stopped" && (stallHeld.value || runningNow === 0 && (stallActive(blockers, runningNow) || limitRaise.value !== null))
  const badgeCount = needsCount.value + shellStatus.value.rejected
  const needItems = needs.value.items ?? []
  const stuckNow = stuckOrder(needItems as NeedRow[], blockers).length
  const approvals = needItems.filter((item) => needSection(item as never) === "approval").length
  const rejectedN = shellStatus.value.rejected
  const unacked = needs.value.settled?.unacked ?? 0
  const needsName = `: ${stuckNow} stuck now, ${approvals} approvals, ${rejectedN} rejected ${rejectedN === 1 ? "file" : "files"}${unacked > 0 ? `, ${unacked} settled without you` : ""}`
  const suggestionCount = needs.value.suggestions?.count ?? 0
  const needsDetail = suggestionCount > 0 ? `: ${(needs.value.items ?? []).length} cards, ${suggestionCount} suggestions` : ""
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
              <span class="needs-label">Needs me</span><span class="vh">{needsName}{needsDetail}</span>
              {badgeCount > 0 ? <span class="needs-badge" data-tone={stuckNow > 0 ? "warn" : undefined} aria-hidden="true">{badgeCount}</span> : null}
            </a>
          </nav>
          <span class="screen-title">{routeName.value}</span>
          <div class="grow" />
          <div class="cluster" data-cluster="right">
            <span class="slot slot-search" data-slot="search"><Button label="Search" icon={SearchIcon} iconOnly onClick={() => { panel.value = "search" }} /></span>
            <span class="slot slot-new" data-slot="new"><Button textClass="new-label" label={newLabel.value} icon={Plus} variant="accent" disabled={!writeMode.value} title={writeMode.value ? newLabel.value : readOnlyReason} onClick={() => { if (writeMode.value) panel.value = "new" }} /></span>
            <span class="slot slot-agents" data-slot="agents">
              <button type="button" class="agents-pill" data-kind={pill.kind} data-tone={pill.tone} data-status aria-label={pill.aria} title={pill.label} aria-haspopup="dialog" aria-expanded={menu === "agents" ? "true" : "false"} aria-current={agentsOn ? "page" : undefined} onClick={() => setMenu(menu === "agents" ? "" : "agents")}>
                <Bot size={16} aria-hidden="true" />
                <span class="agents-mark mark" data-mark={pill.mark === "octagon" ? "stop" : pill.mark === "limit" ? "clock" : pill.mark} data-degraded={pill.degraded ? "" : undefined} aria-hidden="true" />
                <span class="agents-words">{pill.label}</span>
                {pill.count ? <span class="agents-count">{pill.count}</span> : null}
              </button>
              {menu === "agents" ? <AgentsPop pill={pill} onClose={() => setMenu("")} /> : null}
            </span>
            <span class="slot slot-wide" data-slot="settings"><button type="button" class="btn btn-ghost btn-icon" aria-label="Settings" title="Settings" aria-current={settingsOn ? "page" : undefined} onClick={() => go("#/settings")}><Gear /></button></span>
          </div>
        </div>
      </header>
      {restarted.value && !offline.value && statusKind.value !== "stopped" && !showStall ? <RestartStrip /> : null}
      {offline.value ? <OfflineBanner seconds={retryIn.value} /> : null}
      {statusKind.value === "stopped" ? <StoppedBanner /> : null}
      {showStall ? <StallStrip /> : null}
      <main class="screen" data-dim={offline.value ? "true" : undefined}>
        {bootState.value === "loading" && skeletonOn.value ? <Skeleton /> : null}
        {bootState.value === "error" ? <ViewError status={viewErrorStatus.value} path={viewErrorPath.value} /> : null}
        {bootState.value === "ready" && routeKey.value === "home" ? <HomeScreen /> : null}
        {bootState.value === "ready" && routeKey.value === "agents" ? <AgentsScreen /> : null}
        {bootState.value === "ready" && routeKey.value === "settings" ? <SettingsScreen /> : null}
        {bootState.value === "ready" && routeKey.value === "needs" ? <Screen /> : null}
        {bootState.value === "ready" && routeKey.value === "states" ? <StatesSheet /> : null}
        {bootState.value === "ready" && !["home", "agents", "needs", "states", "settings"].includes(routeKey.value) ? <ScreenView /> : null}
      </main>
      <nav class="bottom" data-bottom aria-label="Primary">
        <a href="#/" aria-current={homeOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/") }}><Home size={18} aria-hidden="true" /><span>Home</span></a>
        <a href="#/product/signals" aria-current={productOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/product/signals") }}><Glyph d="M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 10h5v5h-5z" /><span>Product</span></a>
        <a href="#/board" aria-current={boardOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/board") }}><Glyph d="M4 3v12M9 3v12M14 3v12" /><span>Board</span></a>
        <a href="#/needs" aria-current={needsOn ? "page" : undefined} onClick={(event) => { event.preventDefault(); go("#/needs") }}><Inbox size={18} aria-hidden="true" /><span>Needs me</span><span class="vh">{needsName}{needsDetail}</span>{badgeCount > 0 ? <span class="needs-badge" data-tone={stuckNow > 0 ? "warn" : undefined} aria-hidden="true">{badgeCount}</span> : null}</a>
        <button type="button" aria-label="More" title="More" aria-expanded={menu === "more" ? "true" : "false"} onClick={() => setMenu(menu === "more" ? "" : "more")}><Ellipsis size={18} aria-hidden="true" /><span>More</span></button>
      </nav>
      {menu === "more" ? (
        <ul class="menu" role="menu" style="position:fixed;right:8px;bottom:64px">
          <MenuItem label="Activity" onSelect={() => { setMenu(""); go("#/activity") }} />
          <MenuItem label="Stats" onSelect={() => { setMenu(""); go("#/stats") }} />
          <MenuItem label="Settings" onSelect={() => { setMenu(""); go("#/settings") }} />
        </ul>
      ) : null}
      {panel.value === "search" ? <Search onClose={() => { panel.value = "" }} /> : null}
      {panel.value === "help" ? <Shortcuts onClose={() => { panel.value = "" }} /> : null}
      {hint && fine ? <p class="list-hint">{helpHint}</p> : null}
      {panel.value === "orchestrator" ? <Orchestrator onClose={() => { panel.value = "" }} /> : null}
      {panel.value === "new" ? <Composer onClose={() => { panel.value = "" }} /> : null}
      {openId.value || openSession.value ? <CardDrawer id={openId.value} onClose={() => { openId.value = "" }} /> : null}
      <ToastHost />
      <LiveRegion />
    </>
  )
}
