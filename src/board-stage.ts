import type { Config } from "./config.ts"
import type { BoardEvent } from "./events.ts"
import { bareTaskWarning, guardBlockedSentence, openClaimGuard, published } from "./guards.ts"
import { runsBySeries, seriesBlock } from "./repeat.ts"
import { recordUsage, usageStopReport } from "./stats.ts"
import { stepLabel, type Board, type BoardRecord, type HistoryEntry } from "./store.ts"
import { stepTitle } from "./text.ts"
import { openWorkBlocksFor, workStreakSince } from "./routing/questions.ts"
import { archivedCardSummary } from "./archive/items.ts"; import { unrecordedLease, waitingEntry } from "./views.ts"

export type BoardStage = "draft" | "ready" | "running" | "review" | "needs_you" | "done" | "failed" | "cancelled"
export type StageExtra = { ownerBlock?: boolean; budgetStop?: boolean; doneAt?: string; doneWithinMs?: number }

const DAY = 24 * 60 * 60 * 1000
const WEEK = 7 * DAY
const MONTH = 30 * DAY
const DONE_WINDOW: Record<string, number> = { "24h": DAY, "7d": WEEK, "30d": MONTH, all: Number.POSITIVE_INFINITY }

export type DonePeriod = "24h" | "7d" | "30d" | "all"

export function donePeriod(value: string | undefined): DonePeriod {
  return value === "24h" || value === "30d" || value === "all" || value === "7d" ? value : "7d"
}
const VISIBLE = ["needs_you", "draft", "ready", "running", "review", "done"] as const
const BOARD_KINDS = new Set(["task", "spec", "spec_row", "epic", "milestone"])
const TYPE_WORD: Record<string, string> = {
  feature: "Feature", bug: "Bug", chore: "Chore", spike: "Spike", deploy: "Deploy", incident: "Incident",
}
const WORKFLOW_TYPE: Record<string, string> = {
  "coding-task": "Feature", chore: "Chore", "bug-fix": "Bug", bug: "Bug", spike: "Spike", deploy: "Deploy", "deploy-release": "Deploy",
}
const STATE: Record<BoardStage, string> = {
  draft: "Draft", ready: "Ready", running: "Running", review: "Review", needs_you: "Needs you", done: "Done", failed: "Failed", cancelled: "Cancelled",
}

function roleName(record: BoardRecord): string | null {
  if (record.run.phase === "done" || record.run.pos >= record.flow.length) return null
  return stepLabel(record.flow[record.run.pos])?.split(".")[0] ?? null
}

function leaseOn(record: BoardRecord, now: Date): boolean {
  const lease = record.run.lease
  if (record.run.phase !== "leased" || !lease || record.run.leaseExpired) return false
  return Date.parse(lease.expiresAt) > now.getTime()
}

/** Derived column. Failed and cancelled are off the board. Done outside the window is omitted. */
export function stageOf(record: BoardRecord, config: Config, now: Date, extra: StageExtra = {}): BoardStage | null {
  if (record.run.phase === "cancelled" || record.status === "cancelled") return "cancelled"
  if (record.run.phase === "failed" || record.status === "failed") return "failed"
  if (leaseOn(record, now)) return "running"
  const klass = roleName(record) ? config.roles[roleName(record)!]?.class : undefined
  const budget = !!extra.budgetStop && klass !== "manager" && record.run.phase === "queued"
  if (record.run.phase === "awaiting_approval" || record.run.phase === "held" || extra.ownerBlock || budget) return "needs_you"
  if (record.run.phase === "done" || record.status === "done") {
    const at = extra.doneAt ? Date.parse(extra.doneAt) : NaN
    const window = extra.doneWithinMs ?? WEEK
    if (Number.isFinite(at) && now.getTime() - at <= window) return "done"
    return null
  }
  if (klass === "manager") return "draft"
  if (klass === "validator") return "review"
  return "ready"
}

export function cardType(record: BoardRecord): string {
  if (record.kind === "epic") return "Epic"
  if (record.kind === "milestone") return "Release"
  if (record.kind === "spec" || record.kind === "spec_row") return "Spec"
  const raw = String(record.fields.type ?? "").toLowerCase()
  let type = TYPE_WORD[raw] || WORKFLOW_TYPE[record.workflow] || "Feature"
  const severity = String(record.fields.severity ?? "").toLowerCase()
  if (raw === "incident" || record.tags.includes("incident") || (type === "Bug" && (severity === "high" || severity === "critical"))) type = "Incident"
  return type
}

function inScope(type: string, record: BoardRecord, scope: string): boolean {
  if (scope === "features") return type === "Feature"
  if (scope === "bugs") return type === "Bug" || type === "Incident"
  if (scope === "ops") {
    const repeating = record.tags.includes("repeat") || Boolean(record.fields.repeat)
    return type === "Deploy" || type === "Incident" || (type === "Chore" && repeating)
  }
  return true
}

const QUIET_HISTORY = new Set(["decision_logged"])

function stageSince(record: BoardRecord, history: { created: string; updated: string; entries: readonly HistoryEntry[] } | undefined, events: readonly BoardEvent[], now: Date): string {
  const phase = record.run.phase
  const held = phase === "awaiting_approval" || phase === "held"
  const entry = held || phase === "failed" ? waitingEntry(record, history) : undefined
  const live = phase !== "failed" && phase !== "cancelled" && phase !== "done" && !leaseOn(record, now)
  const oldest = live ? workStreakSince(events, record.id) : undefined
  if (held && entry && (!oldest || entry.ts < oldest)) return entry.ts
  if (oldest) return oldest
  if (entry) return entry.ts
  const entries = history?.entries ?? []
  for (let i = entries.length - 1; i >= 0; i--) {
    if (!QUIET_HISTORY.has(entries[i]!.event)) return entries[i]!.ts
  }
  return history?.created ?? ""
}

function openBlocks(events: readonly Pick<BoardEvent, "type" | "data">[], id: string): { kind: string; cause: string }[] {
  return openWorkBlocksFor(events, id)
}

function costOf(events: readonly Pick<BoardEvent, "type" | "data">[], id: string): { usd: number; partial?: true; tokens?: number } | null {
  const spend = recordUsage(events).get(id)
  if (!spend || typeof spend.cost_usd !== "number") return null
  let priced = 0
  let sessions = 0
  for (const event of events) {
    if (event.type !== "runner_stopped") continue
    const diag = event.data.diag && typeof event.data.diag === "object" ? event.data.diag as Record<string, unknown> : undefined
    const card = typeof event.data.record === "string" ? event.data.record : typeof diag?.card === "string" ? diag.card : ""
    if (card !== id || typeof event.data.role !== "string") continue
    sessions++
    if (typeof diag?.cost === "number") priced++
  }
  return {
    usd: spend.cost_usd,
    ...(priced < sessions ? { partial: true as const } : {}),
    ...(typeof spend.tokens === "number" ? { tokens: spend.tokens } : {}),
  }
}

type StepMark = "done" | "run" | "wait" | "blocked" | "fail" | "queued" | "todo"
type CardProgress =
  | { mode: "steps"; steps: StepMark[]; current: number; stepName: string; loop?: { n: number; max: number }; subtasks?: { done: number; total: number } }
  | { mode: "children"; done: number; total: number; checks?: { done: number; total: number } }
type CardAction = { verb: "choose" | "approve" | "requeue" | "open"; label: string; oneTap: boolean }
type CardAttention = { tone: "needs" | "blocked" | "fail" | "warn"; code: string; text: string; action?: CardAction; moreOptions?: number }
type CardCost = { usd: number; partial?: true; tokens?: number; budgetUsd?: number } | null

type TabCard = {
  id: string
  kind: string
  type: string
  title: string
  stage: BoardStage
  steps: { done: number; total: number; current: string }
  state: string
  reason?: string
  area?: string
  crumb?: { epic: string }
  ctx?: { area?: { name: string; color?: string }; parent?: { id: string; title: string; kind: string }; release?: { name: string } }
  progress?: CardProgress
  attention?: CardAttention
  repeat?: { cadence: string; run: number; nextAt?: string }
  badges: { kind: string; text: string }[]
  who: string
  whoLine: { role?: string; verb: "queued" | "running" | "waiting" | "blocked" | "failed" | "done" | "merged" | "filed" | "paused"; since: string; live: boolean }
  since: string
  cost: CardCost
  untrusted: true
}

const ATTENTION_FALLBACK: Record<CardAttention["tone"], string> = {
  needs: "Waiting for your answer.",
  blocked: "Blocked. Open to see why.",
  fail: "Stopped. Open to see why.",
  warn: "Check before it starts.",
}

function money(n: number): string {
  const rounded = Math.round(n * 100) / 100
  return `$${Number.isInteger(rounded) ? rounded : rounded}`
}

function cadenceOf(every?: string): string {
  if (every === "7d") return "weekly"
  if (every === "1d") return "daily"
  if (every === "1h") return "hourly"
  return every ?? ""
}

function named(title: string, id: string): string {
  const text = title.trim()
  return text || id
}

function questionText(record: BoardRecord, role: string): string {
  const field = record.fields.question
  const raw = typeof field === "string" ? field : record.run.pending?.reason?.summary
  const text = typeof raw === "string" ? raw.trim() : ""
  if (text.length > 0 && text.length <= 120 && text.endsWith("?")) return text
  return `${role || "Someone"} has a question.`
}

function evidenceText(record: BoardRecord): string | undefined {
  const evidence = record.run.last?.evidence
  if (!evidence || typeof evidence !== "object") return
  const check = (evidence as { check?: unknown }).check
  const exit = (evidence as { exit_code?: unknown }).exit_code
  if (typeof check !== "string" || !check || typeof exit !== "number") return
  return `Evidence ready: ${check} passed (exit ${exit}). Approve to finish.`
}

function cardStop(events: readonly Pick<BoardEvent, "type" | "data">[], id: string): Record<string, unknown> | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type !== "runner_stopped") continue
    const data = event.data
    const diag = data.diag && typeof data.diag === "object" ? data.diag as Record<string, unknown> : undefined
    if (data.id === id || data.record === id || data.resume_for === id || diag?.card === id) return data
  }
}

function providerUntil(events: readonly Pick<BoardEvent, "type" | "data">[], provider: string, now: Date): string | undefined {
  let until = ""
  let paused = false
  for (const event of events) {
    const name = typeof event.data.provider === "string" ? event.data.provider : ""
    if (name.toLowerCase() !== provider.toLowerCase()) continue
    if (event.type === "runner_provider_paused" && typeof event.data.until === "string") {
      until = event.data.until
      paused = true
    } else if (event.type === "runner_provider_resumed") paused = false
  }
  if (!paused || Date.parse(until) <= now.getTime()) return
  return until
}

function listParam(value: string | undefined): string[] {
  return (value ?? "").split(",").map((item) => item.trim()).filter(Boolean)
}

function cardRole(record: BoardRecord): string {
  if (record.run.phase === "leased" && record.run.lease?.role) return record.run.lease.role
  const current = roleName(record)
  if (current) return current
  for (let i = record.flow.length - 1; i >= 0; i--) {
    const role = stepLabel(record.flow[i])?.split(".")[0]
    if (role && role !== "human") return role
  }
  return ""
}

function epicAncestors(record: BoardRecord, byId: Map<string, BoardRecord>): Set<string> {
  const out = new Set<string>()
  if (record.kind === "epic") out.add(record.id)
  const stack = [record.id]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const current = byId.get(id)
    if (!current) continue
    for (const link of current.links) {
      if (link.type !== "part_of") continue
      const parent = byId.get(link.target)
      if (!parent || seen.has(parent.id)) continue
      if (parent.kind === "epic") out.add(parent.id)
      stack.push(parent.id)
    }
  }
  return out
}

function partChildren(records: readonly BoardRecord[]): Map<string, BoardRecord[]> {
  const kids = new Map<string, BoardRecord[]>()
  for (const record of records) {
    for (const link of record.links) {
      if (link.type !== "part_of") continue
      const list = kids.get(link.target) ?? []
      list.push(record)
      kids.set(link.target, list)
    }
  }
  return kids
}

function descendantsOf(id: string, kids: Map<string, BoardRecord[]>): BoardRecord[] {
  const out: BoardRecord[] = []
  const stack = [...(kids.get(id) ?? [])]
  const seen = new Set<string>()
  while (stack.length) {
    const child = stack.pop()!
    if (seen.has(child.id)) continue
    seen.add(child.id)
    out.push(child)
    for (const next of kids.get(child.id) ?? []) stack.push(next)
  }
  return out
}

function whoLineOf(record: BoardRecord, stage: BoardStage, role: string, since: string, live: boolean, noSpec: boolean, blocked: boolean): TabCard["whoLine"] {
  let verb: TabCard["whoLine"]["verb"] = "queued"
  if (record.repeat?.paused) verb = "paused"
  else if (live) verb = "running"
  else if (stage === "failed" || record.run.phase === "failed") verb = "failed"
  else if (noSpec) verb = "filed"
  else if (stage === "needs_you") verb = "waiting"
  else if (blocked) verb = "blocked"
  else if (stage === "done") verb = record.run.last?.commit ? "merged" : "done"
  else if (stage === "draft") verb = "filed"
  return { ...(role ? { role } : {}), verb, since, live }
}

function cardContext(record: BoardRecord, byId: Map<string, BoardRecord>): TabCard["ctx"] {
  const areaName = record.tags.find((tag) => tag.startsWith("area:"))?.slice("area:".length)
  let parent: { id: string; title: string; kind: string } | undefined
  for (const link of record.links) {
    if (link.type !== "part_of" && link.type !== "targets") continue
    const row = byId.get(link.target)
    if (!row) continue
    parent = { id: row.id, title: named(row.title, row.id), kind: row.kind }
    break
  }
  let release: { name: string } | undefined
  for (const link of record.links) {
    const row = byId.get(link.target)
    if (!row) continue
    if (link.type !== "ships_in" && row.kind !== "milestone" && row.kind !== "release") continue
    if (link.type !== "ships_in" && link.type !== "targets" && link.type !== "part_of") continue
    if (parent && row.id === parent.id && link.type !== "ships_in") continue
    release = { name: named(row.title, row.id) }
    break
  }
  const ctx: NonNullable<TabCard["ctx"]> = {
    ...(areaName ? { area: { name: areaName } } : {}),
    ...(parent ? { parent } : {}),
    ...(release ? { release } : {}),
  }
  return areaName || parent || release ? ctx : undefined
}

function cardProgress(record: BoardRecord, stage: BoardStage, parts: BoardRecord[], hide: boolean): CardProgress | undefined {
  if (hide || stage === "done" || stage === "draft" || stage === "cancelled") return
  if (record.kind === "spec" || record.kind === "spec_row" || record.kind === "epic") {
    const acceptance = record.fields.acceptance
    const checks = Array.isArray(acceptance) && acceptance.length
      ? { done: acceptance.filter((item) => !!item && typeof item === "object" && (item as { state?: unknown }).state === "pass").length, total: acceptance.length }
      : undefined
    return { mode: "children", done: parts.filter((child) => child.status === "done").length, total: parts.length, ...(checks ? { checks } : {}) }
  }
  if (record.kind !== "task" || !record.flow.length) return
  const pos = record.run.pos
  const mark: StepMark = record.run.phase === "leased" ? "run"
    : record.run.phase === "awaiting_approval" || record.run.phase === "held" ? "wait"
    : record.run.phase === "failed" ? "fail"
    : record.run.phase === "queued" ? "queued"
    : "todo"
  const steps = record.flow.map((_, index) => index < pos ? "done" as const : index === pos ? mark : "todo" as const)
  const entry = record.flow[Math.min(pos, record.flow.length - 1)]
  const loopEntry = entry && "max_loops" in entry && entry.max_loops ? entry : record.flow.find((item) => "max_loops" in item && item.max_loops)
  const subtasks = parts.length ? { done: parts.filter((child) => child.status === "done").length, total: parts.length } : undefined
  return {
    mode: "steps",
    steps,
    current: Math.min(pos, Math.max(0, record.flow.length - 1)),
    stepName: stepTitle(stepLabel(entry) ?? ""),
    ...(record.run.loops > 0 && loopEntry && "max_loops" in loopEntry ? { loop: { n: record.run.loops, max: loopEntry.max_loops ?? 3 } } : {}),
    ...(subtasks ? { subtasks } : {}),
  }
}

function cardAttention(record: BoardRecord, input: {
  stage: BoardStage
  role: string
  noSpec: boolean
  depends: { id: string; title: string }[]
  tasks: number
  budget?: { used?: number; limit?: number; paused: number }
  events: readonly Pick<BoardEvent, "type" | "data">[]
  now: Date
  type: string
}): CardAttention | undefined {
  const retry: CardAction = { verb: "requeue", label: "Retry", oneTap: true }
  const addSpec: CardAction = { verb: "open", label: "Add spec", oneTap: false }
  if (input.stage === "failed" || record.run.phase === "failed" || record.status === "failed") {
    const stop = cardStop(input.events, record.id)
    const limit = stop?.reason === "step_limit" && typeof stop.limit === "number" ? stop.limit : undefined
    const role = typeof stop?.role === "string" ? stop.role : input.role
    if (limit !== undefined && role) {
      return { tone: "fail", code: "step_limit", text: `${role.charAt(0).toUpperCase()}${role.slice(1)} hit the ${limit}-step limit without a verdict.`, action: retry }
    }
    return { tone: "fail", code: "failed", text: ATTENTION_FALLBACK.fail, action: retry }
  }
  if (input.stage === "needs_you") {
    const pending = record.run.pending
    const gate = pending?.gate === true
    if (pending && !gate) {
      const options = pending.reason?.options ?? []
      const pick = options.find((option) => option.recommended) ?? options[0]
      return {
        tone: "needs", code: "question", text: questionText(record, input.role),
        ...(pick ? { action: { verb: "choose" as const, label: pick.label, oneTap: true } } : {}),
        ...(options.length > 1 ? { moreOptions: options.length - 1 } : {}),
      }
    }
    if (record.kind === "epic" && gate) {
      const amount = typeof record.fields.budget === "number" ? record.fields.budget : undefined
      return {
        tone: "needs", code: "approve_plan",
        text: amount === undefined ? ATTENTION_FALLBACK.needs : `${input.tasks} tasks planned · budget ${money(amount)}.`,
        action: { verb: "open", label: "Review plan", oneTap: false },
      }
    }
    if (gate && (input.type === "Deploy" || record.workflow.includes("deploy"))) {
      return { tone: "needs", code: "approve_deploy", text: ATTENTION_FALLBACK.needs, action: { verb: "open", label: "Review deploy", oneTap: false } }
    }
    const evidence = evidenceText(record)
    if (gate && evidence) return { tone: "needs", code: "approve_evidence", text: evidence, action: { verb: "approve", label: "Approve", oneTap: true } }
    if (input.budget && typeof input.budget.used === "number" && typeof input.budget.limit === "number") {
      return { tone: "needs", code: "budget", text: `Budget reached: ${money(input.budget.used)} of ${money(input.budget.limit)}. ${input.budget.paused} task paused.` }
    }
    if (input.noSpec) return { tone: "warn", code: "no_spec", text: "No spec yet. Add one so the builder knows when it is done.", action: addSpec }
    if (gate) return { tone: "needs", code: "approve", text: ATTENTION_FALLBACK.needs, action: { verb: "approve", label: "Approve", oneTap: true } }
    return { tone: "needs", code: "needs", text: ATTENTION_FALLBACK.needs }
  }
  if (input.depends.length) {
    const first = input.depends[0]!
    return { tone: "blocked", code: "blocked_by", text: `Blocked by ${first.id} ${first.title}. Starts when it is done.` }
  }
  const stop = cardStop(input.events, record.id)
  if (stop?.reason === "step_limit" && typeof stop.limit === "number") {
    const role = typeof stop.role === "string" ? stop.role : input.role
    return { tone: "warn", code: "step_limit", text: `${role.charAt(0).toUpperCase()}${role.slice(1)} hit the ${stop.limit}-step limit without a verdict.` }
  }
  const lease = record.run.lease
  if (lease && (record.run.leaseExpired || Date.parse(lease.expiresAt) <= input.now.getTime())) {
    return { tone: "warn", code: "lease_lost", text: `${lease.role} stopped responding. Requeued.` }
  }
  const provider = typeof stop?.cause === "object" && stop.cause && typeof (stop.cause as { provider?: unknown }).provider === "string"
    ? (stop.cause as { provider: string }).provider : ""
  const until = provider ? providerUntil(input.events, provider, input.now) : undefined
  if (provider && until) {
    const name = provider.charAt(0).toUpperCase() + provider.slice(1)
    return { tone: "warn", code: "provider_down", text: `${name} requests are failing. Retrying at ${new Date(until).toISOString().slice(11, 16)}.` }
  }
  if (input.noSpec) return { tone: "warn", code: "no_spec", text: "No spec yet. Add one so the builder knows when it is done.", action: addSpec }
}

function cardContract(record: BoardRecord, input: {
  stage: BoardStage
  who: string
  since: string
  live: boolean
  noSpec: boolean
  depends: string[]
  parts: BoardRecord[]
  byId: Map<string, BoardRecord>
  events: readonly Pick<BoardEvent, "type" | "ts" | "data">[]
  now: Date
  budget?: { used?: number; limit?: number; paused: number }
  repeatRuns: ReturnType<typeof runsBySeries>
  historyCreated: string
  type?: string
}): Pick<TabCard, "ctx" | "progress" | "attention" | "repeat"> {
  const type = input.type ?? cardType(record)
  const titles = input.depends.map((id) => ({ id, title: named(input.byId.get(id)?.title ?? "", id) }))
  const hide = input.depends.length > 0 || input.noSpec
  const ctx = cardContext(record, input.byId)
  const progress = cardProgress(record, input.stage, input.parts, hide)
  const attention = cardAttention(record, {
    stage: input.stage, role: input.who, noSpec: input.noSpec, depends: titles, tasks: input.parts.length,
    budget: input.budget, events: input.events, now: input.now, type,
  })
  let repeat: TabCard["repeat"]
  if (record.repeat) {
    const block = seriesBlock(input.now, input.historyCreated || input.now.toISOString(), record.repeat, input.repeatRuns.get(record.id) ?? [], null)
    repeat = { cadence: cadenceOf(record.repeat.every), run: block.runs, ...(block.next_due ? { nextAt: block.next_due } : {}) }
  } else {
    const from = input.events.find((event) => event.type === "filed" && event.data.id === record.id && event.data.repeat && typeof event.data.repeat === "object")
    const seriesId = from && typeof (from.data.repeat as { from?: unknown }).from === "string" ? (from.data.repeat as { from: string }).from : ""
    const series = seriesId ? input.byId.get(seriesId) : undefined
    if (series?.repeat) {
      const runs = [...(input.repeatRuns.get(seriesId) ?? [])].sort((a, b) => a.filedAt < b.filedAt ? -1 : a.filedAt > b.filedAt ? 1 : a.id < b.id ? -1 : 1)
      const block = seriesBlock(input.now, input.historyCreated || input.now.toISOString(), series.repeat, runs, null)
      const index = runs.findIndex((run) => run.id === record.id)
      repeat = { cadence: cadenceOf(series.repeat.every), run: index < 0 ? runs.length : index + 1, ...(block.next_due ? { nextAt: block.next_due } : {}) }
    }
  }
  return { ...(ctx ? { ctx } : {}), ...(progress ? { progress } : {}), ...(attention ? { attention } : {}), ...(repeat ? { repeat } : {}) }
}

export type BoardOptions = {
  epics: { id: string; title: string; done: number; total: number; draft: boolean }[]
  agents: string[]
  types: string[]
  noEpic: number
}

export function boardTab(board: Board, opts: { now: Date; scope?: string; q?: string; epic?: string; agent?: string; type?: string; blocked?: boolean; done?: string; archived?: boolean }): {
  columns: { stage: string; cards: TabCard[] }[]; offscreen: { failed: number; cancelled: number; columns: { stage: string; cards: TabCard[] }[] }; counts: { all: number; features: number; bugs: number; ops: number }; total: number; options: BoardOptions; done: { period: DonePeriod; hidden: number; total: number; counts: Record<DonePeriod, number> }; archivedCount: number; archived?: ReturnType<typeof archivedCardSummary>[]
} {
  const scope = opts.scope === "features" || opts.scope === "bugs" || opts.scope === "ops" ? opts.scope : "all"
  const needle = (opts.q ?? "").trim().toLowerCase().replace(/^#/, "")
  const epicWanted = new Set(listParam(opts.epic))
  const agentWanted = new Set(listParam(opts.agent).map((role) => role.toLowerCase()))
  const typeWanted = new Set(listParam(opts.type).map((type) => type.toLowerCase()))
  const blockedOnly = opts.blocked === true
  const period = donePeriod(opts.done)
  const doneCounts: Record<DonePeriod, number> = { "24h": 0, "7d": 0, "30d": 0, all: 0 }
  const records = board.records()
  const byId = new Map(records.map((record) => [record.id, record]))
  const events = board.events
  const budget = usageStopReport(events, board.config.usage?.stop, opts.now)
  const budgetStop = budget.stopped
  const kids = partChildren(records)
  const repeatRuns = runsBySeries(events, (id) => {
    const record = byId.get(id)
    if (!record) return
    return { status: record.status, phase: record.run.phase, column: "", sessions: 0 }
  })
  let budgetPaused = 0
  if (budgetStop) {
    for (const record of records) {
      if (!BOARD_KINDS.has(record.kind) || record.run.phase !== "queued") continue
      const klass = roleName(record) ? board.config.roles[roleName(record)!]?.class : undefined
      if (klass !== "manager") budgetPaused++
    }
  }
  const counts = { all: 0, features: 0, bugs: 0, ops: 0 }
  let columnTotal = 0
  const buckets = new Map<BoardStage, TabCard[]>()
  for (const stage of [...VISIBLE, "failed", "cancelled"] as BoardStage[]) buckets.set(stage, [])
  const staged: { record: BoardRecord; stage: BoardStage; type: string; role: string; epics: Set<string>; blocked: boolean }[] = []; const archivedRows: ReturnType<typeof archivedCardSummary>[] = []
  for (const record of records) {
    if (!BOARD_KINDS.has(record.kind)) continue
    if (record.archivedAt) { archivedRows.push(archivedCardSummary(record, cardType(record))); continue }
    const type = cardType(record)
    const depends: string[] = []
    const seen = new Set<string>()
    for (const link of record.links) {
      if (link.type !== "depends_on" || seen.has(link.target)) continue
      seen.add(link.target)
      if (!published(byId.get(link.target))) depends.push(link.target)
    }
    const blocks = openBlocks(events, record.id).filter((block) => block.kind !== "dependency")
    const refusal = openClaimGuard(record, (id) => byId.get(id), () => records, opts.now)
    const guard = refusal ? guardBlockedSentence(record.id, refusal) : ""
    let history: { created: string; updated: string; entries: readonly HistoryEntry[] } | undefined
    try { history = board.history(record.id) } catch { history = undefined }
    const doneAt = history?.updated ?? ""
    const finished = record.run.phase === "done" || record.status === "done"
    const at = finished ? Date.parse(doneAt) : NaN
    const age = Number.isFinite(at) ? opts.now.getTime() - at : null
    const stage = stageOf(record, board.config, opts.now, {
      ownerBlock: blocks.length > 0 || !!guard,
      budgetStop,
      doneAt,
      doneWithinMs: DONE_WINDOW[period],
    })
    const epics = epicAncestors(record, byId)
    const role = cardRole(record)
    const blocked = depends.length > 0
    const passes = (!epicWanted.size || [...epics].some((id) => epicWanted.has(id)) || (epicWanted.has("none") && epics.size === 0))
      && (!agentWanted.size || agentWanted.has(role.toLowerCase()))
      && (!typeWanted.size || typeWanted.has(type.toLowerCase()))
      && (!blockedOnly || blocked)
    if (finished && age !== null && passes && inScope(type, record, scope)) {
      const hay = [record.id, record.title, ...record.tags].join(" ").toLowerCase()
      if (!needle || hay.includes(needle)) {
        doneCounts.all++
        if (age <= DAY) doneCounts["24h"]++
        if (age <= WEEK) doneCounts["7d"]++
        if (age <= MONTH) doneCounts["30d"]++
      }
    }
    if (!stage) continue
    staged.push({ record, stage, type, role, epics, blocked })
    const scopes = {
      features: inScope(type, record, "features"),
      bugs: inScope(type, record, "bugs"),
      ops: inScope(type, record, "ops"),
    }
    if (inScope(type, record, scope) && stage !== "failed" && stage !== "cancelled") columnTotal++
    if (!passes) continue
    counts.all++
    if (scopes.features) counts.features++
    if (scopes.bugs) counts.bugs++
    if (scopes.ops) counts.ops++
    if (!inScope(type, record, scope)) continue
    const hay = [record.id, record.title, ...record.tags].join(" ").toLowerCase()
    if (needle && !hay.includes(needle)) continue
    const total = record.flow.length
    const done = record.run.phase === "done" || record.run.pos >= total ? total : record.run.pos
    const current = stepLabel(record.flow[Math.min(record.run.pos, Math.max(0, total - 1))]) ?? ""
    const children = records.filter((child) => child.links.some((link) => (link.type === "part_of" || link.type === "targets") && link.target === record.id))
    const badges: { kind: string; text: string }[] = []
    if (depends.length) badges.push({ kind: "blocked", text: `Blocked by ${depends.join(", ")}` })
    if (children.length) badges.push({ kind: "subtasks", text: `${children.filter((child) => child.status === "done").length} of ${children.length}` })
    const whoRole = roleName(record)
    const reason = depends.length ? `waiting on ${depends.join(", ")}` : unrecordedLease(record) || guard || blocks[0]?.cause || record.run.pending?.summary || record.run.reason || ""
    const area = record.tags.find((tag) => tag.startsWith("area:"))?.slice("area:".length)
    let epic = ""
    for (const link of record.links) {
      if ((link.type === "part_of" || link.type === "targets") && byId.get(link.target)?.kind === "epic") epic = link.target
    }
    const who = record.run.phase === "leased" && record.run.lease ? record.run.lease.role : (whoRole ?? "")
    const since = stageSince(record, history, events, opts.now)
    const live = leaseOn(record, opts.now)
    const noSpec = guard.includes("needs an approved spec") || !!bareTaskWarning(record)
    const parts = (kids.get(record.id) ?? [])
    const spend = costOf(events, record.id)
    const budgetUsd = record.kind === "epic" && typeof record.fields.budget === "number" ? record.fields.budget : undefined
    buckets.get(stage)!.push({
      id: record.id,
      kind: record.kind,
      type,
      title: named(record.title, record.id),
      stage,
      steps: { done, total, current },
      state: STATE[stage],
      ...(reason ? { reason } : {}),
      ...(area ? { area } : {}),
      ...(epic ? { crumb: { epic } } : {}),
      ...cardContract(record, {
        stage, who, since, live, noSpec, depends, parts, byId, events, now: opts.now,
        budget: budgetStop && record.run.phase === "queued" && (roleName(record) ? board.config.roles[roleName(record)!]?.class : undefined) !== "manager"
          ? { used: budget.used, limit: budget.limit, paused: budgetPaused }
          : undefined,
        repeatRuns, historyCreated: history?.created ?? "",
      }),
      badges: badges.slice(0, 2),
      who,
      whoLine: whoLineOf(record, stage, who, since, live, noSpec, depends.length > 0),
      since,
      cost: budgetUsd === undefined ? spend : { ...(spend ?? { usd: 0 }), budgetUsd },
      untrusted: true,
    })
  }
  const epicIds = new Set<string>()
  for (const item of staged) {
    if (item.record.kind === "epic") epicIds.add(item.record.id)
    for (const id of item.epics) epicIds.add(id)
  }
  const epics = [...epicIds].map((id) => {
    const record = byId.get(id)
    const kidsOf = descendantsOf(id, kids).filter((child) => BOARD_KINDS.has(child.kind))
    return {
      id,
      title: record?.title ?? id,
      done: kidsOf.filter((child) => child.status === "done").length,
      total: kidsOf.length,
      draft: staged.some((item) => item.record.id === id && item.stage === "draft"),
    }
  }).sort((a, b) => a.id.localeCompare(b.id))
  const agents = [...new Set(staged.map((item) => item.role).filter(Boolean))].sort()
  const types = [...new Set(staged.map((item) => item.type))].sort()
  const columns = VISIBLE.map((stage) => ({ stage, cards: buckets.get(stage)! }))
  const failed = buckets.get("failed")!
  const cancelled = buckets.get("cancelled")!
  return {
    columns,
    offscreen: { failed: failed.length, cancelled: cancelled.length, columns: [{ stage: "failed", cards: failed }, { stage: "cancelled", cards: cancelled }] },
    counts,
    total: columnTotal,
    options: { epics, agents, types, noEpic: staged.filter((item) => item.epics.size === 0).length },
    done: { period, hidden: doneCounts.all - doneCounts[period], total: doneCounts.all, counts: doneCounts }, archivedCount: archivedRows.length, ...(opts.archived ? { archived: archivedRows } : {}),
  }
}
