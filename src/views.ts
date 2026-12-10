// Pure board views. No mutation, no touch, no journal write. Surfaces draw this; they do not recompute it.
import type { BoardEvent } from "./events.ts"
import { familyOf, type Config, type FlowEntry } from "./config.ts"
import { published } from "./guards.ts"
import { statusData, type StatusFacts } from "./status.ts"
import { BoardError, type Board, type BoardRecord, type HistoryEntry, type RunnerState } from "./store.ts"
import { branchView } from "./worktree.ts"

export const VIEW_NAMES = ["needs", "board", "agents", "failures", "roadmap", "release", "activity", "record"] as const
export const COLUMN_IDS = ["queued", "in_progress", "in_review", "needs_you", "done", "held", "failed"] as const
export const COLUMN_LABELS: Record<(typeof COLUMN_IDS)[number], string> = {
  queued: "Queued",
  in_progress: "In progress",
  in_review: "In review",
  needs_you: "Needs you",
  done: "Done",
  held: "Held",
  failed: "Failed",
}
export const NEEDS_FIELDS = ["id", "title", "kind", "sinceUtc", "ageSeconds", "decision", "summary", "evidence", "submitter", "reply"] as const
export const CARD_FIELDS = ["id", "title", "step", "role", "tags", "openDependsOn", "blocked", "lease", "work"] as const
export const AGENT_FIELDS = ["role", "class", "family", "model", "state", "held", "lastExit", "consecutiveFailures", "startsToday", "dailyLimit"] as const
export const BOUNDS = {
  needs: 50,
  boardColumn: 100,
  failures: 20,
  roadmap: 200,
  release: 50,
  history: 200,
  activityDefault: 50,
  activityMax: 200,
  detail: 120,
  jsonBytes: 524288,
} as const
export const UNREADABLE_MODEL = "modèle illisible"
export const NOT_SET = "non renseigné"
export const NAME_LOCK = {
  views: [...VIEW_NAMES],
  columns: [...COLUMN_IDS],
  needs: [...NEEDS_FIELDS],
  card: [...CARD_FIELDS],
  lease: ["role", "session", "expiresAt"],
  agent: [...AGENT_FIELDS],
  lastExit: ["outcome", "ts"],
  submitter: ["role", "family"],
  state: ["kind", "detail", "until"],
}

export type ViewName = (typeof VIEW_NAMES)[number]
export type ColumnId = (typeof COLUMN_IDS)[number]

export type ViewsHistory = { created: string; updated: string; entries: readonly HistoryEntry[] }
export type ViewsInput = {
  records: readonly BoardRecord[]
  history: (id: string) => ViewsHistory | undefined
  events: readonly Pick<BoardEvent, "ts" | "type" | "data">[]
  runner: RunnerState
  config: Config
}
export type ViewsOpts = {
  now: Date
  view?: string
  kind?: string
  tag?: string
  role?: string
  id?: string
  /** Activity window. Default 50, clamped to 200. */
  n?: number
  /** Activity event type. Not the board kind filter. */
  type?: string
  /** Main checkout, for a read-only git view of a card branch. */
  project?: string
  /** Role -> "provider/id". Missing or unreadable becomes the plain text "modèle illisible". */
  models?: Record<string, string | undefined>
  stopFile?: boolean
  /** Same families map `openboard status` passes to statusData. */
  families?: Record<string, string | undefined>
  /** Live sessions, when the caller has them (the RPC). */
  live?: StatusFacts["live"]
  /** Role lines from statusData. viewsFromBoard fills this. */
  roleLines?: { role: string; line: string }[]
}

type LeaseView = { role: string; session: string; expiresAt: string }
type WorkView = { branch: string | null; worktree: string | null; commit: string | null }
type Card = {
  id: string
  title: string
  step: string
  role: string | null
  tags: string[]
  openDependsOn: string[]
  blocked: string | null
  lease: LeaseView | null
  work: WorkView | null
  untrusted?: true
}
type NeedsItem = {
  id: string
  title: string
  kind: string
  sinceUtc: string
  ageSeconds: number
  decision: string
  summary: string | null
  evidence: unknown
  submitter: { role: string; family: string } | null
  reply: string
  untrusted?: true
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const roleOf = (entry?: FlowEntry) => entry && "step" in entry ? entry.step.split(".")[0] : undefined

function isVerifyStage(record: BoardRecord, roles: Config["roles"]): boolean {
  const entry = record.flow[record.run.pos]
  if (!entry || !("step" in entry) || record.run.pos === 0) return false
  const prev = record.flow[record.run.pos - 1]
  const role = roleOf(entry)
  return !!prev && "step" in prev && !!role && !!roles[role]?.independent_of
}

function expectedRole(record: BoardRecord): string | null {
  if (record.run.phase === "done" || record.run.pos >= record.flow.length) return null
  return roleOf(record.flow[record.run.pos]) ?? null
}

function stepFraction(record: BoardRecord): string {
  const total = record.flow.length
  if (total === 0) return "0/0"
  if (record.run.phase === "done" || record.run.pos >= total) return `${total}/${total}`
  return `${record.run.pos + 1}/${total}`
}

function leaseActive(record: BoardRecord, now: Date): LeaseView | null {
  const lease = record.run.lease
  if (record.run.phase !== "leased" || !lease || record.run.leaseExpired) return null
  if (Date.parse(lease.expiresAt) <= now.getTime()) return null
  return { role: lease.role, session: lease.session, expiresAt: lease.expiresAt }
}

function openDepends(record: BoardRecord, byId: Map<string, BoardRecord>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const link of record.links) {
    if (link.type !== "depends_on" || seen.has(link.target)) continue
    seen.add(link.target)
    if (!published(byId.get(link.target))) out.push(link.target)
  }
  return out
}

function workOf(record: BoardRecord, runner: RunnerState): WorkView | null {
  const tree = runner.worktrees?.[record.id]
  const raw = record.run.last?.commit
  const commit = typeof raw === "string" && raw ? raw.slice(0, 7) : null
  if (!tree && !commit) return null
  return { branch: tree?.branch ?? null, worktree: tree?.path ?? null, commit }
}

function columnOf(record: BoardRecord, roles: Config["roles"], now: Date): ColumnId {
  if (record.run.phase === "leased" && !leaseActive(record, now)) return "queued"
  if (record.run.phase === "queued") return "queued"
  if (record.run.phase === "awaiting_approval") return "needs_you"
  if (record.run.phase === "done") return "done"
  if (record.run.phase === "held") return "held"
  if (record.run.phase === "failed") return "failed"
  if (record.run.phase === "leased") return isVerifyStage(record, roles) ? "in_review" : "in_progress"
  return "queued"
}

function sinceOf(record: BoardRecord, history: ViewsHistory | undefined): string {
  const entries = history?.entries ?? []
  const want = record.run.phase === "awaiting_approval"
    ? ["approval_requested", "submitted", "accepted", "approved"]
    : ["held", "failed"]
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (want.includes(entry.event)) return entry.ts
  }
  return history?.updated ?? history?.created ?? ""
}

function ageSeconds(sinceUtc: string, now: Date): number {
  const parsed = Date.parse(sinceUtc)
  if (!Number.isFinite(parsed)) return 0
  return Math.max(0, Math.floor((now.getTime() - parsed) / 1000))
}

function replyOf(id: string): string {
  return `Answer the approval form, or /approve ${id} approve|reject`
}

function modelOf(role: string, opts: ViewsOpts, families: Config["families"]): { model: string; family: string } {
  const raw = opts.models?.[role]
  if (typeof raw !== "string" || !raw.includes("/")) return { model: UNREADABLE_MODEL, family: UNREADABLE_MODEL }
  return { model: raw, family: familyOf(raw, families) }
}

function providerText(data: Record<string, unknown>): { text: string; untrusted: boolean } | undefined {
  const keys = ["reason", "summary", "title", "message"] as const
  const look = (value: unknown): { text: string; untrusted: boolean } | undefined => {
    if (!isObject(value)) return
    for (const key of keys) {
      const item = value[key]
      if (typeof item === "string" && item) return { text: item, untrusted: true }
    }
  }
  return look(data) ?? look(data.cause) ?? look(data.pending) ?? look(data.last) ?? look(data.resume)
}

function cutDetail(text: string): { detail: string; cut: boolean } {
  if (text.length <= BOUNDS.detail) return { detail: text, cut: false }
  return { detail: text.slice(0, BOUNDS.detail), cut: true }
}

function actorOf(type: string, data: Record<string, unknown>): string {
  if (typeof data.actor === "string" && data.actor) return data.actor
  if (isObject(data.actor) && typeof data.actor.role === "string") return data.actor.role
  if (typeof data.role === "string" && data.role) return data.role
  if (type.startsWith("runner_")) return "runner"
  return "owner"
}

function recordOf(data: Record<string, unknown>): string | null {
  if (typeof data.id === "string") return data.id
  if (typeof data.record === "string") return data.record
  return null
}

function fieldOrNotSet(fields: Record<string, unknown>, key: string): string {
  const value = fields[key]
  return typeof value === "string" && value ? value : NOT_SET
}

function percent(done: number, total: number): number {
  if (total <= 0) return 0
  const value = Math.round((done / total) * 100)
  return Number.isFinite(value) ? value : 0
}

type Counts = { open: number; approved: number; done: number; held: number; failed: number }

function emptyCounts(): Counts {
  return { open: 0, approved: 0, done: 0, held: 0, failed: 0 }
}

function addCount(counts: Counts, status: string) {
  if (status === "approved" || status === "done" || status === "held" || status === "failed") counts[status]++
  else counts.open++
}

function capList<T>(items: T[], max: number): { items: T[]; truncated?: true } {
  if (items.length <= max) return { items }
  return { items: items.slice(0, max), truncated: true }
}

type Inbound = { type: string; record: BoardRecord }
type Exit = { outcome: "advanced" | "failed" | "neutral"; ts: string }
type StateIndex = {
  records: readonly BoardRecord[]
  byId: Map<string, BoardRecord>
  byKind: Map<string, BoardRecord[]>
  byStatus: Map<string, BoardRecord[]>
  byPhase: Map<string, BoardRecord[]>
  inbound: Map<string, Inbound[]>
  events: ViewsInput["events"]
  running: Map<string, string>
  lastExit: Map<string, Exit>
}

function pushMap<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

/** One pass over records and one pass over the journal. Views read this index. */
function indexState(state: ViewsInput): StateIndex {
  const byId = new Map<string, BoardRecord>()
  const byKind = new Map<string, BoardRecord[]>()
  const byStatus = new Map<string, BoardRecord[]>()
  const byPhase = new Map<string, BoardRecord[]>()
  const inbound = new Map<string, Inbound[]>()
  for (const record of state.records) {
    byId.set(record.id, record)
    pushMap(byKind, record.kind, record)
    pushMap(byStatus, record.status, record)
    pushMap(byPhase, record.run.phase, record)
    for (const link of record.links) pushMap(inbound, link.target, { type: link.type, record })
  }
  const running = new Map<string, string>()
  const lastExit = new Map<string, Exit>()
  for (const event of state.events) {
    const data = event.data
    if (event.type === "runner_started" && typeof data.role === "string" && typeof data.session === "string") running.set(data.role, data.session)
    if (event.type === "runner_stopped" && typeof data.role === "string") {
      running.delete(data.role)
      const outcome = data.outcome
      if (outcome === "advanced" || outcome === "failed" || outcome === "neutral") lastExit.set(data.role, { outcome, ts: event.ts })
    }
  }
  return { records: state.records, byId, byKind, byStatus, byPhase, inbound, events: state.events, running, lastExit }
}

function failedRecords(index: StateIndex): BoardRecord[] {
  const ids = new Set((index.byStatus.get("failed") ?? []).map((record) => record.id))
  for (const record of phaseOf(index, "failed")) ids.add(record.id)
  return index.records.filter((record) => ids.has(record.id))
}

function ofKind(index: StateIndex, kind: string): BoardRecord[] {
  return index.byKind.get(kind) ?? []
}

function phaseOf(index: StateIndex, phase: string): BoardRecord[] {
  return index.byPhase.get(phase) ?? []
}

function inboundOf(index: StateIndex, id: string, type: string): BoardRecord[] {
  const seen = new Set<string>()
  const out: BoardRecord[] = []
  for (const hit of index.inbound.get(id) ?? []) {
    if (hit.type !== type || seen.has(hit.record.id)) continue
    seen.add(hit.record.id)
    out.push(hit.record)
  }
  return out
}

export function views(state: ViewsInput, opts: ViewsOpts): Record<string, unknown> {
  if (opts.view !== undefined && !VIEW_NAMES.includes(opts.view as ViewName)) {
    throw new BoardError(
      "unknown_view",
      `Unknown view ${opts.view}. Valid views: ${VIEW_NAMES.join(", ")}.`,
      `Use one of: ${VIEW_NAMES.join(", ")}.`,
    )
  }
  const want = opts.view as ViewName | undefined
  const index = indexState(state)
  const byId = index.byId
  const now = opts.now
  const out: Record<string, unknown> = { version: 1, now: now.toISOString() }
  let cut = false
  const noteCut = (flag?: true) => { if (flag) cut = true }

  if (!want || want === "needs") {
    const items: NeedsItem[] = []
    for (const record of [...phaseOf(index, "awaiting_approval"), ...phaseOf(index, "held")]) {
      const history = state.history(record.id)
      const sinceUtc = sinceOf(record, history)
      const last = record.run.last
      items.push({
        id: record.id,
        title: record.title,
        kind: record.kind,
        sinceUtc,
        ageSeconds: ageSeconds(sinceUtc, now),
        decision: record.run.pending?.summary ?? record.run.reason ?? (record.run.phase === "awaiting_approval" ? "approve or reject" : NOT_SET),
        summary: record.run.pending ? (record.run.pending.summary ?? record.run.last?.summary ?? null) : null,
        evidence: last?.evidence ?? null,
        submitter: last ? { role: last.role, family: last.family } : null,
        reply: replyOf(record.id),
        untrusted: true,
      })
    }
    items.sort((a, b) => a.sinceUtc < b.sinceUtc ? -1 : a.sinceUtc > b.sinceUtc ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    const capped = capList(items, BOUNDS.needs)
    noteCut(capped.truncated)
    out.needs = { items: capped.items, ...(capped.truncated ? { truncated: true } : {}) }
  }

  if (!want || want === "board") {
    const kind = opts.kind || "task"
    const tag = opts.tag?.trim().toLowerCase()
    const columns = new Map<ColumnId, Card[]>(COLUMN_IDS.map((id) => [id, []]))
    let boardCut = false
    const matched: BoardRecord[] = []
    for (const record of ofKind(index, kind)) {
      if (tag && !record.tags.includes(tag)) continue
      const role = expectedRole(record)
      const lease = leaseActive(record, now)
      if (opts.role && opts.role !== role && opts.role !== lease?.role) continue
      matched.push(record)
    }
    matched.sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : 1))
    for (const record of matched) {
      const lease = leaseActive(record, now)
      const open = openDepends(record, byId)
      const expired = record.run.phase === "leased" && !lease
      const card: Card = {
        id: record.id,
        title: record.title,
        step: stepFraction(record),
        role: expectedRole(record),
        tags: [...record.tags],
        openDependsOn: open,
        blocked: open.length ? `waiting on ${open.join(", ")}` : expired ? "lease expired" : (record.run.phase === "held" || record.run.phase === "failed") && record.run.reason ? record.run.reason : null,
        lease,
        work: workOf(record, state.runner),
        untrusted: true,
      }
      const column = columnOf(record, state.config.roles, now)
      columns.get(column)!.push(card)
    }
    const rendered = COLUMN_IDS.map((id) => {
      const cards = columns.get(id)!
      const capped = capList(cards, BOUNDS.boardColumn)
      if (capped.truncated) boardCut = true
      return { id, cards: capped.items, ...(capped.truncated ? { truncated: true } : {}) }
    })
    noteCut(boardCut || undefined)
    out.board = { kind, columns: rendered, ...(boardCut ? { truncated: true } : {}) }
  }

  if (!want || want === "agents") {
    const day = now.toISOString().slice(0, 10)
    const startsToday = state.runner.days[day] ?? 0
    const dailyLimit = state.config.runner.max_sessions_per_day
    const running = index.running
    const queuedFor = (role: string) => phaseOf(index, "queued").some((record) => expectedRole(record) === role)
    const agents = Object.keys(state.config.roles).sort().map((role) => {
      const spec = state.config.roles[role]!
      const model = modelOf(role, opts, state.config.families)
      const suspended = state.runner.suspended[role]
      const failures = state.runner.failures[role] ?? 0
      const quiet = state.runner.quiet[role] ?? 0
      const retryAt = state.runner.retryUntil[role]
      const lined = opts.roleLines?.find((item) => item.role === role)
      let agentState: { kind: string; detail: string; until: string | null }
      if (lined) agentState = stateFromStatusLine(lined.line, suspended?.until ?? null)
      else if (opts.stopFile) agentState = { kind: "stopped", detail: "stop file", until: null }
      else if (suspended) agentState = { kind: "suspended", detail: suspended.cause?.kind ?? suspended.reason ?? "suspended", until: suspended.until }
      else if (running.has(role)) agentState = { kind: "running", detail: running.get(role)!, until: null }
      else if (startsToday >= dailyLimit) agentState = { kind: "limit", detail: `${startsToday}/${dailyLimit}`, until: null }
      else if (retryAt && (failures > 0 || quiet > 0)) agentState = { kind: "waiting", detail: failures > 0 ? `failure ${failures}` : `quiet ${quiet}`, until: retryAt }
      else if (spec.independent_of && model.model === UNREADABLE_MODEL && queuedFor(role)) agentState = { kind: "blocked", detail: UNREADABLE_MODEL, until: null }
      else agentState = { kind: "waiting", detail: "no eligible records", until: null }
      const lastExit = index.lastExit.get(role) ?? null
      const heldRecord = phaseOf(index, "leased")
        .filter((record) => leaseActive(record, now)?.role === role)
        .sort((a, b) => a.seq - b.seq)[0]
      const heldLease = heldRecord ? leaseActive(heldRecord, now) : null
      return {
        role,
        class: spec.class,
        family: model.family,
        model: model.model,
        state: agentState,
        held: heldRecord && heldLease ? { id: heldRecord.id, lease: heldLease } : null,
        lastExit,
        consecutiveFailures: failures,
        startsToday,
        dailyLimit,
      }
    })
    out.agents = { roles: agents }
  }

  if (want === "failures") {
    const events: Record<string, unknown>[] = []
    let skipped = 0
    for (let i = index.events.length - 1; i >= 0; i--) {
      const event = index.events[i]!
      const data = event.data
      const failedStop = event.type === "runner_stopped" && data.outcome === "failed"
      if (!failedStop && event.type !== "runner_suspended" && event.type !== "runner_refused") continue
      if (events.length >= BOUNDS.failures) { skipped++; continue }
      const cause = isObject(data.cause) ? data.cause : undefined
      events.push({
        ts: event.ts,
        role: typeof data.role === "string" ? data.role : "",
        causeKind: typeof cause?.kind === "string" ? cause.kind : "unknown",
        message: typeof cause?.message === "string" ? cause.message : typeof data.reason === "string" ? data.reason : "",
        untrusted: true,
        record: recordOf(data),
      })
    }
    events.reverse()
    const failed = failedRecords(index).map((record) => {
      const history = state.history(record.id)
      let reason = NOT_SET
      const entries = history?.entries ?? []
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]!
        if ((entry.event === "rejected" || entry.event === "failed") && entry.reason) { reason = entry.reason; break }
      }
      return { id: record.id, title: record.title, reason, untrusted: true as const }
    })
    const failedCapped = capList(failed, BOUNDS.failures)
    if (skipped || failedCapped.truncated) cut = true
    out.failures = { events, records: failedCapped.items, ...(skipped || failedCapped.truncated ? { truncated: true } : {}) }
  }

  if (want === "roadmap") {
    const linkedTo = (id: string) => {
      const seen = new Set<string>()
      const out: BoardRecord[] = []
      for (const hit of index.inbound.get(id) ?? []) {
        if (hit.type !== "part_of" && hit.type !== "targets") continue
        if (seen.has(hit.record.id)) continue
        seen.add(hit.record.id)
        out.push(hit.record)
      }
      return out
    }
    const childIds = (parent: BoardRecord, kind: string) => {
      const ids = new Set<string>()
      for (const record of linkedTo(parent.id)) if (record.kind === kind) ids.add(record.id)
      for (const link of parent.links) {
        if (link.type !== "part_of" && link.type !== "targets") continue
        const child = byId.get(link.target)
        if (child?.kind === kind) ids.add(child.id)
      }
      return ofKind(index, kind).filter((record) => ids.has(record.id))
    }
    const hasParent = (record: BoardRecord, parentKind: string) => {
      for (const link of record.links) {
        if ((link.type === "part_of" || link.type === "targets") && byId.get(link.target)?.kind === parentKind) return true
      }
      for (const hit of index.inbound.get(record.id) ?? []) {
        if ((hit.type === "part_of" || hit.type === "targets") && hit.record.kind === parentKind) return true
      }
      return false
    }
    let nodes = 0
    let treeCut = false
    const toNode = (record: BoardRecord, seen: Set<string>): Record<string, unknown> | undefined => {
      if (seen.has(record.id)) return
      if (nodes >= BOUNDS.roadmap) { treeCut = true; return }
      nodes++
      seen.add(record.id)
      const counts = emptyCounts()
      for (const item of linkedTo(record.id)) addCount(counts, item.status)
      const total = counts.open + counts.approved + counts.done + counts.held + counts.failed
      const nextKind = record.kind === "roadmap_phase" ? "epic" : record.kind === "epic" ? "milestone" : ""
      const children: Record<string, unknown>[] = []
      if (nextKind) {
        for (const child of childIds(record, nextKind)) {
          const node = toNode(child, seen)
          if (node) children.push(node)
        }
      }
      return {
        id: record.id, title: record.title, kind: record.kind,
        date: fieldOrNotSet(record.fields, "date"),
        ...(record.kind === "epic" ? { acceptance: fieldOrNotSet(record.fields, "acceptance") } : {}),
        counts, percent: percent(counts.done, total), children,
      }
    }
    const roots: Record<string, unknown>[] = []
    const seen = new Set<string>()
    for (const kind of ["roadmap_phase", "epic", "milestone"]) {
      for (const record of ofKind(index, kind)) {
        if (seen.has(record.id)) continue
        const parentKind = kind === "epic" ? "roadmap_phase" : kind === "milestone" ? "epic" : ""
        if (parentKind && hasParent(record, parentKind)) continue
        const node = toNode(record, seen)
        if (node) roots.push(node)
      }
    }
    const flat = (kind: string) => ofKind(index, kind).map((record) => ({
      id: record.id, title: record.title, status: record.status,
      date: fieldOrNotSet(record.fields, "date"),
    }))
    const risks = capList(flat("risk"), BOUNDS.roadmap)
    const ideas = capList(flat("idea"), BOUNDS.roadmap)
    if (treeCut || risks.truncated || ideas.truncated) cut = true
    out.roadmap = {
      nodes: roots,
      risks: risks.items,
      ideas: ideas.items,
      ...(treeCut || risks.truncated || ideas.truncated ? { truncated: true } : {}),
    }
  }

  if (want === "release") {
    const releases = ofKind(index, "release").map((record) => {
      const ships = inboundOf(index, record.id, "ships_in")
      const blockers = [
        ...ships.filter((item) => item.run.phase !== "done" && item.status !== "done").map((item) => ({ id: item.id, why: "not done" })),
        ...openDepends(record, byId).map((id) => ({ id, why: "open dependency" })),
      ]
      const checklist = record.flow.map((entry, index) => {
        const step = "step" in entry ? entry.step : "gate" in entry ? entry.gate : "file"
        const stateName = record.run.phase === "done" || index < record.run.pos ? "done" : index === record.run.pos ? "current" : "pending"
        return { step, state: stateName }
      })
      return { id: record.id, title: record.title, status: record.status, phase: record.run.phase, ships: ships.map((item) => ({ id: item.id, title: item.title, status: item.status, phase: item.run.phase })), blockers, checklist }
    })
    const capped = capList(releases, BOUNDS.release)
    noteCut(capped.truncated)
    out.release = { releases: capped.items, ...(capped.truncated ? { truncated: true } : {}) }
  }

  if (want === "activity") {
    const requested = opts.n === undefined ? BOUNDS.activityDefault : Math.min(Math.max(0, Math.floor(opts.n)), BOUNDS.activityMax)
    let detailCut = false
    const rows = []
    for (const event of index.events) {
      const data = event.data
      const record = recordOf(data)
      if (opts.id && record !== opts.id) continue
      if (opts.role && actorOf(event.type, data) !== opts.role && data.role !== opts.role) continue
      if (opts.type && event.type !== opts.type) continue
      const found = providerText(data)
      const cutText = cutDetail(found?.text ?? "")
      if (cutText.cut) detailCut = true
      rows.push({
        ts: event.ts,
        actor: actorOf(event.type, data),
        verb: event.type,
        record,
        detail: cutText.detail,
        ...(found?.untrusted ? { untrusted: true as const } : {}),
      })
    }
    const window = rows.slice(-requested)
    const windowCut = rows.length > requested
    if (windowCut) cut = true
    out.activity = {
      events: window,
      ...(windowCut ? { truncated: true } : {}),
      ...(detailCut ? { detailTruncated: true } : {}),
    }
  }

  if (want === "record") {
    const id = opts.id
    const record = id ? byId.get(id) : undefined
    if (!record) throw new BoardError("not_found", `No record ${id ?? ""}.`, "Use board_list to see record ids.")
    const history = state.history(record.id)
    const entries = history?.entries ?? []
    const historyCut = entries.length > BOUNDS.history
    const verdict = [...entries].reverse().find((entry) => entry.event === "accepted" || entry.event === "rejected")
    if (historyCut) cut = true
    const tree = state.runner.worktrees?.[record.id]
    let branch: { name: string; head: string; ahead: number; merged: boolean } | null = null
    if (tree && opts.project) {
      try {
        const seen = branchView(opts.project, tree)
        branch = { name: seen.name, head: seen.head.slice(0, 64), ahead: seen.ahead, merged: seen.merged }
      } catch { branch = { name: tree.branch, head: tree.head.slice(0, 64), ahead: 0, merged: false } }
    }
    out.record = {
      id: record.id,
      title: record.title,
      body: record.body,
      kind: record.kind,
      status: record.status,
      phase: record.run.phase,
      workflow: record.workflow,
      step: record.run.phase === "done" || record.run.pos >= record.flow.length ? "done" : `${record.run.pos + 1}/${record.flow.length}`,
      tags: [...record.tags],
      cites: [...record.cites],
      links: record.links.map((link) => ({ type: link.type, target: link.target })),
      lease: (() => {
        const active = leaseActive(record, now)
        const lease = record.run.lease
        return active && lease ? { ...active, model: lease.model } : null
      })(),
      reason: record.run.reason ?? null,
      pending: record.run.pending?.summary ?? null,
      last: record.run.last ? { role: record.run.last.role, family: record.run.last.family, model: record.run.last.model, summary: record.run.last.summary ?? null, commit: record.run.last.commit ?? null, evidence: record.run.last.evidence ?? null } : null,
      lastVerdict: verdict ? { verdict: verdict.event === "accepted" ? "accept" : "reject", role: verdict.by?.role ?? null, reason: verdict.reason ?? null, ts: verdict.ts } : null,
      history: entries.slice(-BOUNDS.history),
      branch,
      ...(historyCut ? { truncated: true } : {}),
    }
  }

  if (cut) out.truncated = true
  return fitJson(out)
}

function stateFromStatusLine(line: string, suspendedUntil: string | null): { kind: string; detail: string; until: string | null } {
  if (line.startsWith("stopped:")) return { kind: "stopped", detail: line, until: null }
  if (line.startsWith("suspended")) return { kind: "suspended", detail: line, until: suspendedUntil }
  if (line.startsWith("running")) return { kind: "running", detail: line, until: null }
  if (line.includes("daily limit")) return { kind: "limit", detail: line, until: null }
  if (line.startsWith("blocked:")) return { kind: "blocked", detail: line, until: null }
  return { kind: "waiting", detail: line, until: null }
}

function familiesFromModels(config: Config, models?: Record<string, string | undefined>): Record<string, string | undefined> {
  const families: Record<string, string | undefined> = {}
  for (const [role, spec] of Object.entries(config.roles)) {
    if (!spec.independent_of) continue
    const raw = models?.[role]
    families[role] = typeof raw === "string" && raw.includes("/") ? familyOf(raw, config.families) : undefined
  }
  return families
}

/** Facts that make an agents view use the same role lines as statusData. */
export function viewsStatusFacts(board: Board, opts: ViewsOpts): StatusFacts {
  return {
    now: opts.now,
    stopFile: opts.stopFile,
    families: opts.families ?? familiesFromModels(board.config, opts.models),
    live: opts.live,
    server: { mode: "none" },
    runner: { state: "off", why: "" },
    readonly: true,
  }
}

function jsonSize(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value))
}

function clipUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(text.slice(0, mid)) <= maxBytes) low = mid
    else high = mid - 1
  }
  return text.slice(0, low)
}

function fitJson(result: Record<string, unknown>): Record<string, unknown> {
  const fitted = structuredClone(result)
  if (jsonSize(fitted) <= BOUNDS.jsonBytes) return fitted
  const size = () => jsonSize(fitted)
  fitted.truncated = true
  const listKeys = ["items", "cards", "events", "records", "releases", "risks", "ideas", "nodes", "history", "roles", "children", "ships", "blockers", "checklist"]
  const drop = (value: unknown): boolean => {
    if (!isObject(value)) return false
    for (const key of listKeys) {
      const list = value[key]
      if (Array.isArray(list) && list.length) {
        if (list.length === 1) list.pop()
        else list.splice(Math.ceil(list.length / 2))
        value.truncated = true
        return true
      }
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) {
        for (const item of child) if (drop(item)) return true
      } else if (drop(child)) return true
    }
    return false
  }
  const shrink = (value: unknown): boolean => {
    if (!isObject(value)) return false
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === "string" && Buffer.byteLength(child) > 80) {
        const next = clipUtf8(child, 80)
        if (Buffer.byteLength(next) < Buffer.byteLength(child)) {
          value[key] = next
          return true
        }
      }
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) {
        for (const item of child) if (shrink(item)) return true
      } else if (shrink(child)) return true
    }
    return false
  }
  let guard = 0
  while (size() > BOUNDS.jsonBytes && guard++ < 10000) {
    if (drop(fitted)) continue
    if (shrink(fitted)) continue
    break
  }
  if (size() > BOUNDS.jsonBytes) {
    const version = fitted.version
    const now = fitted.now
    for (const key of Object.keys(fitted)) delete fitted[key]
    fitted.version = version
    fitted.now = now
    fitted.truncated = true
  }
  return fitted
}

/** Read-only projection of a board. Does not call list(), sweep() or touch(). */
export function viewsFromBoard(board: Board, opts: ViewsOpts): Record<string, unknown> {
  const roleLines = statusData(board, viewsStatusFacts(board, opts)).roles.map((role) => ({ role: role.role, line: role.line }))
  return views({
    records: board.records(),
    history: (id) => {
      try { return board.history(id) } catch { return undefined }
    },
    events: board.events,
    runner: board.runner,
    config: board.config,
  }, { ...opts, roleLines, project: opts.project })
}

const ELLIPSIS = "…"
const VISIBLE = "\uFFFD"

function neutralize(text: string): string {
  return text
    .replace(/\u001b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, VISIBLE)
    .replace(/[\u0000-\u001F\u007F\u0080-\u009F]/g, VISIBLE)
}

function historyLine(entry: HistoryEntry): string {
  if (entry.event === "requeued") return `${entry.ts} requeued by owner${entry.reason ? ` ${entry.reason}` : ""}`
  const name = entry.event === "filed" ? "filed" : entry.event === "claimed" ? "claim" : entry.event === "submitted" ? "submit" : entry.event === "accepted" || entry.event === "rejected" ? "verify" : entry.event === "approved" ? "decision" : entry.event
  return `${entry.ts} ${name}${entry.by?.role ? ` ${entry.by.role}` : ""}${entry.reason ? ` ${entry.reason}` : ""}`
}

function fitWidth(text: string, width: number): string {
  const chars = [...text]
  if (chars.length <= width) return text
  if (width <= 1) return ELLIPSIS
  return chars.slice(0, width - 1).join("") + ELLIPSIS
}

function line(text: string, width: number): string {
  return fitWidth(neutralize(text), width)
}

/** Text render of a views() result. No color. Cells that do not fit end with …. */
export function renderViews(result: Record<string, unknown>, width = 80): string {
  const lines: string[] = []
  const push = (text: string) => lines.push(line(text, width))
  if (result.needs && typeof result.needs === "object") {
    const needs = result.needs as { items?: NeedsItem[]; truncated?: boolean }
    push(`needs${needs.truncated ? " (truncated)" : ""}`)
    if (!needs.items?.length) push("  (none)")
    for (const item of needs.items ?? []) push(`  ${item.id}  ${item.kind}  ${item.ageSeconds}s  ${item.title}`)
  }
  if (result.board && typeof result.board === "object") {
    const board = result.board as { kind?: string; columns?: { id: ColumnId; cards?: Card[]; truncated?: boolean }[]; truncated?: boolean }
    push(`board ${board.kind ?? "task"}${board.truncated ? " (truncated)" : ""}`)
    for (const column of board.columns ?? []) {
      push(`  ${COLUMN_LABELS[column.id] ?? column.id}${column.truncated ? " (truncated)" : ""}`)
      if (!column.cards?.length) push("    (none)")
      for (const card of column.cards ?? []) {
        const lease = card.lease ? `  lease ${card.lease.role} ${card.lease.session} until ${card.lease.expiresAt}` : ""
        const blocked = card.blocked ? `  ${card.blocked}` : ""
        const tags = card.tags.length ? `  ${card.tags.join(",")}` : ""
        const work = card.work?.branch ? `  work: ${card.work.branch}` : card.work?.commit ? `  work: commit ${card.work.commit}` : card.work?.worktree ? `  work: ${card.work.worktree}` : ""
        push(`    ${card.id}  ${card.step}  ${card.role ?? "-"}  ${card.title}${tags}${lease}${blocked}${work}`)
      }
    }
  }
  if (result.agents && typeof result.agents === "object") {
    const agents = result.agents as { roles?: { role: string; class: string; family: string; model: string; state: { kind: string; detail: string }; lastExit: { outcome: string } | null; consecutiveFailures: number; startsToday: number; dailyLimit: number }[] }
    push("agents")
    for (const agent of agents.roles ?? []) {
      const exit = agent.lastExit ? agent.lastExit.outcome : "none"
      push(`  ${agent.role}  ${agent.class}  ${agent.family}  ${agent.model}  ${agent.state.kind}  ${agent.state.detail}  exit ${exit}  failures ${agent.consecutiveFailures}  starts ${agent.startsToday}/${agent.dailyLimit}`)
    }
  }
  if (result.failures && typeof result.failures === "object") {
    const failures = result.failures as { events?: { ts: string; role: string; causeKind: string; message: string; record: string | null }[]; records?: { id: string; reason: string }[]; truncated?: boolean }
    push(`failures${failures.truncated ? " (truncated)" : ""}`)
    for (const event of failures.events ?? []) push(`  ${event.ts}  ${event.role}  ${event.causeKind}  ${event.record ?? "-"}  ${event.message}`)
    for (const record of failures.records ?? []) push(`  record ${record.id}  ${record.reason}`)
    if (!failures.events?.length && !failures.records?.length) push("  (none)")
  }
  if (result.roadmap && typeof result.roadmap === "object") {
    const roadmap = result.roadmap as { nodes?: { id: string; title: string; percent: number; children?: { id: string; title: string }[] }[]; risks?: { id: string; title: string }[]; ideas?: { id: string; title: string }[]; truncated?: boolean }
    push(`roadmap${roadmap.truncated ? " (truncated)" : ""}`)
    const walk = (nodes: { id: string; title: string; percent: number; children?: { id: string; title: string; percent?: number; children?: never[] }[] }[] | undefined, indent: string) => {
      for (const node of nodes ?? []) {
        push(`${indent}${node.id}  ${node.percent}%  ${node.title}`)
        walk(node.children as never, indent + "  ")
      }
    }
    walk(roadmap.nodes, "  ")
    for (const risk of roadmap.risks ?? []) push(`  risk ${risk.id}  ${risk.title}`)
    for (const idea of roadmap.ideas ?? []) push(`  idea ${idea.id}  ${idea.title}`)
    if (!roadmap.nodes?.length && !roadmap.risks?.length && !roadmap.ideas?.length) push("  (none)")
  }
  if (result.release && typeof result.release === "object") {
    const release = result.release as { releases?: { id: string; title: string; status: string; blockers: { id: string }[] }[]; truncated?: boolean }
    push(`release${release.truncated ? " (truncated)" : ""}`)
    if (!release.releases?.length) push("  (none)")
    for (const item of release.releases ?? []) push(`  ${item.id}  ${item.status}  ${item.title}  blockers ${item.blockers.length}`)
  }
  if (result.activity && typeof result.activity === "object") {
    const activity = result.activity as { events?: { ts: string; actor: string; verb: string; record: string | null; detail: string }[]; truncated?: boolean }
    push(`activity${activity.truncated ? " (truncated)" : ""}`)
    if (!activity.events?.length) push("  (none)")
    for (const event of activity.events ?? []) push(`  ${event.ts}  ${event.actor}  ${event.verb}  ${event.record ?? "-"}  ${event.detail}`)
  }
  if (result.record && typeof result.record === "object") {
    const record = result.record as {
      id: string; title: string; kind: string; status: string; phase: string; step: string; body: string
      tags: string[]; links: { type: string; target: string }[]; cites?: string[]
      lease?: { role: string; session: string; expiresAt: string } | null
      reason?: string | null; pending?: string | null
      lastVerdict?: { verdict: string; role: string | null; reason: string | null } | null
      history?: HistoryEntry[]
      branch?: { name: string; head: string; ahead: number; merged: boolean } | null
    }
    push(`${record.id}  ${record.title}`)
    push(`kind: ${record.kind}  status: ${record.status}  phase: ${record.phase}  step: ${record.step}`)
    if (record.cites?.length) push(`cites: ${record.cites.join(", ")}`)
    if (record.tags.length) push(`tags: ${record.tags.join(", ")}`)
    for (const link of record.links) push(`${link.type}: ${link.target}`)
    if (record.lease) push(`lease: ${record.lease.role} ${record.lease.session} until ${record.lease.expiresAt}`)
    if (record.reason) push(`reason: ${record.reason}`)
    if (record.pending) push(`pending: ${record.pending}`)
    if (record.branch) push(`branch: ${record.branch.name}  ${record.branch.head}  ahead ${record.branch.ahead}  merged ${record.branch.merged ? "yes" : "no"}`)
    if (record.lastVerdict) push(`last verdict: ${record.lastVerdict.verdict} by ${record.lastVerdict.role ?? "unknown"}${record.lastVerdict.reason ? ` — ${record.lastVerdict.reason}` : ""}`)
    if (record.body) push(record.body)
    const history = record.history ?? []
    if (history.length) {
      push("history:")
      const shown = history.length > 20 ? history.slice(-20) : history
      if (history.length > 20) push(`  ${ELLIPSIS}`)
      for (const entry of shown) push(`  ${historyLine(entry)}`)
    }
  }
  if (result.truncated === true) push("(truncated)")
  return lines.join("\n")
}
