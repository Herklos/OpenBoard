import { computed, signal } from "@preact/signals"
import { actionPostResult } from "./ui/action-response.ts"
import { needsCounts } from "../needs-count.ts"
import type { TodayFacts } from "../live.ts"
import type { SetupPayload } from "./model.ts"
import { agentSearchMeta } from "./model.ts"
import { pushLiveEvent, type LiveAgent, type LiveEvent } from "./present.ts"
import { takeLog } from "./log/bus.ts"
import { canonicalHash, resolveRoute, takeHashToken } from "./route.ts"
import { refusedRows, type RefusedFile } from "./rejected/model.ts"
import { showSkeleton, statusPill, type StatusInput, SKELETON_AFTER_MS } from "./states.ts"

export type ScreenRef = { id: string; title: string; builtin?: string; kind?: string; statuses?: string[] }
export type DomainRow = {
  name: string
  scope?: string
  title: string
  icon?: string
  waiting: number
  defaultNew?: string
  owns?: string[]
  screens: ScreenRef[]
}

export type HealthCheck = { id: string; label: string; state: string; sentence: string }
export type NextItem = { id: string; title: string; role: string | null; reason: string }
export type Handoff = { id: string; title: string; role: string; at: string; text: string }
export type NeedItem = {
  id?: string
  title?: string
  summary?: string
  decision?: string
  kind?: string
  ageSeconds?: number
  domain?: string | null
  gate?: boolean
  blockers?: unknown[]
  submitter?: { role?: string } | null
  owner_role?: string
  waitingReason?: { kind?: string }
  question?: { ref?: number; text?: string; askedBy?: string; route?: string; why?: string }
}
export type ActivityEvent = { ts?: string; verb?: string; sentence?: string; actor?: string; record?: string | null }
export type HomeView = {
  today?: string
  work?: string
  pulse?: { domains?: { name?: string; waiting?: number }[] }
  health?: { tag: string; checks: HealthCheck[]; blockers?: unknown[] }
  nextUp?: { items: NextItem[] }
  latestHandoff?: Handoff
  todayFacts?: TodayFacts
}
export type NeedsView = {
  items?: NeedItem[]
  ids?: string[]; contextDraft?: { id: string; count: number }; suggestions?: { count: number; refs: string[]; oldest: string | null }
  latestHandoff?: Handoff
  usageStop?: { stopped?: boolean; key?: string; used?: number; limit?: number }
  blockers?: unknown[]
  settled?: { mode?: "owner" | "planner_first"; unacked?: number; rows?: { seq: number; id: string; title?: string; ref?: number; question?: string; answer?: string; askedBy?: string; model?: string; at?: string; state?: "open" | "fine" | "overruled"; overruledText?: string; canSendBack?: boolean; cardPhase?: string }[]; stats?: { asked?: number; settled?: number; escalated?: number; overruled?: number; overruleRate?: number }; week?: { settled?: number; overruled?: number; overruleRate?: number } }
}
export type InboxItem = {
  requestId: string
  action: string
  targetId?: string
  state?: string
  sentBack?: boolean
  ageMs?: number
  file?: string
  path?: string
  createdAt?: string
  error?: { code?: string; message?: string; next?: string }
}
export type { RefusedFile }
type InboxView = { writer?: { alive?: boolean }; items?: InboxItem[] }
export type AgentsView = { roles?: { role?: string; model?: string; state?: { kind?: string }; startsToday?: number; dailyLimit?: number }[] }

export const routeName = signal("Home")
export const routeKey = signal("home")
export const domains = signal<DomainRow[]>([])
export const domainName = signal("")
export const home = signal<HomeView>({})
export const setup = signal<SetupPayload | null>(null)
export const setupHold = signal(false)
export const needs = signal<NeedsView>({})
export const agents = signal<AgentsView>({})
export const liveAgents = signal<LiveAgent[]>([])
export const activityEvents = signal<ActivityEvent[]>([])
export const runner = signal<{ state?: string; why?: string }>({})
const inbox = signal<InboxView>({})
export const needsCount = computed(() => needsCounts(needs.value.items ?? [], inbox.value, needs.value.ids).active)
export const agentRunning = computed(() =>
  (agents.value.roles ?? []).some((role) => role.state?.kind === "running") || liveAgents.value.some((agent) => agent.state === "running"))
export const statusText = signal("Offline")
export const statusShort = signal("Offline")
export const statusKind = signal("offline")
export const statusTone = signal("muted")
const offlineShell: StatusInput = { connected: false, journalLive: false, runnerOn: false, usage: false, rejected: 0, running: 0 }
export const shellStatus = signal<StatusInput>(offlineShell)
export const newLabel = signal("New task")
export const connected = signal(false)
export const revision = signal(0)
export const writeMode = signal(false)
export const panel = signal<"" | "search" | "new" | "help" | "orchestrator">("")
export const openId = signal(""), openSession = signal("")
export const composerParent = signal("")
export const composerSeed = signal("")
export type BoardCard = { id: string; title: string; state?: string }
export type AgentHit = { id: string; title: string; record?: string; meta?: string }
export type EventHit = { id: string; title: string; group: "events"; record?: string; role?: string; at?: string }
export const boardCards = signal<BoardCard[]>([])
export const agentHits = signal<AgentHit[]>([])
export const eventHits = signal<EventHit[]>([])
export const inboxRefused = signal<RefusedFile[]>([])
export const inboxItems = signal<InboxItem[]>([])
export const writerAlive = signal(false)
export const bootState = signal<"loading" | "ready" | "error" | "expired">("loading")
export const skeletonOn = signal(false)
export const offline = signal(false)
export const retryIn = signal(4)
export const restarted = signal(false)
export const viewErrorStatus = signal(0)
export const viewErrorPath = signal("/api/snapshot")
const hadSnapshot = signal(false)
let bootAt = 0
export const liveEvents = signal<{ card?: string; seq: number; t: string; session?: string; verb: string; target?: string; durationMs?: number; kind?: string }[]>([])

export let token = ""
let seq = 0
let timer = 0
let retryTimer = 0, retryMs = 0

function readToken(): string {
  const taken = takeHashToken(location.hash)
  if (taken.token) {
    token = taken.token
    try { sessionStorage.setItem("openboard-token", token) } catch { /* private mode */ }
    if (taken.hash !== location.hash) history.replaceState(null, "", location.pathname + location.search + taken.hash)
    return token
  }
  try { token = sessionStorage.getItem("openboard-token") ?? "" } catch { token = "" }
  return token
}

export async function getJson(path: string, init?: RequestInit): Promise<unknown> {
  const headers = new Headers(init?.headers)
  if (token) headers.set("Authorization", `Bearer ${token}`)
  const res = await fetch(path, { ...init, headers })
  const text = await res.text()
  if (!res.ok) { const error = new Error(String(res.status)) as Error & { keepDays?: number }; if (res.status === 404 && text) try { const days = JSON.parse(text).keepDays; if (typeof days === "number") error.keepDays = days } catch { /* status is enough */ } throw error }
  return text ? JSON.parse(text) as unknown : {}
}

function api(path: string, init?: RequestInit): Promise<unknown> {
  return getJson(path, init)
}

export async function cancelQueued(requestId: string): Promise<void> {
  const headers = new Headers()
  if (token) headers.set("Authorization", `Bearer ${token}`)
  await fetch(`/api/inbox/${encodeURIComponent(requestId)}`, { method: "DELETE", headers })
  void refresh()
}

async function rejectedGesture(requestId: string, method: string, suffix: string): Promise<void> {
  const headers = new Headers()
  if (token) headers.set("Authorization", `Bearer ${token}`)
  const url = `/api/inbox/rejected/${encodeURIComponent(requestId)}${suffix}`
  try { await fetch(url, { method, headers }) } catch { await new Promise((resolve) => setTimeout(resolve, 150)); await fetch(url, { method, headers }) }
  void refresh()
}

export function retryRejected(requestId: string): Promise<void> {
  return rejectedGesture(requestId, "POST", "/retry")
}

export function dismissRejected(requestId: string): Promise<void> {
  return rejectedGesture(requestId, "DELETE", "")
}

export async function postAction(payload: Record<string, unknown>, opts?: { refresh?: boolean }): Promise<{ status: number; outcome: string; queued: string; warning?: string; code?: string; sentence?: string; next?: string; requestId?: string }> {
  const headers = new Headers({ "Content-Type": "application/json" })
  if (token) headers.set("Authorization", `Bearer ${token}`)
  const res = await fetch("/api/action", { method: "POST", headers, body: JSON.stringify(payload) })
  const result = await actionPostResult(res)
  if (result.status === 202 && opts?.refresh !== false) void refresh()
  return result
}

export async function loadRecord(id: string): Promise<Record<string, unknown> | null> {
  return await api(`/api/record/${encodeURIComponent(id)}`) as Record<string, unknown>
}

export async function loadCardEvents(id: string, after?: number): Promise<{ events: { seq: number; t: string; session?: string; verb: string; target?: string; durationMs?: number; kind?: string }[]; next?: number; truncated?: boolean }> {
  const query = after === undefined ? "" : `?after=${after}&limit=100`
  return await api(`/api/cards/${encodeURIComponent(id)}/events${query}`) as { events: { seq: number; t: string; session?: string; verb: string; target?: string; durationMs?: number; kind?: string }[]; next?: number; truncated?: boolean }
}

let routeApplied = false

function newKindLabel(kind?: string): string {
  return kind === "epic" ? "New epic" : kind === "idea" ? "New signal" : kind === "decision" ? "New decision" : kind === "task" ? "New task" : "New"
}

function domainTitle(name: string, title?: string): string {
  return title?.trim() || (name ? name.charAt(0).toUpperCase() + name.slice(1) : "Domain")
}

function applyRoute(rows: DomainRow[]): void {
  const next = resolveRoute(location.hash, rows, routeApplied ? { key: routeKey.value, domain: domainName.value } : null)
  routeApplied = true
  routeKey.value = next.key
  routeName.value = next.name
  domainName.value = next.domain
  newLabel.value = newKindLabel(next.newKind)
  const nextHash = canonicalHash(location.hash, next.key)
  if (nextHash !== location.hash) history.replaceState(null, "", `${location.pathname}${location.search}${nextHash}`)
}

function statusFrom(snap: { journal?: string; runner?: { state?: string; why?: string } }, rejected: number, running: number, usage: boolean, blocked: number, quota: string | undefined, blockers: unknown[], shell?: { pausedProviders?: StatusInput["pausedProviders"]; overrides?: StatusInput["overrides"] }): void {
  const input: StatusInput = {
    connected: connected.value,
    journalLive: snap.journal === "live",
    runnerOn: snap.runner?.state === "on",
    usage,
    rejected,
    running,
    blocked,
    blockers,
    ...(quota ? { quota } : {}),
    ...(shell?.pausedProviders ? { pausedProviders: shell.pausedProviders } : {}),
    ...(shell?.overrides ? { overrides: shell.overrides } : {}),
  }
  shellStatus.value = input
  const pill = statusPill(input)
  statusText.value = pill.text
  statusShort.value = pill.short
  statusKind.value = pill.kind
  statusTone.value = pill.kind === "running" || pill.kind === "idle" ? "ok" : pill.kind === "rejected" ? "danger" : pill.kind === "offline" ? "muted" : "warn"
}

function failRefresh(error: unknown): void {
  const status = Number((error as Error).message)
  if (status === 401) {
    bootState.value = "expired"; clearTimeout(retryTimer); retryMs = 0
    connected.value = false
    skeletonOn.value = false
    return
  }
  if (!hadSnapshot.value) {
    bootState.value = "error"
    viewErrorStatus.value = Number.isFinite(status) ? status : 0
    viewErrorPath.value = "/api/snapshot"
    skeletonOn.value = false
    connected.value = false
    return
  }
  offline.value = true
  connected.value = false
  shellStatus.value = offlineShell
  const offlinePill = statusPill(shellStatus.value)
  statusText.value = offlinePill.text
  statusShort.value = offlinePill.short
  statusKind.value = offlinePill.kind
  statusTone.value = "muted"
  clearTimeout(retryTimer); retryMs = retryMs ? Math.min(4000, retryMs * 2) : 400; retryTimer = window.setTimeout(() => { void refresh() }, retryMs)
}

export async function refresh(): Promise<void> {
  if (!token) { clearTimeout(retryTimer); retryMs = 0; bootState.value = "expired"; connected.value = false; statusText.value = "Offline"; statusShort.value = "Offline"; statusKind.value = "offline"; shellStatus.value = offlineShell; skeletonOn.value = false; return }
  clearTimeout(retryTimer)
  try {
    const [snap, inboxView, pulse, agentBody] = await Promise.all([
      getJson("/api/snapshot") as Promise<{ seq?: number; journal?: string; runner?: { state?: string; why?: string }; views?: Record<string, unknown> }>,
      getJson("/api/inbox") as Promise<InboxView>,
      getJson("/api/pulse") as Promise<{ domains?: { name: string; waiting?: number }[] }>,
      getJson("/api/agents") as Promise<{ agents?: LiveAgent[] }>,
    ])
    if ((snap as { error?: string }).error) throw new Error("500")
    connected.value = true
    offline.value = false; clearTimeout(retryTimer); retryMs = 0
    restarted.value = false
    hadSnapshot.value = true
    bootState.value = "ready"
    skeletonOn.value = false
    seq = snap.seq ?? seq
    const view = snap.views ?? {}
    const domainView = view.domains as { items?: { name: string; scope?: string; title?: string; icon?: string; badge?: number; default_new?: string; owns?: string[]; screens?: { id: string; title?: string; builtin?: string; statuses?: string[]; new?: { kind?: string } }[] }[] } | undefined
    const waiting = new Map((pulse.domains ?? []).map((row) => [row.name, row.waiting ?? 0]))
    const rows: DomainRow[] = (domainView?.items ?? []).map((row) => ({
      name: row.name,
      scope: row.scope,
      title: domainTitle(row.name, row.title),
      icon: row.icon,
      waiting: waiting.get(row.name) ?? 0,
      defaultNew: row.default_new,
      owns: row.owns,
      screens: (row.screens ?? []).filter((screen) => screen.builtin !== "agents").map((screen) => ({
        id: screen.id,
        title: screen.title || screen.id,
        builtin: screen.builtin,
        kind: screen.new?.kind,
        ...(screen.statuses?.length ? { statuses: screen.statuses } : {}),
      })),
    }))
    domains.value = rows
    const homeView = (typeof view.home === "object" && view.home ? view.home : {}) as HomeView
    const needsView = (view.needs as NeedsView | undefined) ?? { items: [] }
    const health = view.health as HomeView["health"]
    const nextUp = view.nextUp as HomeView["nextUp"]
    const todayFactsView = view.todayFacts as TodayFacts | undefined
    const setupView = (view as { setup?: SetupPayload }).setup
    setup.value = setupView && typeof setupView === "object" ? setupView : null
    if (setupView?.dismissed) setupHold.value = true
    home.value = {
      ...homeView,
      ...(typeof view.today === "string" && homeView.today === undefined ? { today: view.today } : {}),
      ...(typeof view.work === "string" && homeView.work === undefined ? { work: view.work } : {}),
      pulse,
      ...(health ? { health } : {}),
      ...(nextUp ? { nextUp } : {}),
      ...(needsView.latestHandoff ? { latestHandoff: needsView.latestHandoff } : {}),
      ...(todayFactsView ? { todayFacts: todayFactsView } : {}),
    }
    needs.value = needsView
    inbox.value = inboxView
    writeMode.value = (snap as { write?: boolean }).write === true
    const columnLabel: Record<string, string> = {
      queued: "Queued", in_progress: "In progress", in_review: "In review", needs_you: "Needs you", done: "Done", held: "Held", failed: "Failed",
    }
    const columns = (view.board as { columns?: { id?: string; cards?: BoardCard[] }[] } | undefined)?.columns ?? []
    const cards: BoardCard[] = []
    for (const column of columns) {
      const state = columnLabel[String(column.id ?? "")]
      for (const card of column.cards ?? []) if (card?.id) cards.push({ id: String(card.id), title: String(card.title ?? ""), ...(state ? { state } : {}) })
    }
    boardCards.value = cards
    const roles = ((view.agents as { roles?: { role?: string; held?: { id?: string } | null }[] } | undefined)?.roles ?? [])
    const liveByRole = new Map((Array.isArray(agentBody.agents) ? agentBody.agents : []).map((agent) => [agent.role, agent]))
    agentHits.value = roles.filter((role) => role.role).map((role) => ({
      id: String(role.role),
      title: String(role.role),
      meta: agentSearchMeta(liveByRole.get(String(role.role))),
      ...(role.held?.id ? { record: String(role.held.id) } : {}),
    }))
    const activity = view.activity as { events?: { record?: string; title?: string; sentence?: string; verb?: string; actor?: string; ts?: string }[]; feed?: { key?: string; sentence?: string; card?: string; verb?: string; role?: string; ts?: string }[] } | undefined
    const fromFeed = activity?.feed ?? []
    const raw = (fromFeed.length ? fromFeed : (activity?.events ?? [])).slice(0, 80)
    eventHits.value = raw.map((row, index) => {
      const rec = row as Record<string, string | undefined>
      const verb = rec.verb || ""
      const sentence = rec.sentence || rec.title || verb || "Event"
      const record = rec.card || rec.record || ""
      const role = rec.role || rec.actor || ""
      const at = rec.ts || ""
      return { id: String(rec.key || record || index), title: record ? `${record} · ${sentence}` : sentence, group: "events" as const, ...(record ? { record } : {}), ...(role ? { role } : {}), ...(at ? { at } : {}) }
    })
    inboxItems.value = inboxView.items ?? []
    writerAlive.value = inboxView.writer?.alive === true
    inboxRefused.value = refusedRows(inboxView.items ?? [])
    agents.value = (view.agents as AgentsView | undefined) ?? { roles: [] }
    liveAgents.value = Array.isArray(agentBody.agents) ? agentBody.agents : []
    activityEvents.value = ((view.activity as { events?: ActivityEvent[] } | undefined)?.events ?? []).slice(-40)
    runner.value = snap.runner ?? {}
    const running = (agents.value.roles ?? []).filter((role) => role.state?.kind === "running").length
    const rejected = (inboxView.items ?? []).filter((item) => item.state === "refused").length
    const usage = needsView.usageStop?.stopped === true || /usage stop/i.test(snap.runner?.why ?? "")
    const blocked = (needsView.items ?? []).filter((item) => item.waitingReason?.kind === "guard").length
    const quota = liveAgents.value.find((agent) => agent.reason === "quota_paused")?.provider
    const healthBlockers = health?.blockers
    const shell = (snap as { shellStatus?: { pausedProviders?: StatusInput["pausedProviders"]; overrides?: StatusInput["overrides"]; blockers?: unknown[] } }).shellStatus
    const blockers = healthBlockers?.length ? healthBlockers : shell?.blockers?.length ? shell.blockers : needs.value?.blockers ?? []
    applyRoute(rows)
    statusFrom(snap, rejected, running, usage, blocked, quota, blockers, shell)
    revision.value += 1
  } catch (error) {
    const before = statusText.value
    failRefresh(error)
    if (statusText.value === before) {
      connected.value = false
      statusText.value = "Offline"
      statusShort.value = "Offline"
      statusKind.value = "offline"
      statusTone.value = "muted"
    }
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
      let refreshNeeded = false
      for (const part of parts) {
        const kind = /^event: (\S+)/m.exec(part)?.[1]
        if (kind === "log" || kind === "hello") { takeLog(part); continue }
        if (kind === "reset") restarted.value = true
        if (kind === "changed" || kind === "reset" || kind === "inbox" || kind === "activity" || /event: (changed|reset|inbox|activity)/.test(part)) refreshNeeded = true
        const raw = kind === "event" ? /^data: (.*)$/m.exec(part)?.[1] : undefined
        const data = part.startsWith("event: event") ? part.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim() : undefined
        const payload = raw ?? data
        if (!payload) continue
        try {
          const row = JSON.parse(payload) as LiveEvent & { card?: string; seq: number }
          liveAgents.value = pushLiveEvent(liveAgents.value, row)
          if (!liveEvents.value.some((item) => item.seq === row.seq && item.card === row.card)) liveEvents.value = [...liveEvents.value, row as typeof liveEvents.value[number]]
        } catch { /* ignore a bad event */ }
      }
      if (refreshNeeded) void refresh()
    }
  } catch {
    if (hadSnapshot.value) offline.value = true
    retryIn.value = 4
  }
  window.clearTimeout(timer)
  timer = window.setTimeout(() => { void stream() }, 4000)
}

export function boot(): void {
  readToken()
  bootAt = Date.now()
  window.setTimeout(() => {
    skeletonOn.value = showSkeleton(Date.now() - bootAt, bootState.value !== "loading")
  }, SKELETON_AFTER_MS)
  const onHash = () => { readToken(); applyRoute(domains.value); void refresh() }
  window.addEventListener("hashchange", onHash)
  void refresh().finally(() => { void stream() })
}

export function go(hash: string): void {
  if (location.hash === hash) applyRoute(domains.value)
  else location.hash = hash
}
