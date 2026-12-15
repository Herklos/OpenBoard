import { computed, signal } from "@preact/signals"
import { needsCounts } from "../needs-count.ts"

export type ScreenRef = { id: string; title: string; builtin?: string; kind?: string }
export type DomainRow = {
  name: string
  scope?: string
  title: string
  icon?: string
  waiting: number
  defaultNew?: string
  screens: ScreenRef[]
}

export type HomeView = { today?: string; work?: string; pulse?: { domains?: { name: string; waiting?: number }[] } }
export type NeedsView = { items?: { id?: unknown; ageSeconds?: unknown }[]; ids?: string[] }
type InboxView = { items?: { state?: string; targetId?: string }[] }
export type AgentsView = { roles?: { state?: { kind?: string } }[] }

export const routeName = signal("Home")
export const routeKey = signal("home")
export const domains = signal<DomainRow[]>([])
export const domainName = signal("")
export const home = signal<HomeView>({})
export const needs = signal<NeedsView>({})
export const agents = signal<AgentsView>({})
const inbox = signal<InboxView>({})
export const needsCount = computed(() => needsCounts(needs.value.items ?? [], inbox.value, needs.value.ids).active)
export const agentRunning = computed(() => (agents.value.roles ?? []).some((role) => role.state?.kind === "running"))
export const statusText = signal("Offline")
export const statusTone = signal("muted")
export const newLabel = signal("New task")
export const connected = signal(false)

let token = ""
let seq = 0
let timer = 0

function readToken(): string {
  const hash = location.hash.replace(/^#/, "")
  const params = new URLSearchParams(hash)
  const compact = /^t=([^&]*)/.exec(hash)
  const fromHash = compact?.[1] ? decodeURIComponent(compact[1]) : (params.get("t") ?? params.get("token") ?? "")
  if (fromHash) {
    token = fromHash
    try { sessionStorage.setItem("openboard-token", token) } catch { /* private mode */ }
    params.delete("t")
    params.delete("token")
    const next = params.toString()
    history.replaceState(null, "", location.pathname + location.search + (next ? `#${next}` : ""))
    return token
  }
  try { token = sessionStorage.getItem("openboard-token") ?? "" } catch { token = "" }
  return token
}

async function api(path: string): Promise<unknown> {
  const headers = new Headers()
  if (token) headers.set("Authorization", `Bearer ${token}`)
  const res = await fetch(path, { headers })
  if (!res.ok) throw new Error(String(res.status))
  return res.json()
}

function labelFor(kind: string | undefined): string {
  if (kind === "spec" || kind === "spec_row") return "New spec"
  if (kind === "epic") return "New epic"
  return "New task"
}

function titleOf(name: string, title?: string): string {
  const text = title?.trim()
  if (text) return text
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : "Domain"
}

function applyRoute(rows: DomainRow[]): void {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""))
  const screen = params.get("screen")
  const globals: Record<string, string> = { home: "Home", needs: "Needs me", activity: "Activity", stats: "Stats", agents: "Agents" }
  if (screen && globals[screen]) {
    routeKey.value = screen
    routeName.value = globals[screen]
    domainName.value = params.get("domain") || rows.find((row) => row.scope !== "global")?.name || ""
    const domain = rows.find((row) => row.name === domainName.value)
    newLabel.value = labelFor(domain?.defaultNew)
    return
  }
  const picked = rows.find((row) => row.name === params.get("domain")) ?? rows.find((row) => row.scope !== "global") ?? rows[0]
  domainName.value = picked?.name ?? ""
  const tab = picked?.screens.find((item) => item.id === params.get("dscreen")) ?? picked?.screens[0]
  routeKey.value = tab ? `domain:${picked?.name}:${tab.id}` : "home"
  routeName.value = tab?.title ?? "Home"
  newLabel.value = labelFor(tab?.kind ?? picked?.defaultNew)
}

function statusFrom(snap: { journal?: string; runner?: { state?: string; why?: string } }, rejected: number, running: number): void {
  const why = snap.runner?.why ?? ""
  if (!connected.value) { statusText.value = "Offline"; statusTone.value = "muted"; return }
  if (snap.journal === "stopped" && /usage|limit/i.test(why)) { statusText.value = "Stopped: usage limit"; statusTone.value = "warn"; return }
  if (snap.journal !== "live") { statusText.value = "Offline"; statusTone.value = "muted"; return }
  if (rejected > 0) { statusText.value = `${rejected} rejected`; statusTone.value = "danger"; return }
  if (snap.runner?.state === "on") { statusText.value = `Running · ${running}`; statusTone.value = "ok"; return }
  statusText.value = "Offline"
  statusTone.value = "muted"
}

export async function refresh(): Promise<void> {
  if (!token) { connected.value = false; statusText.value = "Offline"; return }
  try {
    const [snap, inboxView, pulse] = await Promise.all([
      api("/api/snapshot") as Promise<{ seq?: number; journal?: string; runner?: { state?: string; why?: string }; views?: Record<string, unknown> }>,
      api("/api/inbox") as Promise<InboxView>,
      api("/api/pulse") as Promise<{ domains?: { name: string; waiting?: number }[] }>,
    ])
    connected.value = true
    seq = snap.seq ?? seq
    const view = snap.views ?? {}
    const domainView = view.domains as { items?: { name: string; scope?: string; title?: string; icon?: string; badge?: number; default_new?: string; screens?: { id: string; title?: string; builtin?: string; new?: { kind?: string } }[] }[] } | undefined
    const waiting = new Map((pulse.domains ?? []).map((row) => [row.name, row.waiting ?? 0]))
    const rows: DomainRow[] = (domainView?.items ?? []).map((row) => ({
      name: row.name,
      scope: row.scope,
      title: titleOf(row.name, row.title),
      icon: row.icon,
      waiting: waiting.get(row.name) ?? 0,
      defaultNew: row.default_new,
      screens: (row.screens ?? []).filter((screen) => screen.builtin !== "agents" && screen.builtin !== "home").map((screen) => ({
        id: screen.id,
        title: screen.title || screen.id,
        builtin: screen.builtin,
        kind: screen.new?.kind,
      })),
    }))
    domains.value = rows
    const homeView = (typeof view.home === "object" && view.home ? view.home : {}) as HomeView
    home.value = {
      ...homeView,
      ...(typeof view.today === "string" && homeView.today === undefined ? { today: view.today } : {}),
      ...(typeof view.work === "string" && homeView.work === undefined ? { work: view.work } : {}),
      pulse,
    }
    needs.value = (view.needs as NeedsView | undefined) ?? { items: [] }
    inbox.value = inboxView
    agents.value = (view.agents as AgentsView | undefined) ?? { roles: [] }
    const running = (agents.value.roles ?? []).filter((role) => role.state?.kind === "running").length
    const rejected = (inboxView.items ?? []).filter((item) => item.state === "refused").length
    applyRoute(rows)
    statusFrom(snap, rejected, running)
  } catch {
    connected.value = false
    statusText.value = "Offline"
    statusTone.value = "muted"
  }
}

async function stream(): Promise<void> {
  if (!token) return
  try {
    const res = await fetch(`/api/stream?after=${seq}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok || !res.body) throw new Error("stream")
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      buf += decoder.decode(chunk.value, { stream: true })
      const parts = buf.split("\n\n")
      buf = parts.pop() ?? ""
      if (parts.some((part) => /event: (changed|reset|inbox|activity)/.test(part))) void refresh()
    }
  } catch { /* reconnect below */ }
  window.clearTimeout(timer)
  timer = window.setTimeout(() => { void stream() }, 1500)
}

export function boot(): void {
  readToken()
  const onHash = () => { applyRoute(domains.value); void refresh() }
  window.addEventListener("hashchange", onHash)
  void refresh().finally(() => { void stream() })
}

export function go(hash: string): void {
  if (location.hash === hash) applyRoute(domains.value)
  else location.hash = hash
}
