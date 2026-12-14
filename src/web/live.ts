import type { ActivityLine } from "../activity.ts"
import { formatTokenCount } from "../text.ts"
import { esc } from "./render.ts"
import { HOME } from "./text.ts"

function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${minutes ? `${minutes}m` : ""}${seconds % 60}s`
}

function compactCount(n: number): string {
  return formatTokenCount(n)
}

export type WorkWaiting = { role: string; reason: string }
export type WorkModel =
  | { kind: "running"; rows: { session: string; role: string; card?: string; title?: string; step?: string; model?: string; elapsedMs: number; elapsed: string; interrupted?: boolean; steps: number; tools: { label: string; running: boolean }[]; text?: string }[] }
  | { kind: "idle"; shared: boolean; lines: WorkWaiting[] }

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
  if (rows.length) return { kind: "running", rows }
  const reason = opts.waiting[0]?.reason ?? ""
  const shared = opts.waiting.length === 0 || opts.waiting.every((line) => line.reason === reason)
  return { kind: "idle", shared, lines: shared ? (reason ? [{ role: "", reason }] : []) : opts.waiting }
}

export function renderWorking(model: WorkModel): string {
  if (model.kind === "running") {
    return model.rows.map((row) => {
      const open = `<button type="button" class="home-link work-row" data-session="${esc(row.session)}"${row.card ? ` data-record="${esc(row.card)}"` : ""}>`
      const close = "</button>"
      const bits = [row.card ? `<b>${esc(row.card)}</b>` : "", row.title ? esc(row.title) : "", row.step ? esc(row.step) : "", row.model ? `<span class="mono">${esc(row.model)}</span>` : ""].filter(Boolean).join(" ")
      const tools = row.tools.map((tool) => `<span class="tool${tool.running ? " now" : ""}">${esc(tool.label)}</span>`).join("")
      const text = row.text ? `<span class="work-text">${esc(row.text)}</span>` : ""
      if (row.interrupted) return `${open}<span>${esc(row.role)} · interrupted</span><span>${bits}</span>${close}`
      return `${open}<span class="work-live">${esc(row.role)}</span><span>${bits}</span><span class="quiet" data-start="${row.elapsedMs}" data-steps="${row.steps}">${esc(row.elapsed)} · ${row.steps} ${HOME.stepCount}</span><span class="tools">${tools}</span>${text}${close}`
    }).join("")
  }
  if (model.shared) {
    const reason = model.lines[0]?.reason
    return `<p class="work-idle">${esc(HOME.idle)}${reason ? ` · ${esc(reason)}` : ""}</p>`
  }
  return model.lines.map((line) => `<p class="work-idle">${esc(line.role)} — ${esc(line.reason)}</p>`).join("")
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
    if (event.type === "runner_stopped" && event.outcome === "failed" && !(event.retrying === true && fallbackContinued(input.events, index))) failures++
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

function money(n: number): string {
  return `$${n >= 100 ? String(Math.round(n)) : n.toFixed(2)}`
}

export function renderToday(numbers: TodayNumbers): string {
  const cells = Array.from({ length: 20 }, (_, index) => `<i class="${index < numbers.cells ? "today-on" : ""}"></i>`).join("")
  const tokens = numbers.tokens == null ? "" : `<div class="today-k"><b>${esc(compactCount(numbers.tokens))}</b><span class="quiet">${HOME.tokens}</span></div>`
  const cost = numbers.cost == null ? "" : `<div class="today-k"><b>${esc(money(numbers.cost))}</b><span class="quiet">${HOME.cost}</span></div>`
  return `<div class="today-strip"><div class="today-k"><b>${numbers.sessions}/${numbers.limit}</b><span class="quiet">${HOME.sessions}</span><span class="today-bar">${cells}</span></div><div class="today-k"><b>${numbers.done}</b><span class="quiet">${HOME.cardsDone}</span></div><div class="today-k"><b>${numbers.failures}</b><span class="quiet">${HOME.failed}</span></div>${tokens}${cost}</div>`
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


