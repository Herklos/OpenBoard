import type { Config } from "./config.ts"
import type { BoardEvent } from "./events.ts"
import { guardBlockedSentence, openClaimGuard, published } from "./guards.ts"
import { recordUsage, usageStopReport } from "./stats.ts"
import { stepLabel, type Board, type BoardRecord, type HistoryEntry } from "./store.ts"
import { unrecordedLease, waitingEntry } from "./views.ts"

export type BoardStage = "draft" | "ready" | "running" | "review" | "needs_you" | "done" | "failed" | "cancelled"
export type StageExtra = { ownerBlock?: boolean; budgetStop?: boolean; doneAt?: string }

const WEEK = 7 * 24 * 60 * 60 * 1000
const VISIBLE = ["draft", "ready", "running", "review", "needs_you", "done"] as const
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

/** Derived column. Failed and cancelled are off the board. Done older than 7 days is omitted. */
export function stageOf(record: BoardRecord, config: Config, now: Date, extra: StageExtra = {}): BoardStage | null {
  if (record.run.phase === "cancelled" || record.status === "cancelled") return "cancelled"
  if (record.run.phase === "failed" || record.status === "failed") return "failed"
  if (leaseOn(record, now)) return "running"
  const klass = roleName(record) ? config.roles[roleName(record)!]?.class : undefined
  const budget = !!extra.budgetStop && klass !== "manager" && record.run.phase === "queued"
  if (record.run.phase === "awaiting_approval" || record.run.phase === "held" || extra.ownerBlock || budget) return "needs_you"
  if (record.run.phase === "done" || record.status === "done") {
    const at = extra.doneAt ? Date.parse(extra.doneAt) : NaN
    if (Number.isFinite(at) && now.getTime() - at <= WEEK) return "done"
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

function stageSince(record: BoardRecord, history: { created: string; updated: string; entries: readonly HistoryEntry[] } | undefined): string {
  const phase = record.run.phase
  if (phase === "awaiting_approval" || phase === "held" || phase === "failed") {
    const entry = waitingEntry(record, history)
    if (entry) return entry.ts
  }
  const entries = history?.entries ?? []
  for (let i = entries.length - 1; i >= 0; i--) {
    if (!QUIET_HISTORY.has(entries[i]!.event)) return entries[i]!.ts
  }
  return history?.created ?? ""
}

function openBlocks(events: readonly Pick<BoardEvent, "type" | "data">[], id: string): { kind: string; cause: string }[] {
  const open: { kind: string; cause: string }[] = []
  for (const event of events) {
    if (event.data.id !== id) continue
    if (event.type === "unblock") open.length = 0
    else if (event.type === "block" && typeof event.data.kind === "string" && typeof event.data.cause === "string") open.push({ kind: event.data.kind, cause: event.data.cause })
  }
  return open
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
  badges: { kind: string; text: string }[]
  who: string
  since: string
  cost: { usd: number; partial?: true; tokens?: number } | null
  untrusted: true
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

export type BoardOptions = {
  epics: { id: string; title: string; done: number; total: number; draft: boolean }[]
  agents: string[]
  types: string[]
  noEpic: number
}

export function boardTab(board: Board, opts: { now: Date; scope?: string; q?: string; epic?: string; agent?: string; type?: string; blocked?: boolean }): {
  columns: { stage: string; cards: TabCard[] }[]
  offscreen: { failed: number; cancelled: number; columns: { stage: string; cards: TabCard[] }[] }
  counts: { all: number; features: number; bugs: number; ops: number }
  total: number
  options: BoardOptions
} {
  const scope = opts.scope === "features" || opts.scope === "bugs" || opts.scope === "ops" ? opts.scope : "all"
  const needle = (opts.q ?? "").trim().toLowerCase().replace(/^#/, "")
  const epicWanted = new Set(listParam(opts.epic))
  const agentWanted = new Set(listParam(opts.agent).map((role) => role.toLowerCase()))
  const typeWanted = new Set(listParam(opts.type).map((type) => type.toLowerCase()))
  const blockedOnly = opts.blocked === true
  const records = board.records()
  const byId = new Map(records.map((record) => [record.id, record]))
  const events = board.events
  const budgetStop = usageStopReport(events, board.config.usage?.stop, opts.now).stopped
  const counts = { all: 0, features: 0, bugs: 0, ops: 0 }
  let columnTotal = 0
  const buckets = new Map<BoardStage, TabCard[]>()
  for (const stage of [...VISIBLE, "failed", "cancelled"] as BoardStage[]) buckets.set(stage, [])
  const staged: { record: BoardRecord; stage: BoardStage; type: string; role: string; epics: Set<string>; blocked: boolean }[] = []
  for (const record of records) {
    if (!BOARD_KINDS.has(record.kind)) continue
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
    const stage = stageOf(record, board.config, opts.now, {
      ownerBlock: blocks.length > 0 || !!guard,
      budgetStop,
      doneAt,
    })
    if (!stage) continue
    const epics = epicAncestors(record, byId)
    const role = cardRole(record)
    const blocked = depends.length > 0
    staged.push({ record, stage, type, role, epics, blocked })
    const passes = (!epicWanted.size || [...epics].some((id) => epicWanted.has(id)) || (epicWanted.has("none") && epics.size === 0))
      && (!agentWanted.size || agentWanted.has(role.toLowerCase()))
      && (!typeWanted.size || typeWanted.has(type.toLowerCase()))
      && (!blockedOnly || blocked)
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
    buckets.get(stage)!.push({
      id: record.id,
      kind: record.kind,
      type,
      title: record.title,
      stage,
      steps: { done, total, current },
      state: STATE[stage],
      ...(reason ? { reason } : {}),
      ...(area ? { area } : {}),
      ...(epic ? { crumb: { epic } } : {}),
      badges: badges.slice(0, 2),
      who: record.run.phase === "leased" && record.run.lease ? record.run.lease.role : (whoRole ?? ""),
      since: stageSince(record, history),
      cost: costOf(events, record.id),
      untrusted: true,
    })
  }
  const kids = partChildren(records)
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
  }
}
