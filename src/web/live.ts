import type { ActivityLine } from "../activity.ts"
import { isQuotaStop } from "../cause.ts"
import { formatCost, formatTokenCount } from "../text.ts"
function esc(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}
import { HOME } from "./text.ts"

function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    const rest = minutes % 60
    return rest ? `${hours}h${rest}m` : `${hours}h`
  }
  return minutes ? `${minutes}m` : `${seconds}s`
}

function compactCount(n: number): string {
  return formatTokenCount(n)
}

export type WorkWaiting = { role: string; reason: string }
export type WorkRow = { session: string; role: string; card?: string; title?: string; step?: string; model?: string; elapsedMs: number; elapsed: string; interrupted?: boolean; steps: number; tools: { label: string; running: boolean }[]; text?: string }
export type WorkBlocked = { roles: string[]; reason: string; cards: string[] }
export type WorkModel = { running: WorkRow[]; blocked: WorkBlocked[]; idle: WorkWaiting[] }

export function workingNow(lines: ActivityLine[], opts: {
  now: number
  showText: boolean
  titles: Record<string, string>
  waiting: WorkWaiting[]
}): WorkModel {
  const bySession = new Map<string, ActivityLine[]>()
  for (const line of lines) {
    const rows = bySession.get(line.session) ?? []
    rows.push(line)
    bySession.set(line.session, rows)
  }
  const latest = new Map([...bySession.values()].map(([first]) => [first!.role, first!.session]))
  const rows = [...bySession.values()].flatMap((rows) => {
    const end = rows.find((line) => line.type === "end")
    const interrupted = end?.outcome === "interrupted" && latest.get(end.role) === end.session
    if (end && !interrupted) return []
    const start = rows.find((line) => line.type === "start") ?? rows[0]!
    const claim = [...rows].reverse().find((line) => line.type === "claim")
    const tools = rows.filter((line) => line.type === "tool").slice(-3)
    const text = [...rows].reverse().find((line) => line.type === "text")
    const card = claim?.card
    return [{
      session: start.session,
      role: (claim?.role || start.role),
      card,
      title: card ? opts.titles[card] : undefined,
      step: claim?.step,
      model: start.model,
      interrupted,
      elapsedMs: Date.parse(start.ts),
      elapsed: duration(opts.now - Date.parse(start.ts)),
      steps: rows.filter((line) => line.type === "tool").length,
      tools: tools.map((line, index) => ({ label: [line.tool, line.target].filter(Boolean).join(" "), running: index === tools.length - 1 })),
      text: opts.showText ? text?.text : undefined,
    }]
  }).sort((a, b) => a.session.localeCompare(b.session) || a.elapsed.localeCompare(b.elapsed))
  const runningRoles = new Set(rows.map((row) => row.role))
  const waiting = opts.waiting.filter((line) => line.role && !runningRoles.has(line.role))
  const blocked = new Map<string, WorkBlocked>()
  const idle: WorkWaiting[] = []
  for (const line of waiting) {
    if (!needsPerson(line.reason)) { idle.push(line); continue }
    const group = blocked.get(line.reason) ?? { roles: [], reason: "waiting for you", cards: cardsIn(line.reason) }
    if (!group.roles.includes(line.role)) group.roles.push(line.role)
    blocked.set(line.reason, group)
  }
  return { running: rows, blocked: [...blocked.values()], idle }
}

const CARD_ID = /\b[A-Z][A-Z0-9]*-\d+\b/g

function needsPerson(reason: string): boolean {
  return /needs you|waiting for you|need(?:s|ed)? a person|records need a person/i.test(reason)
}

function cardsIn(reason: string): string[] {
  return [...new Set(reason.match(CARD_ID) ?? [])]
}

function idleReason(reason: string): string {
  return reason.replace(/^waiting:\s*/i, "").trim()
}

function shortModel(model?: string): string {
  if (!model) return ""
  const slash = model.lastIndexOf("/")
  return slash >= 0 ? model.slice(slash + 1) : model
}

export function renderWorking(model: WorkModel): string {
  const running = model.running.map((row) => {
    if (row.interrupted) return `<p class="work-run"><span>${esc(row.role)} · interrupted</span></p>`
    const name = row.title || row.step || ""
    const chip = row.card ? `<a class="chip" href="#${esc(row.card)}" data-record="${esc(row.card)}">${esc(row.card)}</a>` : ""
    const card = [chip, name ? esc(name) : ""].filter(Boolean).join(" ")
    const modelName = shortModel(row.model)
    const bits = [card, modelName ? esc(modelName) : ""].filter(Boolean).map((bit) => ` · ${bit}`).join("")
    const text = row.text ? `<span class="work-text">${esc(row.text)}</span>` : ""
    return `<p class="work-run"><span class="work-live">${esc(row.role)}</span>${bits} · <span class="num" data-start="${row.elapsedMs}">${esc(row.elapsed)}</span>${text}</p>`
  }).join("")
  const blocked = model.blocked.map((group) => {
    const cards = group.cards.length ? ` · ${esc(group.cards.join(", "))}` : ""
    return `<a class="work-blocked" href="#screen=needs">${esc(group.roles.join(", "))} · ${esc(group.reason)}${cards} →</a>`
  }).join("")
  const idle = model.idle.length
    ? `<details class="work-idle"><summary>${model.idle.length} idle: ${esc(model.idle.map((line) => line.role).join(", "))}</summary>${model.idle.map((line) => `<p>${esc(line.role)} — ${esc(idleReason(line.reason))}</p>`).join("")}</details>`
    : ""
  const empty = model.running.length ? "" : `<p class="work-empty">${esc(HOME.idle)}</p>`
  return `${empty}${running}${blocked}${idle}`
}

export type TodayEvent = {
  ts: string
  type: string
  id?: string
  phase?: string
  status?: string
  outcome?: string
  role?: string
  retrying?: boolean
  retry?: boolean
  cause?: string
  causeKind?: string
}

export type TodayInput = {
  now: Date
  sessions: number
  limit: number
  events: TodayEvent[]
  activity: { ts: string; type: string; tokens?: { input?: number; output?: number; reasoning?: number; cache_read?: number; cache_write?: number }; cost?: number }[]
}

function fallbackContinued(events: TodayEvent[], index: number): boolean {
  const role = events[index]?.role
  for (let next = index + 1; next < events.length; next++) {
    const event = events[next]!
    if (role && event.role && event.role !== role) continue
    if (event.type === "runner_stopped") return false
    if (event.type === "runner_fallback" || (event.type === "runner_started" && event.retry === true)) return true
  }
  return false
}

export function todayNumbers(input: TodayInput): { sessions: number; limit: number; done: number; failures: number; tokens: number | null; cost: number | null; cells: number } {
  const day = input.now.toISOString().slice(0, 10)
  const today = (ts: string) => ts.slice(0, 10) === day
  const done = new Set<string>()
  let failures = 0
  for (let index = 0; index < input.events.length; index++) {
    const event = input.events[index]!
    if (!today(event.ts)) continue
    if ((event.phase === "done" || event.status === "done") && event.id) done.add(event.id)
    if (event.type === "runner_stopped" && event.outcome === "failed" && !isQuotaStop(event) && !(event.retrying === true && fallbackContinued(input.events, index))) failures++
  }
  let tokens = 0
  let known = false
  let cost = 0
  let costKnown = false
  for (const line of input.activity) {
    if (line.type !== "end" || !today(line.ts)) continue
    if (line.tokens) {
      for (const value of Object.values(line.tokens)) {
        if (typeof value === "number") { known = true; tokens += value }
      }
    }
    if (typeof line.cost === "number") { costKnown = true; cost += line.cost }
  }
  const cells = input.limit > 0 ? Math.max(0, Math.min(20, Math.round(input.sessions / input.limit * 20))) : 0
  return { sessions: input.sessions, limit: input.limit, done: done.size, failures, tokens: known ? tokens : null, cost: costKnown ? cost : null, cells }
}

export type TodayNumbers = ReturnType<typeof todayNumbers>

export type TodayFacts = {
  sessions: number
  limit: number
  done: number
  failures: number
  failureNote: string
  spend: number | "n/a" | "partial"
  spendReason: string
  tokens: number | "n/a" | "partial"
  tokensReason: string
}

function countedFailure(events: TodayEvent[], index: number, day: string): boolean {
  const event = events[index]!
  if (event.ts.slice(0, 10) !== day) return false
  if (event.type !== "runner_stopped" || event.outcome !== "failed" || isQuotaStop(event)) return false
  return !(event.retrying === true && fallbackContinued(events, index))
}

export function todayFacts(input: TodayInput): TodayFacts {
  const numbers = todayNumbers(input)
  const day = input.now.toISOString().slice(0, 10)
  const notes: string[] = []
  for (let index = 0; index < input.events.length; index++) {
    const event = input.events[index]!
    if (!countedFailure(input.events, index, day) || !event.cause || notes.includes(event.cause)) continue
    notes.push(event.cause)
  }
  let ends = 0
  let tokenEnds = 0
  let costEnds = 0
  for (const line of input.activity) {
    if (line.type !== "end" || line.ts.slice(0, 10) !== day) continue
    ends++
    if (line.tokens && Object.values(line.tokens).some((value) => typeof value === "number")) tokenEnds++
    if (typeof line.cost === "number") costEnds++
  }
  const mark = (known: number, value: number | null): { value: number | "n/a" | "partial"; reason: string } => {
    if (ends === 0 || known === 0 || value == null) return { value: "n/a", reason: "not reported" }
    if (known < ends) return { value: "partial", reason: "not reported for every session" }
    return { value, reason: "" }
  }
  const tokens = mark(tokenEnds, numbers.tokens)
  const spend = mark(costEnds, numbers.cost)
  return {
    sessions: numbers.sessions,
    limit: numbers.limit,
    done: numbers.done,
    failures: numbers.failures,
    failureNote: notes.join(" · "),
    spend: spend.value,
    spendReason: spend.reason,
    tokens: tokens.value,
    tokensReason: tokens.reason,
  }
}

function spend(numbers: TodayNumbers): string {
  const tokens = numbers.tokens == null ? "" : `<span title="${numbers.tokens}">${compactCount(numbers.tokens)}</span>`
  const bits = [tokens, numbers.cost == null ? "" : formatCost(numbers.cost)].filter(Boolean)
  return bits.length ? bits.join(" · ") : "—"
}

export function renderToday(numbers: TodayNumbers): string {
  const pct = numbers.limit > 0 ? Math.max(0, Math.min(100, Math.round(numbers.sessions / numbers.limit * 100))) : 0
  const failed = numbers.failures > 0 ? "is-hot" : "is-zero"
  const metric = (n: number) => `<span title="${n}">${formatTokenCount(n)}</span>`
  return `<a class="today-strip" href="#screen=stats"><span class="today-k today-sessions"><b>${metric(numbers.sessions)}/${metric(numbers.limit)}</b><span class="quiet">${HOME.sessions}</span><progress class="today-bar" value="${pct}" max="100" aria-label="${HOME.sessions}"></progress></span><span class="today-k"><b>${metric(numbers.done)}</b><span class="quiet">${HOME.cardsDone}</span></span><span class="today-k"><b class="today-fail ${failed}">${metric(numbers.failures)}</b><span class="quiet">${HOME.failed}</span></span><span class="today-k"><b>${spend(numbers)}</b><span class="quiet">${HOME.spend}</span></span></a>`
}

export type AgentRole = {
  role: string
  model?: string
  state?: { kind: string; detail?: string }
  held?: { id: string; lease?: { session?: string } } | null
  startsToday?: number
  dailyLimit?: number
  roleSessions?: number
}

export function agentRows(roles: AgentRole[]) {
  return [...roles].sort((a, b) => Number(b.state?.kind === "running") - Number(a.state?.kind === "running")).map((role) => {
    const sessionsToday = role.roleSessions ?? 0
    return {
      role: role.role,
      model: role.model ?? "",
      running: role.state?.kind === "running",
      detail: (role.state?.detail ?? "").replace(/\s*\(claimMs \d+\)/g, "").trim(),
      record: role.held?.id,
      session: role.held?.lease?.session,
      sessionsToday,
      sessionsLabel: `${sessionsToday} sessions today`,
    }
  })
}


