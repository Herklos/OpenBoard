import { readActivity, type ActivityLine } from "./activity.ts"
import { activityPage } from "./activity-page.ts"
import { partialUsageText, recordUsage, todayUsage, usageStopReport } from "./stats.ts"
// Pure board views. No mutation, no touch, no journal write. Surfaces draw this; they do not recompute it.
import { basename, dirname } from "node:path"
import type { BoardEvent } from "./events.ts"
import { breakerLine, loginGroups, loginNeededLine, sanitizeProviderText } from "./cause.ts"
import { familyOf, triggerMatches, type Config, type FlowEntry } from "./config.ts"
import { cardEvents, failureOf, liveAgents, roleIsBusy, runnerGate, waitingReason } from "./observe.ts"
import { providerGuidance } from "./credentials.ts"
import { acceptanceText, dependencies, guardBlockedSentence, openClaimGuard, published } from "./guards.ts"
import { runsBySeries, seriesBlock, type SeriesBlock } from "./repeat.ts"
import { ancestorsOf, childrenOf, parentId } from "./relations.ts"
import { rollup } from "./rollup.ts"
import { cardVersions } from "./card-version.ts"
import { decisionSeen, groupHash } from "./inbox.ts"
import { canonicalDomain } from "./domain-alias.ts"
import { domainTag } from "./decisions.ts"
import { boardRoot } from "./root.ts"
import { duration } from "./web/text.ts"
import { parkCommands, parkGate, parkReply, statusData, type StatusFacts } from "./status.ts"
import { boardHealth, boardNext } from "./health.ts"
import { setupView } from "./setup.ts"
import { BoardError, historyActorOf, stepLabel, type Board, type BoardRecord, type HistoryBy, type HistoryEntry, type NeedsReason, type RunnerState } from "./store.ts"
import { suggestionRows } from "./context-suggestions.ts"
import { contextDraftNeed } from "./context-draft.ts"
import { clip } from "./text.ts"
import { branchView } from "./worktree.ts"

export const VIEW_NAMES = ["needs", "board", "agents", "failures", "roadmap", "release", "activity", "record", "domains", "records"] as const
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
export const NEEDS_FIELDS = ["id", "title", "kind", "sinceUtc", "ageSeconds", "decision", "summary", "evidence", "submitter", "reply", "commands", "seen", "requeueable", "gate", "domain", "blockers", "options", "groupKey", "sameAs", "sameAsHash"] as const
export const CARD_FIELDS = ["id", "title", "step", "role", "tags", "openDependsOn", "blocked", "lease", "work"] as const
export const AGENT_FIELDS = ["role", "class", "family", "model", "state", "held", "lastExit", "consecutiveFailures", "startsToday", "dailyLimit", "roleSessions"] as const
export const DOMAIN_FIELDS = ["name", "title", "icon", "owns", "screens", "default_new", "badge", "workflows"] as const
export const RECORD_ROW_FIELDS = ["id", "title", "kind", "status", "column", "step", "role", "refs", "domain", "untrusted", "fields"] as const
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
  records: 100,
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
  domain: [...DOMAIN_FIELDS],
  recordRow: [...RECORD_ROW_FIELDS],
}

function viewBlockers(blockers: NeedsReason["blockers"], since: string) {
  return blockers?.map((blocker) => typeof blocker === "string"
    ? { kind: "other", cause: blocker, since }
    : { ...blocker, since: blocker.since ?? since })
}

function openWorkBlocks(events: readonly Pick<BoardEvent, "ts" | "type" | "data">[], id: string) {
  const open: { kind: string; cause: string; since: string }[] = []
  for (const event of events) {
    if (event.data.id !== id) continue
    if (event.type === "unblock") open.length = 0
    else if (event.type === "block" && typeof event.data.kind === "string" && typeof event.data.cause === "string")
      open.push({ kind: event.data.kind, cause: event.data.cause, since: event.ts })
  }
  return open
}

function handoffRows(events: readonly Pick<BoardEvent, "ts" | "type" | "data">[], id: string) {
  const rows: { id: string; session: string; role: string; text: string; at: string }[] = []
  for (const event of events) {
    if (event.type !== "handoff" || event.data.id !== id || typeof event.data.text !== "string") continue
    rows.push({
      id, session: String(event.data.session ?? ""), role: String(event.data.role ?? ""),
      text: event.data.text, at: typeof event.data.at === "string" ? event.data.at : event.ts,
    })
  }
  return rows.slice(-3).reverse()
}

function latestHandoff(events: readonly Pick<BoardEvent, "ts" | "type" | "data">[], byId: Map<string, BoardRecord>) {
  let found: { id: string; title: string; role: string; at: string; text: string } | undefined
  for (const event of events) {
    if (event.type !== "handoff" || typeof event.data.id !== "string" || typeof event.data.text !== "string") continue
    const at = typeof event.data.at === "string" ? event.data.at : event.ts
    found = {
      id: event.data.id,
      title: byId.get(event.data.id)?.title ?? "",
      role: String(event.data.role ?? ""),
      at,
      text: event.data.text.length > 160 ? event.data.text.slice(0, 160) : event.data.text,
    }
  }
  return found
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
  /** Comma-separated statuses for the records view. */
  status?: string
  /** Activity window. Default 50, clamped to 200. */
  n?: number
  /** Activity event type. Not the board kind filter. */
  type?: string
  /** Activity page window: 24h, 7d or 30d. Default 24h. */
  range?: string
  /** Activity page filter: all, you, agents or problems. */
  filter?: string
  /** Activity page text query. */
  q?: string
  /** Activity page cursor for the next older page. */
  cursor?: string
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
  roleLines?: { role: string; line: string; claimMs?: number }[]
  /** Provider ids from opencode auth. Omit when the store could not be read. */
  credentialNames?: Set<string>
  needsIds?: boolean
  boardDir?: string
  activity?: readonly ActivityLine[]
  roots?: readonly string[]
}

type LeaseView = { role: string; session: string; expiresAt: string }
type WorkView = { branch: string | null; worktree: string | null; commit: string | null }
type Card = {
  ageSeconds?: number
  id: string
  title: string
  workflow?: string
  step: string
  role: string | null
  tags: string[]
  openDependsOn: string[]
  blocked: string | null
  lease: LeaseView | null
  work: WorkView | null
  parent?: string
  childCount?: number
  progress?: { done: number; total: number }
  untrusted?: true
}
type NeedsItem = Omit<NeedsReason, "summary" | "blockers"> & {
  blockers?: ReturnType<typeof viewBlockers>
  sameAs?: string[]
  sameAsHash?: string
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
  commands: string[]
  seen: { phase: string; step: string; pendingHash: string } | null
  requeueable: boolean
  gate: boolean
  domain: string | null
  blocked?: string
  waitingReason?: { kind?: string; code: string; text: string }
  untrusted?: true
}

function domainTagOf(record: BoardRecord, config: Config): string | null {
  if (record.kind !== "decision") return null
  return domainTag(record.tags, Object.values(config.domains).map((domain) => canonicalDomain(domain.name)))
}

function domainOf(record: BoardRecord, config: Config): string | null {
  if (record.domain) return record.domain
  for (const domain of Object.values(config.domains)) {
    if ((domain.owns ?? []).includes(record.kind)) return domain.name
  }
  return null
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

export function unrecordedLease(record: { run: { leaseExpired?: boolean } }): string {
  return record.run.leaseExpired ? "lease expired (not yet recorded)" : ""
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
  if (record.run.phase === "cancelled" || record.status === "cancelled") return "done"
  if (record.run.phase === "leased" && !leaseActive(record, now)) return "queued"
  if (record.run.phase === "queued") return "queued"
  if (record.run.phase === "awaiting_approval") return "needs_you"
  if (record.run.phase === "done") return "done"
  if (record.run.phase === "held") return "held"
  if (record.run.phase === "failed") return "failed"
  if (record.run.phase === "leased") return isVerifyStage(record, roles) ? "in_review" : "in_progress"
  return "queued"
}

export function pulseFromBoard(board: Board, now: Date) {
  const records = board.records()
  return {
    domains: Object.values(board.config.domains).filter((domain) => domain.scope !== "global").map((domain) => {
      const owned = records.filter((record) => domainOf(record, board.config) === domain.name)
      const columns = owned.map((record) => columnOf(record, board.config.roles, now))
      const waiting = columns.filter((column) => column === "needs_you" || column === "held").length
      const suspended = (role: string) => Object.hasOwn(board.runner.suspended, role)
      const blocked = Object.keys(domain.roles ?? {}).some(suspended)
        || domain.workflows.some((name) => board.config.workflows[name]?.flow.some((entry) => {
          const role = roleOf(entry)
          return role && suspended(role)
        }))
        || owned.some((record) => record.run.phase === "failed" || record.status === "blocked"
          || record.run.reason?.startsWith("blocked:") || (record.run.phase === "queued" && board.blockedBy(record.id).length > 0))
      const active = columns.filter((column) => column === "queued" || column === "in_progress" || column === "in_review").length
      const state = blocked ? "Blocked" : waiting ? "Needs you" : active ? "On track" : "Healthy"
      return {
        name: domain.name, title: domain.title, metric: { value: owned.length, label: "Records" },
        context: domain.summary, state, waiting, screen: domain.screens?.[0]?.id ?? "board",
      }
    }),
  }
}

export function waitingEntry(record: BoardRecord, history: ViewsHistory | undefined): HistoryEntry | undefined {
  const entries = history?.entries ?? []
  const want = record.run.phase === "awaiting_approval"
    ? ["approval_requested", "submitted", "accepted", "approved"]
    : ["held", "failed"]
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (want.includes(entry.event)) return entry
  }
}

export type SignalLink = { id: string; status: string; phase: string; seq: number }
export type SignalFace = { status: "new" | "progress" | "shipped" | "closed"; statusDrivenBy?: string; note?: string }

export function signalStatus(signal: { status: string; run: { phase: string; reason?: string } }, linked: SignalLink[]): SignalFace {
  if (signal.run.phase === "cancelled" || signal.status === "cancelled") {
    const note = signal.run.reason
    return { status: "closed", ...(note ? { note } : {}) }
  }
  const live = linked.filter((row) => row.phase !== "cancelled" && row.status !== "cancelled").sort((a, b) => a.seq - b.seq)
  if (!live.length) return { status: "new" }
  const open = live.find((row) => row.status !== "done" && row.phase !== "done")
  if (open) return { status: "progress", statusDrivenBy: open.id }
  return { status: "shipped", statusDrivenBy: live[0]!.id }
}

export function decisionStatus(record: { status: string; run: { phase: string; pending?: { reason?: unknown } } }): "needs" | "decided" | "superseded" | "open" {
  if (record.run.phase === "cancelled" || record.status === "cancelled") return "superseded"
  if (record.run.phase === "done" || record.status === "done") return "decided"
  if (record.run.phase === "awaiting_approval" || record.run.pending?.reason) return "needs"
  return "open"
}

const SIGNAL_KINDS = new Set(["idea", "feedback", "risk"])
const SIGNAL_FILTER = new Set(["new", "progress", "shipped", "closed"])
const DECISION_FILTER = new Set(["needs", "decided", "superseded"])

export function signalsView(board: Board, now: Date, status?: string | null): { error: "invalid" } | { counts: { new: number; progress: number; shipped: number; closed: number }; items: { id: string; kind: string; title: string; domain: string | null; age: number; status: SignalFace["status"]; statusDrivenBy?: string; links: string[]; note?: string }[] } {
  if (status && !SIGNAL_FILTER.has(status)) return { error: "invalid" }
  const records = board.records()
  const byRef = new Map<string, BoardRecord[]>()
  for (const record of records) {
    for (const id of record.refs ?? []) {
      const list = byRef.get(id) ?? []
      list.push(record)
      byRef.set(id, list)
    }
  }
  const counts = { new: 0, progress: 0, shipped: 0, closed: 0 }
  const rows: { created: string; seq: number; id: string; kind: string; title: string; domain: string | null; age: number; status: SignalFace["status"]; statusDrivenBy?: string; links: string[]; note?: string }[] = []
  for (const record of records) {
    if (!SIGNAL_KINDS.has(record.kind)) continue
    const linked = (byRef.get(record.id) ?? []).sort((a, b) => a.seq - b.seq)
    const face = signalStatus(record, linked.map((row) => ({ id: row.id, status: row.status, phase: row.run.phase, seq: row.seq })))
    counts[face.status] += 1
    const created = board.history(record.id).created
    rows.push({
      created, seq: record.seq, id: record.id, kind: record.kind, title: record.title,
      domain: domainOf(record, board.config), age: ageSeconds(created, now), status: face.status,
      ...(face.statusDrivenBy ? { statusDrivenBy: face.statusDrivenBy } : {}),
      links: linked.map((row) => row.id),
      ...(face.note ? { note: face.note } : {}),
    })
  }
  rows.sort((a, b) => b.created.localeCompare(a.created) || b.seq - a.seq)
  const items = (status ? rows.filter((row) => row.status === status) : rows).map(({ created: _created, seq: _seq, ...row }) => row)
  return { counts, items }
}

export function decisionsView(board: Board, status?: string | null): { error: "invalid" } | { counts: { all: number; needs: number; decided: number; superseded: number }; items: { id: string; title: string; status: string; from?: string; date: string }[] } {
  if (status && !DECISION_FILTER.has(status)) return { error: "invalid" }
  const counts = { all: 0, needs: 0, decided: 0, superseded: 0 }
  const rows: { created: string; seq: number; id: string; title: string; status: string; from?: string; date: string }[] = []
  for (const record of board.records()) {
    if (record.kind !== "decision") continue
    const face = decisionStatus(record)
    counts.all += 1
    if (face !== "open") counts[face] += 1
    const from = record.links.find((link) => link.type === "part_of")?.target
    const created = board.history(record.id).created
    rows.push({ created, seq: record.seq, id: record.id, title: record.title, status: face, ...(from ? { from } : {}), date: created.slice(0, 10) })
  }
  rows.sort((a, b) => b.created.localeCompare(a.created) || b.seq - a.seq)
  const items = (status ? rows.filter((row) => row.status === status) : rows).map(({ created: _created, seq: _seq, ...row }) => row)
  return { counts, items }
}

function ageSeconds(sinceUtc: string, now: Date): number {
  const parsed = Date.parse(sinceUtc)
  if (!Number.isFinite(parsed)) return 0
  return Math.max(0, Math.floor((now.getTime() - parsed) / 1000))
}

function replyOf(record: BoardRecord): string {
  return parkReply(record)
}

function commandsOf(record: BoardRecord): string[] {
  return parkCommands(record)
}

function modelOf(role: string, opts: ViewsOpts, families: Config["families"]): { model: string; family: string } {
  const raw = opts.models?.[role]
  if (typeof raw !== "string" || !raw.includes("/")) return { model: UNREADABLE_MODEL, family: UNREADABLE_MODEL }
  return { model: raw, family: familyOf(raw, families) }
}

function configReloadDetail(data: Record<string, unknown>): string | undefined {
  if (data.recovered !== true && !Array.isArray(data.changed)) return
  const changed = Array.isArray(data.changed)
    ? data.changed.filter((item): item is string => typeof item === "string" && item.length > 0).join(", ")
    : ""
  return `config reloaded: ${data.recovered === true && !changed ? "recovered (no changes)" : changed}`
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
  return { detail: clip(text, BOUNDS.detail), cut: true }
}

const SYSTEM_EVENTS = new Set([
  "server_started", "server_demoted", "domain_installed", "lease_release_skipped",
  "inbox_applied", "inbox_refused",
])

function roleFrom(value: unknown): string | undefined {
  if (!isObject(value)) return
  if (typeof value.role === "string" && value.role) return value.role
}

function ownerLabel(via: unknown): string {
  if (via === "web") return "You (web)"
  if (via === "cli") return "You (cli)"
  return "You"
}

export function actorOf(type: string, data: Record<string, unknown>, hist?: HistoryBy | null): string {
  if (typeof data.actor === "string" && data.actor) {
    if (data.actor === "owner") return ownerLabel(data.via)
    return data.actor
  }
  if (isObject(data.actor) && typeof data.actor.role === "string") {
    if (data.actor.role === "owner") return ownerLabel(data.via)
    return data.actor.role
  }
  if (type === "runner_fallback" && typeof data.role === "string") return data.role
  if (type.startsWith("runner_")) return "Runner"
  if (SYSTEM_EVENTS.has(type)) return "System"
  const role = hist?.role
    ?? roleFrom(data.by) ?? roleFrom(data.lease) ?? roleFrom(data.last)
    ?? (typeof data.role === "string" && data.role ? data.role : undefined)
  if (role === "owner") return ownerLabel(data.via)
  if (role) return role
  return "System"
}

export function isSystemActivity(verb: string): boolean {
  return SYSTEM_EVENTS.has(verb) || verb.startsWith("runner_")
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
    if (event.type === "server_started") running.clear()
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

const STAGE_ORDER = ["draft", "ready", "running", "review", "needs_you"] as const

function stageName(flow: readonly FlowEntry[], pos: number, phase: string, leased: boolean, roles: Config["roles"]): (typeof STAGE_ORDER)[number] | null {
  if (phase === "cancelled" || phase === "failed" || phase === "done") return null
  if (leased || phase === "leased") return "running"
  if (phase === "awaiting_approval" || phase === "held") return "needs_you"
  const step = flow[pos]
  if (!step || !("step" in step)) return null
  const klass = roles[step.step.split(".")[0] ?? ""]?.class
  if (klass === "manager") return "draft"
  if (klass === "validator") return "review"
  return "ready"
}

function walkStages(
  events: readonly { ts: string; type: string; data: Record<string, unknown> }[],
  id: string,
  flow: readonly FlowEntry[],
  roles: Config["roles"],
  nowMs?: number,
): { times: { stage: (typeof STAGE_ORDER)[number]; ms: number }[]; now: (typeof STAGE_ORDER)[number] | null } {
  const totals: Record<(typeof STAGE_ORDER)[number], number> = { draft: 0, ready: 0, running: 0, review: 0, needs_you: 0 }
  let pos = 0
  let phase = "queued"
  let leased = false
  let stage: (typeof STAGE_ORDER)[number] | null = null
  let since = 0
  let started = false
  const close = (at: number) => { if (stage && at > since) totals[stage] += at - since }
  for (const event of events) {
    if (event.data.id !== id) continue
    const at = Date.parse(event.ts)
    if (!Number.isFinite(at)) continue
    if (!started && event.type !== "filed") continue
    close(at)
    if (event.type === "filed") { pos = 0; phase = "queued"; leased = false }
    else if (event.type === "claimed") { leased = true; phase = "leased" }
    else if (event.type === "released" || event.type === "lease_expired" || event.type === "lease_released" || event.type === "requeued") { leased = false; phase = "queued" }
    else if (event.type === "advanced" || event.type === "held") {
      leased = false
      if (typeof event.data.pos === "number") pos = event.data.pos
      if (typeof event.data.phase === "string") phase = event.data.phase
    } else if (event.type === "cancelled") { leased = false; phase = "cancelled" }
    stage = stageName(flow, pos, phase, leased, roles)
    since = at
    started = true
  }
  if (started && nowMs !== undefined) close(nowMs)
  return { times: STAGE_ORDER.map((name) => ({ stage: name, ms: totals[name] })), now: started ? stage : null }
}

function sentBackOf(events: readonly { type: string; data: Record<string, unknown> }[], id: string): { times: number; rule?: string; clause: string } | undefined {
  const rows = events.filter((event) => {
    if (event.data.id !== id) return false
    if (event.type === "advanced" && typeof event.data.reason === "string" && event.data.last === undefined) return true
    return event.type === "held" && typeof event.data.reason === "string" && event.data.reason.startsWith("loop_exhausted:")
  })
  if (!rows.length) return
  const last = rows[rows.length - 1]!
  const reason = String(last.data.reason)
  const clause = reason.startsWith("loop_exhausted:") ? reason.slice("loop_exhausted:".length).trim() : reason
  const rule = typeof last.data.rule === "string" ? last.data.rule : undefined
  return { times: rows.length, ...(rule ? { rule } : {}), clause }
}

function questionThreads(events: readonly { ts: string; type: string; data: Record<string, unknown> }[], id: string) {
  const open: { question: string; askedBy: string; at: string; state: "open" | "answered"; answer?: string; answeredBy?: string; answeredAt?: string }[] = []
  const done: typeof open = []
  for (const event of events) {
    if (event.data.id !== id) continue
    if (event.type === "block" && event.data.kind === "question" && typeof event.data.cause === "string") {
      open.push({ question: event.data.cause, askedBy: typeof event.data.role === "string" ? event.data.role : "", at: event.ts, state: "open" })
    } else if (event.type === "unblock") {
      const answer = typeof event.data.note === "string" && event.data.note ? event.data.note : undefined
      const answeredBy = typeof event.data.role === "string" ? event.data.role : undefined
      for (const item of open) done.push({ ...item, state: "answered", ...(answer ? { answer } : {}), ...(answeredBy ? { answeredBy } : {}), answeredAt: event.ts })
      open.length = 0
    }
  }
  return [...done, ...open]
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
  const guardById = new Map<string, { role: string; code: string; text: string }>()
  for (const record of index.records) {
    const role = expectedRole(record)
    const refusal = openClaimGuard(record, (id) => byId.get(id), () => index.records, now)
    if (!role || !refusal) continue
    guardById.set(record.id, { role, code: refusal.code, text: guardBlockedSentence(record.id, refusal) })
  }
  const gate = runnerGate(state.config, process.env, opts.boardDir, opts.stopFile, state.events, now)
  const signalsOf = (record: BoardRecord) => {
    const column = columnOf(record, state.config.roles, now)
    const depends = record.kind === "task" ? openDepends(record, index.byId) : []
    const role = expectedRole(record)
    const lease = record.run.lease
    const reason = waitingReason({
      column,
      depends,
      gate,
      busy: !!role && roleIsBusy(state.events, state.config, role),
      leaseActive: record.run.phase === "queued" && !!lease && Date.parse(lease.expiresAt) > now.getTime(),
      triggered: triggerMatches(record, state.config.runner.triggers),
      heldText: record.run.reason?.replace(/^rejected:\s*/, "") || record.run.reason || undefined,
      approvalText: record.run.pending?.summary ?? undefined,
      id: record.id,
      events: state.events,
      leaseExpired: !!lease && Date.parse(lease.expiresAt) <= now.getTime(),
      guard: guardById.has(record.id) ? { code: guardById.get(record.id)!.code, text: guardById.get(record.id)!.text } : undefined,
    })
    const failure = failureOf(record, state.events, state.history(record.id)?.updated)
    return { ...(reason ? { waitingReason: reason } : {}), ...(failure ? { failure } : {}) }
  }
  const out: Record<string, unknown> = { version: 1, now: now.toISOString() }
  let cut = false
  const usage = !want || ["record", "records", "needs", "board"].includes(want) ? recordUsage(state.events) : undefined
  const repeatRuns = runsBySeries(state.events, (id) => {
    const record = byId.get(id)
    if (!record) return
    const spent = usage?.get(id)
    return {
      status: record.status, phase: record.run.phase, column: columnOf(record, state.config.roles, now),
      sessions: spent?.sessions ?? 0, ...(spent?.cost_usd === undefined ? {} : { cost_usd: spent.cost_usd }),
    }
  })
  const runNo = new Map<string, { series: string; run: number }>()
  for (const [seriesId, runs] of repeatRuns) {
    const ordered = [...runs].sort((a, b) => a.filedAt < b.filedAt ? -1 : a.filedAt > b.filedAt ? 1 : a.id < b.id ? -1 : 1)
    ordered.forEach((run, index) => runNo.set(run.id, { series: seriesId, run: index + 1 }))
  }
  const spawnGuardOf = (record: BoardRecord): { sentence: string; command: string } | null => {
    if (!record.repeat) return null
    const name = record.repeat.run_workflow ?? (record.kind === "task" ? record.workflow : "")
    const workflow = name ? state.config.workflows[name] : undefined
    if (!workflow) return null
    const cites = record.kind === "spec_row" && record.status === "approved" ? [record.id] : [...record.cites]
    const shadow: BoardRecord = {
      ...record, id: `${record.id}#run`, kind: "task", workflow: name, flow: workflow.flow, cites, links: [], status: "open",
      run: { pos: 0, phase: "queued", loops: 0 },
    }
    const refusal = openClaimGuard(shadow, (id) => byId.get(id), () => index.records, now)
    if (!refusal) return null
    const pending = cites.find((id) => byId.get(id)?.status !== "approved")
    const command = refusal.code === "spec_rows_not_approved" && pending ? `openboard approve ${pending} --yes` : refusal.next
    return { sentence: guardBlockedSentence(record.id, refusal), command }
  }
  const describeSeries = (record: BoardRecord): { block: SeriesBlock; guard: { sentence: string; command: string } | null } | undefined => {
    if (!record.repeat) return
    const guard = spawnGuardOf(record)
    const block = seriesBlock(now, state.history(record.id)?.created ?? now.toISOString(), record.repeat, repeatRuns.get(record.id) ?? [], guard?.sentence ?? null)
    return { block, guard }
  }
  const versions = cardVersions(state.events)
  function cardFields(record: BoardRecord, full = false) {
    const { goal, acceptance, scope, risks, notes } = record.fields
    const role = expectedRole(record) ?? roleOf(record.flow.slice(0, record.run.pos + 1).findLast((entry) => "step" in entry))
    const depends = full ? dependencies(record) : []
    const spend = usage?.get(record.id)
    return {
      version: versions.get(record.id) ?? 0,
      ...(role ? { owner_role: role } : {}),
      ...(typeof goal === "string" && full ? { goal } : {}),
      ...(Array.isArray(acceptance) ? { acceptance } : typeof acceptance === "string" && full ? { legacyAcceptance: acceptance } : {}),
      ...(scope && full ? { scope } : {}),
      ...(Array.isArray(risks) ? { risks } : {}),
      ...(typeof notes === "string" && full ? { notes } : {}),
      ...(spend ? { usage: spend } : {}),
      ...(depends.length ? { depends_on: depends } : {}),
    }
  }

  const noteCut = (flag?: true) => { if (flag) cut = true }

  if (!want || want === "needs") {
    const items: NeedsItem[] = []
    const waitingSeq = new Map<string, number>()
    for (const record of [...phaseOf(index, "awaiting_approval"), ...phaseOf(index, "held")]) {
      const history = state.history(record.id)
      const entry = waitingEntry(record, history)
      const sinceUtc = entry?.ts ?? history?.updated ?? history?.created ?? ""
      const reason = record.run.pending?.reason
      if (reason?.groupKey) waitingSeq.set(record.id, entry?.seq ?? record.seq)
      const last = record.run.last
      items.push({
        id: record.id,
        title: record.title,
        kind: record.kind,
        ...cardFields(record, true),
        ...(record.body ? { body: record.body } : {}),
        sinceUtc,
        ageSeconds: ageSeconds(sinceUtc, now),
        decision: reason?.summary ?? record.run.pending?.summary ?? record.run.reason ?? (record.run.phase === "awaiting_approval" ? "approve or reject" : NOT_SET),
        summary: record.run.pending ? (record.run.pending.summary ?? record.run.last?.summary ?? null) : null,
        ...(reason ? { ...reason, blockers: viewBlockers(reason.blockers, sinceUtc) ?? [] } : {}),
        evidence: last?.evidence ?? null,
        submitter: last ? { role: last.role, family: last.family } : null,
        reply: replyOf(record),
        commands: commandsOf(record),
        seen: record.run.pending && (reason || record.run.phase === "awaiting_approval") ? decisionSeen(record) : null,
        requeueable: record.run.phase === "held" || (record.run.phase === "awaiting_approval" && record.run.pending?.gate !== true),
        gate: parkGate(record),
        domain: domainOf(record, state.config),
        untrusted: true,
      })
    }
    const tripped = state.runner.breaker?.tripped
    if (tripped && tripped.day === now.toISOString().slice(0, 10)) {
      items.push({
        id: `breaker:${tripped.role}`,
        title: breakerLine(tripped.role, tripped.count, tripped.cause),
        kind: "runner",
        sinceUtc: tripped.ts,
        ageSeconds: ageSeconds(tripped.ts, now),
        decision: `openboard runner resume ${tripped.role}`,
        summary: null,
        evidence: null,
        submitter: null,
        reply: "",
        commands: [`openboard runner resume ${tripped.role}`],
        seen: null,
        requeueable: false,
        gate: false,
        domain: null,
        untrusted: true,
      })
    }
    const guidance = providerGuidance(
      Object.entries(opts.models ?? {}).map(([role, model]) => ({ role, model })),
      state.events,
      opts.credentialNames,
      process.env,
    )
    const guidanceFor = (provider: string) => guidance.find((text) => text.toLowerCase().startsWith(`${provider.toLowerCase()}: `))
    const suspensions = Object.entries(state.runner.suspended)
    const login = loginGroups(suspensions.filter(([, held]) => !held.reason?.startsWith("Needs you:")).map(([role, held]) => ({ role, cause: held.cause })))
    const runnerNeeds = [
      ...login.map(({ provider, roles }) => ({
        id: `login:${provider.toLowerCase()}`, title: loginNeededLine(provider, roles),
        sinceUtc: state.runner.suspended[roles[0]!]!.ts, command: `openboard login ${provider}`,
        summary: guidanceFor(provider) ?? null,
      })),
      ...suspensions.flatMap(([role, held]) => held.reason?.startsWith("Needs you:") ? [{
        id: `runner:${role}`, title: sanitizeProviderText(held.reason, 1000), sinceUtc: held.ts,
        command: held.cause?.kind === "auth" && held.cause.provider ? `openboard login ${held.cause.provider}` : `openboard runner resume ${role}`,
        summary: null as string | null,
      }] : []),
    ]
    for (const { id, title, sinceUtc, command, summary } of runnerNeeds) {
      items.push({
        id, title, sinceUtc, kind: "runner", ageSeconds: ageSeconds(sinceUtc, now), decision: command,
        summary, evidence: null, submitter: null, reply: "", commands: [command],
        seen: null, requeueable: false, gate: false, domain: null, untrusted: true,
      })
    }
    for (const [role, held] of Object.entries(state.runner.suspended)) {
      const kind = held.cause?.kind
      if (kind !== "quota" && kind !== "model_unavailable") continue
      const provider = held.cause?.provider || opts.models?.[role]?.split("/")[0]
      if (!provider) continue
      const text = guidanceFor(provider)
      if (!text || items.some((item) => item.id === `provider:${provider.toLowerCase()}` || item.summary === text)) continue
      items.push({
        id: `provider:${provider.toLowerCase()}`,
        title: text,
        kind: "runner",
        sinceUtc: held.ts,
        ageSeconds: ageSeconds(held.ts, now),
        decision: text,
        summary: text,
        evidence: null,
        submitter: null,
        reply: "",
        commands: [],
        seen: null,
        requeueable: false,
        gate: false,
        domain: null,
        untrusted: true,
      })
    }
    for (const record of index.records) {
      const blocks = openWorkBlocks(state.events, record.id)
      if (!blocks.length || record.run.phase === "cancelled" || record.status === "cancelled") continue
      const line = `Blocked: ${blocks[0]!.kind} · ${blocks[0]!.cause}`
      const existing = items.find((item) => item.id === record.id)
      if (existing) {
        existing.blockers = [...(existing.blockers ?? []), ...blocks]
        continue
      }
      const sinceUtc = blocks[0]!.since
      items.push({
        id: record.id, title: record.title, kind: record.kind, ...cardFields(record, true),
        ...(record.body ? { body: record.body } : {}),
        sinceUtc, ageSeconds: ageSeconds(sinceUtc, now), decision: line, summary: line,
        blockers: blocks, evidence: record.run.last?.evidence ?? null,
        submitter: record.run.last ? { role: record.run.last.role, family: record.run.last.family } : null,
        reply: "", commands: [], seen: null, requeueable: false, gate: false,
        domain: domainOf(record, state.config), untrusted: true,
      })
    }
    for (const [id, guard] of guardById) {
      if (items.some((item) => item.id === id)) continue
      const record = byId.get(id)!
      const sinceUtc = state.history(record.id)?.created ?? ""
      items.push({
        id: record.id, title: record.title, kind: record.kind, ...cardFields(record, true),
        sinceUtc, ageSeconds: ageSeconds(sinceUtc, now), decision: guard.text, summary: guard.text,
        evidence: null, submitter: null, reply: "", commands: [], seen: null, requeueable: false, gate: false,
        domain: domainOf(record, state.config), blocked: guard.text,
        waitingReason: { kind: "guard", code: guard.code, text: guard.text }, untrusted: true,
      })
    }
    for (const record of index.records) {
      const described = describeSeries(record)
      if (!described) continue
      const { block, guard } = described
      const paused = block.paused?.auto === true
      const blocked = !!guard && block.reason === guard.sentence
      if (!paused && !blocked) continue
      if (items.some((item) => item.id === record.id)) continue
      const sinceUtc = state.history(record.id)?.created ?? ""
      const text = block.reason ?? ""
      items.push({
        id: record.id, title: record.title, kind: record.kind, ...cardFields(record, true),
        sinceUtc, ageSeconds: ageSeconds(sinceUtc, now), decision: text, summary: text,
        evidence: null, submitter: null, reply: "", commands: paused ? [`openboard repeat resume ${record.id}`] : [guard!.command],
        seen: null, requeueable: false, gate: false, domain: domainOf(record, state.config), blocked: text, untrusted: true,
      })
    }
    items.sort((a, b) => a.sinceUtc < b.sinceUtc ? -1 : a.sinceUtc > b.sinceUtc ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    const groups = new Map<string, NeedsItem[]>()
    for (const item of items) {
      if (!item.groupKey) continue
      const group = groups.get(item.groupKey) ?? []
      group.push(item)
      groups.set(item.groupKey, group)
    }
    const grouped = new Set<NeedsItem>()
    for (const group of groups.values()) {
      if (group.length < 2) continue
      group.sort((a, b) => a.sinceUtc.localeCompare(b.sinceUtc) || (waitingSeq.get(a.id)! - waitingSeq.get(b.id)!))
      const [lead, ...others] = group
      lead!.sameAs = others.map(({ id }) => id)
      lead!.sameAsHash = groupHash(group)
      for (const item of others) grouped.add(item)
    }
    const visible = items.filter((item) => !grouped.has(item))
    const capped = capList(visible, BOUNDS.needs)
    noteCut(capped.truncated)
    const usageStop = usageStopReport(state.events, state.config.usage?.stop, now)
    const { journal: _usageJournal, ...shownStop } = usageStop
    const exposeStop = shownStop.stopped || shownStop.unknown ? shownStop : undefined
    const handoff = latestHandoff(state.events, byId)
    const usageToday = partialUsageText(todayUsage(state.events, now))
    const contextDraft = contextDraftNeed(state.events)
    const ids = opts.needsIds ? [...visible.map(({ id }) => id), ...(contextDraft ? [contextDraft.id] : [])] : undefined
    out.needs = { items: capped.items, contextSuggestions: suggestionRows(state.events, opts.boardDir), ...(contextDraft ? { contextDraft } : {}), ...(ids ? { ids } : {}), ...(capped.truncated ? { truncated: true } : {}), ...(exposeStop ? { usageStop: exposeStop } : {}), ...(handoff ? { latestHandoff: handoff } : {}), ...(usageToday ? { usageToday } : {}) }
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
    const ongoing: Record<string, unknown>[] = []
    for (const record of matched) {
      if (record.repeat) {
        const described = describeSeries(record)
        if (described) {
          const { block } = described
          ongoing.push({
            id: record.id, title: record.title, kind: record.kind, every: block.every, next_due: block.next_due,
            paused: block.paused, reason: block.reason, runs: block.runs, last_run: block.last_run, spend_period: block.spend_period,
          })
        }
        continue
      }
      const lease = leaseActive(record, now)
      const open = openDepends(record, byId)
      const expired = record.run.phase === "leased" && !lease
      const parent = parentId(record, (id) => byId.get(id))
      const kids = childrenOf(record.id, index.records, (id) => byId.get(id))
      const summary = kids.length && usage ? rollup(record.id, index.records, (id) => byId.get(id), usage, (item) => columnOf(item, state.config.roles, now), BOUNDS.roadmap) : undefined
      const card: Card = {
        id: record.id,
        title: record.title,
        workflow: record.workflow,
        ...cardFields(record),
        ageSeconds: ageSeconds(state.history(record.id)?.created ?? "", now),
        step: stepFraction(record),
        role: expectedRole(record),
        tags: [...record.tags],
        openDependsOn: open,
        blocked: open.length ? `waiting on ${open.join(", ")}` : unrecordedLease(record) || (expired ? "lease expired" : (record.run.phase === "held" || record.run.phase === "failed") && record.run.reason ? record.run.reason : null),
        lease,
        work: workOf(record, state.runner),
        ...(parent ? { parent } : {}),
        ...(summary ? { childCount: kids.length, progress: { done: summary.done, total: summary.total } } : {}),
        untrusted: true,
        ...signalsOf(record),
        ...(runNo.get(record.id) ? { series: runNo.get(record.id)!.series, run: runNo.get(record.id)!.run } : {}),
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
    out.board = { kind, columns: rendered, ongoing, ...(boardCut ? { truncated: true } : {}) }
  }

  if (!want || want === "agents") {
    const day = now.toISOString().slice(0, 10)
    const startsToday = state.runner.days[day] ?? 0
    const dailyLimit = state.config.runner.max_sessions_per_day
    const roleSessions = new Map<string, number>()
    for (const event of state.events) {
      if (event.type !== "runner_started" || event.data.retry === true || !event.ts.startsWith(day)) continue
      const role = event.data.role
      if (typeof role === "string" && role) roleSessions.set(role, (roleSessions.get(role) ?? 0) + 1)
    }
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
      if (spec.mode === "interactive") agentState = { kind: "interactive", detail: "Primary · chat", until: null }
      else if (lined) agentState = stateFromStatusLine(lined.line, suspended?.until ?? null)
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
        roleSessions: roleSessions.get(role) ?? 0,
        ...(lined?.claimMs === undefined ? {} : { claimMs: lined.claimMs }),
      }
    })
    const usageToday = partialUsageText(todayUsage(state.events, now))
    out.agents = {
      roles: agents,
      live: liveAgents({ records: state.records, events: state.events, config: state.config, now, models: opts.models, boardDir: opts.boardDir, stopFile: opts.stopFile, activity: opts.activity, roots: opts.roots ?? (opts.project ? [opts.project] : []), guardBlocked: [...guardById].map(([id, guard]) => ({ id, role: guard.role, text: guard.text })) }),
      ...(usageToday ? { usageToday } : {}),
    }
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
    const hasParent = (record: BoardRecord, parentKind: string) => {
      if (byId.get(parentId(record, (id) => byId.get(id)) ?? "")?.kind === parentKind) return true
      return record.links.some((link) => link.type === "targets" && byId.get(link.target)?.kind === parentKind)
    }
    const roadChildren = (id: string) => {
      const seen = new Set<string>()
      const out: BoardRecord[] = []
      const add = (record?: BoardRecord) => {
        if (!record || record.id === id || seen.has(record.id)) return
        seen.add(record.id)
        out.push(record)
      }
      for (const child of childrenOf(id, index.records, (key) => byId.get(key))) add(child)
      for (const record of index.records) {
        if (record.links.some((link) => link.type === "targets" && link.target === id)) add(record)
      }
      return out
    }
    let nodes = 0
    let treeCut = false
    const toNode = (record: BoardRecord, seen: Set<string>): Record<string, unknown> | undefined => {
      if (seen.has(record.id)) return
      if (nodes >= BOUNDS.roadmap) { treeCut = true; return }
      nodes++
      seen.add(record.id)
      const kids = roadChildren(record.id)
      const counts = emptyCounts()
      for (const item of kids) addCount(counts, item.status)
      const total = counts.open + counts.approved + counts.done + counts.held + counts.failed
      const children: Record<string, unknown>[] = []
      for (const child of kids) {
        const node = toNode(child, seen)
        if (node) children.push(node)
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
    const stageNames = ["done", "review", "running", "ready", "needs_you", "draft"] as const
    const cardKinds = new Set(["task", "spec", "spec_row", "epic", "milestone"])
    const roadStage = (record: BoardRecord): (typeof stageNames)[number] | null => {
      if (record.run.phase === "cancelled" || record.status === "cancelled") return null
      if (record.run.phase === "failed" || record.status === "failed") return null
      const lease = record.run.lease
      if (record.run.phase === "leased" && lease && !record.run.leaseExpired && Date.parse(lease.expiresAt) > now.getTime()) return "running"
      if (record.run.phase === "awaiting_approval" || record.run.phase === "held") return "needs_you"
      if (record.run.phase === "done" || record.status === "done") return "done"
      const role = record.run.pos >= record.flow.length ? "" : (stepLabel(record.flow[record.run.pos])?.split(".")[0] ?? "")
      const klass = role ? state.config.roles[role]?.class : undefined
      if (klass === "manager") return "draft"
      if (klass === "validator") return "review"
      return "ready"
    }
    const rows = index.records.filter((record) => record.kind === "release" || record.kind === "milestone")
    const rowIds = new Set(rows.map((record) => record.id))
    const linkedRows = (record: BoardRecord): string[] => {
      const found = new Set<string>()
      const seen = new Set<string>()
      const stack = [record]
      while (stack.length) {
        const current = stack.pop()!
        if (seen.has(current.id)) continue
        seen.add(current.id)
        for (const link of current.links) {
          if (link.type !== "part_of" && link.type !== "targets") continue
          if (rowIds.has(link.target)) found.add(link.target)
          const next = byId.get(link.target)
          if (next && !seen.has(next.id)) stack.push(next)
        }
      }
      return [...found]
    }
    const stageByRow = new Map<string, Record<(typeof stageNames)[number], number>>()
    for (const row of rows) stageByRow.set(row.id, { done: 0, review: 0, running: 0, ready: 0, needs_you: 0, draft: 0 })
    for (const record of index.records) {
      if (!cardKinds.has(record.kind) || rowIds.has(record.id)) continue
      const stage = roadStage(record)
      if (!stage) continue
      for (const id of linkedRows(record)) stageByRow.get(id)![stage]++
    }
    const releaseRows = rows.map((record) => {
      const stages = stageByRow.get(record.id)!
      const total = stageNames.reduce((sum, name) => sum + stages[name], 0)
      return {
        id: record.id,
        title: record.title,
        kind: record.kind,
        date: fieldOrNotSet(record.fields, "date"),
        released: record.run.phase === "done" || record.status === "done",
        stages,
        toGo: total - stages.done,
      }
    }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1))
    const releaseList = capList(releaseRows, BOUNDS.roadmap)
    if (treeCut || risks.truncated || ideas.truncated || releaseList.truncated) cut = true
    out.roadmap = {
      nodes: roots,
      risks: risks.items,
      ideas: ideas.items,
      releases: releaseList.items,
      ...(treeCut || risks.truncated || ideas.truncated || releaseList.truncated ? { truncated: true } : {}),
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
    const leases = new Map<string, HistoryBy & { session?: string }>()
    const loginAt = new Map<number, string[]>()
    const loginSkip = new Set<number>()
    for (let i = 0; i < index.events.length;) {
      const event = index.events[i]!
      const cause = isObject(event.data.cause) ? event.data.cause : undefined
      const provider = event.type === "runner_suspended" && !String(event.data.reason ?? "").startsWith("Needs you:") && cause?.kind === "auth" && typeof cause.provider === "string" ? cause.provider : ""
      if (!provider) { i++; continue }
      const roles: string[] = []
      let j = i
      while (j < index.events.length) {
        const next = index.events[j]!
        const nextCause = isObject(next.data.cause) ? next.data.cause : undefined
        const nextProvider = next.type === "runner_suspended" && !String(next.data.reason ?? "").startsWith("Needs you:") && nextCause?.kind === "auth" && typeof nextCause.provider === "string" ? nextCause.provider : ""
        if (nextProvider.toLowerCase() !== provider.toLowerCase()) break
        if (typeof next.data.role === "string") roles.push(next.data.role)
        j++
      }
      loginAt.set(i, roles)
      for (let k = i + 1; k < j; k++) loginSkip.add(k)
      i = j
    }
    for (let indexOf = 0; indexOf < index.events.length; indexOf++) {
      const event = index.events[indexOf]!
      const data = event.data
      const record = recordOf(data)
      const resultId = isObject(data.result) && typeof data.result.id === "string" ? data.result.id : null
      const recordId = record ?? resultId
      const id = typeof data.id === "string" ? data.id : undefined
      const lease = id ? leases.get(id) : undefined
      const hist = historyActorOf(event.type, data, lease)
      const actor = actorOf(event.type, data, hist)
      const session = typeof data.session === "string" ? data.session
        : event.type === "claimed" && isObject(data.lease) && typeof data.lease.session === "string" ? data.lease.session
        : event.type === "advanced" && isObject(data.last) && typeof data.last.session === "string" ? data.last.session
        : hist?.role === lease?.role ? lease?.session : undefined
      if (id && event.type === "claimed") {
        const next = historyActorOf("claimed", data, undefined)
        if (next) leases.set(id, { ...next, session })
      } else if (id && (event.type === "released" || event.type === "lease_expired" || event.type === "lease_released"
        || event.type === "advanced" || event.type === "held")) {
        leases.delete(id)
      }
      if (opts.id && recordId !== opts.id) continue
      const loginRoles = loginAt.get(indexOf)
      if (loginSkip.has(indexOf)) continue
      if (opts.role) {
        const filterRole = hist?.role
          ?? roleFrom(data.by) ?? roleFrom(data.lease) ?? roleFrom(data.last)
          ?? (typeof data.role === "string" && data.role ? data.role : undefined)
        if (actor !== opts.role && filterRole !== opts.role && !loginRoles?.includes(opts.role)) continue
      }
      if (opts.type && event.type !== opts.type) continue
      if (event.type === "runner_provider_paused" || event.type === "runner_provider_resumed") continue
      const reload = event.type === "config_reloaded" ? configReloadDetail(data)
        : event.type === "runner_fallback" && typeof data.message === "string" ? sanitizeProviderText(data.message)
        : event.type === "runner_suspended" && typeof data.reason === "string" && data.reason.startsWith("Needs you:") ? sanitizeProviderText(data.reason, 1000) : undefined
      const loginDetail = loginRoles && isObject(data.cause) && typeof data.cause.provider === "string"
        ? loginNeededLine(data.cause.provider, loginRoles) : undefined
      const handoffText = event.type === "handoff" && typeof data.text === "string" ? data.text : undefined
      const found = reload === undefined && loginDetail === undefined && handoffText === undefined ? providerText(data) : undefined
      const cutText = cutDetail(reload ?? loginDetail ?? (handoffText !== undefined ? "left a handoff" : found?.text ?? ""))
      if (cutText.cut) detailCut = true
      const live = recordId ? byId.get(recordId) : undefined
      const title = typeof data.title === "string" && data.title ? data.title : live?.title
      const item = typeof data.item === "string" ? data.item : undefined
      const rejected = typeof data.reason === "string" && (event.type === "advanced"
        ? Boolean(data.reason) : event.type === "held" && /^(rejected|loop_exhausted):/.test(data.reason))
      const submitted = !rejected && event.type === "advanced" && isObject(data.last) && typeof data.last.summary === "string" && data.last.summary
      rows.push({
        ts: event.ts,
        actor,
        verb: event.type,
        ...(session ? { session } : {}),
        ...(hist?.model ? { model: hist.model } : {}),
        ...(event.type === "runner_fallback" ? { eventIndex: indexOf } : {}),
        ...(rejected ? { action: "rejected" } : submitted ? { action: "submitted" } : {}),
        ...(event.type === "claimed" && typeof data.step === "string" ? { step: data.step } : {}),
        record: recordId,
        domain: live ? domainOf(live, state.config) : null,
        ...(title ? { title } : {}),
        detail: cutText.detail,
        ...(handoffText !== undefined ? { text: handoffText } : {}),
        ...(item ? { item } : {}),
        ...(found?.untrusted ? { untrusted: true as const } : {}),
      })
    }
    const window = rows.slice(-requested)
    const windowCut = rows.length > requested
    if (windowCut) cut = true
    const page = activityPage({
      events: index.events,
      lines: opts.activity,
      titles: new Map(index.records.map((record) => [record.id, record.title])),
      now,
      range: opts.range,
      filter: opts.filter,
      q: opts.q,
      cursor: opts.cursor,
      models: opts.models,
    })
    out.activity = {
      events: window,
      ...(windowCut ? { truncated: true } : {}),
      ...(detailCut ? { detailTruncated: true } : {}),
      range: page.range,
      filter: page.filter,
      summary: page.summary,
      problems: page.problems,
      days: page.days,
      rows: page.rows,
      ...(page.cursor ? { cursor: page.cursor } : {}),
    }
  }

  if (want === "domains") {
    const items = Object.values(state.config.domains).sort((a, b) => a.name < b.name ? -1 : 1).map((domain) => {
      const owns = domain.owns ?? []
      const owned = owns.length
        ? index.records.filter((record) => owns.includes(record.kind) || record.domain === domain.name)
        : index.records.filter((record) => record.domain === domain.name)
      let badge = 0
      for (const record of owned) {
        const col = columnOf(record, state.config.roles, now)
        if (col === "needs_you" || col === "held" || col === "in_progress" || col === "in_review" || col === "queued") badge++
      }
      return {
        name: domain.name,
        scope: domain.scope,
        title: domain.title,
        icon: domain.icon,
        owns: [...owns],
        screens: structuredClone(domain.screens ?? []),
        ...(domain.default_new ? { default_new: domain.default_new } : {}),
        workflows: domain.workflows.flatMap((name) => {
          const workflow = state.config.workflows[name]
          if (!workflow) return []
          return [{
            name: workflow.name,
            applies_to: workflow.applies_to,
            ...(workflow.label ? { label: workflow.label } : {}),
            ...(workflow.summary ? { summary: workflow.summary } : {}),
          }]
        }),
        badge,
      }
    })
    out.domains = { items }
  }

  const epicRef = (record: BoardRecord) => {
    for (const link of record.links) {
      if ((link.type === "part_of" || link.type === "targets") && byId.get(link.target)?.kind === "epic") return { epic: link.target }
    }
    for (const hit of index.inbound.get(record.id) ?? []) {
      if ((hit.type === "part_of" || hit.type === "targets") && hit.record.kind === "epic") return { epic: hit.record.id }
    }
    return {}
  }

  if (want === "records") {
    const kinds = (opts.kind ?? "").split(",").map((k) => k.trim()).filter(Boolean)
    const statuses = (opts.status ?? "").split(",").map((k) => k.trim()).filter(Boolean)
    const rows = []
    for (const record of index.records) {
      if (kinds.length && !kinds.includes(record.kind)) continue
      if (statuses.length && !statuses.includes(record.status)) continue
      const fields: Record<string, unknown> = {}
      if (record.fields.date !== undefined) fields.date = record.fields.date
      if (record.fields.order !== undefined) fields.order = record.fields.order
      const { goal, acceptance, risks } = record.fields
      if (typeof goal === "string") fields.goal = goal
      if (typeof acceptance === "string" || Array.isArray(acceptance))
        fields.acceptance = typeof acceptance === "string" ? acceptanceText(acceptance).length : acceptance.length
      if (Array.isArray(risks)) fields.risks = risks.length
      rows.push({
        id: record.id,
        title: record.title,
        kind: record.kind,
        status: record.status,
        workflow: record.workflow,
        column: columnOf(record, state.config.roles, now),
        ...cardFields(record),
        ageSeconds: ageSeconds(state.history(record.id)?.created ?? "", now),
        step: stepFraction(record),
        role: expectedRole(record),
        refs: [...(record.refs ?? [])],
        domain: domainOf(record, state.config),
        ...(record.kind === "decision" ? { tags: [...record.tags], domainTag: domainTagOf(record, state.config) } : {}),
        untrusted: true as const,
        seen: record.run.pending && (record.run.pending.reason || record.run.phase === "awaiting_approval") ? decisionSeen(record) : null,
        requeueable: record.run.phase === "held" || (record.run.phase === "awaiting_approval" && record.run.pending?.gate !== true),
        gate: parkGate(record),
        ...signalsOf(record),
        ...epicRef(record),
        ...(Object.keys(fields).length ? { fields } : {}),
      })
    }
    rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    const capped = capList(rows, BOUNDS.records)
    noteCut(capped.truncated)
    out.records = { items: capped.items, ...(capped.truncated ? { truncated: true } : {}) }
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
    let branch: { name: string; head: string; ahead: number; merged: boolean; base?: string } | null = null
    if (tree && opts.project) {
      try {
        const seen = branchView(opts.project, tree)
        branch = { name: seen.name, head: seen.head.slice(0, 64), ahead: seen.ahead, merged: seen.merged, ...(tree.base ? { base: tree.base } : {}) }
      } catch { branch = { name: tree.branch, head: tree.head.slice(0, 64), ahead: 0, merged: false, ...(tree.base ? { base: tree.base } : {}) } }
    }
    const pending = record.run.pending
    const waiting = record.run.phase === "held" || record.run.phase === "awaiting_approval"
    const workBlocks = openWorkBlocks(state.events, record.id)
    const handoffs = handoffRows(state.events, record.id)
    const sinceUtc = waitingEntry(record, history)?.ts ?? history?.updated ?? history?.created ?? ""
    const evidence = record.run.last?.evidence
    const structuredEvidence = { ...(isObject(evidence) ? evidence : {}), ...(isObject(record.fields.evidence) ? record.fields.evidence : {}) }
    if (verdict && !structuredEvidence.verdict) structuredEvidence.verdict = {
      by: verdict.by?.role, result: verdict.event === "accepted" ? "approved" : "rejected",
    }
    const getRec = (id: string) => byId.get(id)
    const column = (item: BoardRecord) => columnOf(item, state.config.roles, now)
    const brief = (item: BoardRecord) => ({ id: item.id, title: item.title, kind: item.kind, status: item.status, column: column(item) })
    let relationCut = false
    const group = (rows: BoardRecord[]) => {
      const seen = new Set<string>()
      const unique = rows.filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)))
      const capped = capList(unique, BOUNDS.records)
      if (capped.truncated) relationCut = true
      return capped.items.map(brief)
    }
    const outgoing = (type: string) => record.links.flatMap((link) => {
      if (link.type !== type) return []
      const item = byId.get(link.target)
      return item ? [item] : []
    })
    const pointed = (type: string) => index.records.filter((item) => item.links.some((link) => link.type === type && link.target === record.id))
    const parentRec = (() => { const id = parentId(record, getRec); return id ? byId.get(id) : undefined })()
    const kidRecords = childrenOf(record.id, index.records, getRec)
    const kidCap = capList(kidRecords, BOUNDS.records)
    if (kidCap.truncated) relationCut = true
    const relations = {
      parent: parentRec ? [brief(parentRec)] : [],
      children: kidCap.items.map(brief),
      blocked_by: group(outgoing("depends_on")),
      blocks: group(pointed("depends_on")),
      related: group([...outgoing("related_to"), ...pointed("related_to")]),
      duplicates: group(outgoing("duplicates")),
      duplicated_by: group(pointed("duplicates")),
      spec: group(record.cites.flatMap((id) => { const item = byId.get(id); return item ? [item] : [] })),
      derived_from: group((record.refs ?? []).flatMap((id) => { const item = byId.get(id); return item ? [item] : [] })),
      ships_in: group(outgoing("ships_in")),
      supersedes: group(outgoing("supersedes")),
      superseded_by: group(pointed("supersedes")),
    }
    const roll = kidRecords.length && usage ? rollup(record.id, index.records, getRec, usage, column, BOUNDS.roadmap) : undefined
    const children = record.kind === "epic"
      ? [...new Set([...inboundOf(index, record.id, "part_of"), ...inboundOf(index, record.id, "targets")])].filter((child) => ["spec", "spec_row"].includes(child.kind)) : []
    const included = record.kind === "release" ? inboundOf(index, record.id, "ships_in").slice(0, BOUNDS.records)
      .map(({ id, title, status }) => ({ id, title, status })) : []
    out.record = {
      schema: 1,
      id: record.id,
      title: record.title,
      ...cardFields(record, true),
      column: columnOf(record, state.config.roles, now),
      ageSeconds: ageSeconds(sinceUtc, now),
      parent: parentRec ? brief(parentRec) : null,
      ancestors: ancestorsOf(record.id, getRec).map((item) => ({ id: item.id, title: item.title ?? "", kind: item.kind })),
      children: relations.children,
      ...(roll ? { rollup: roll } : {}),
      relations,
      ...(children.length ? { progress: { done: children.filter((item) => published(item)).length, total: children.length } } : {}),
      ...(included.length ? { included } : {}),
      ...(Object.keys(structuredEvidence).length ? { evidence: structuredEvidence } : {}),
      ...(waiting ? {
        gate: parkGate(record),
        requeueable: record.run.phase === "held" || pending?.gate === false,
        seen: pending ? decisionSeen(record) : null,
        commands: commandsOf(record),
        ...(pending?.reason ? {
          ...pending.reason,
          blockers: [...(viewBlockers(pending.reason.blockers, sinceUtc) ?? []), ...workBlocks],
        } : {}),
      } : {}),
      ...(!pending?.reason && (workBlocks.length || waiting) && workBlocks.length ? { blockers: workBlocks } : {}),
      ...(handoffs.length ? { handoffs } : {}),
      body: record.body,
      kind: record.kind,
      status: record.status,
      phase: record.run.leaseExpired ? `${record.run.phase} lease expired (not yet recorded)` : record.run.phase,
      workflow: record.workflow,
      step: record.run.phase === "done" || record.run.pos >= record.flow.length ? "done" : `${record.run.pos + 1}/${record.flow.length}`,
      tags: [...record.tags],
      ...(record.kind === "decision" ? { domainTag: domainTagOf(record, state.config) } : {}),
      cites: [...record.cites],
      refs: [...(record.refs ?? [])],
      links: record.links.map((link) => ({ type: link.type, target: link.target })),
      neighbors: [...new Set([...record.cites, ...record.links.map((link) => link.target)])].map((id) => {
        const other = byId.get(id)
        if (!other) return { id }
        return { id, title: other.title, status: other.status, phase: other.run.phase, column: columnOf(other, state.config.roles, now) }
      }),
      domain: domainOf(record, state.config),
      lease: (() => {
        const active = leaseActive(record, now)
        const lease = record.run.lease
        return active && lease ? { ...active, model: lease.model } : null
      })(),
      reason: record.run.reason ?? null,
      pending: record.run.pending?.summary ?? null,
      last: record.run.last ? { role: record.run.last.role, family: record.run.last.family, model: record.run.last.model, summary: record.run.last.summary ?? null, commit: record.run.last.commit ?? null, evidence: record.run.last.evidence ?? null } : null,
      lastVerdict: verdict ? { verdict: verdict.event === "accepted" ? "accept" : "reject", role: verdict.by?.role ?? null, reason: verdict.reason ?? null, ts: verdict.ts, ...(verdict.rule ? { rule: verdict.rule } : {}) } : null,
      ...(() => {
        const clock = walkStages(state.events, record.id, record.flow, state.config.roles, now.getTime())
        const sent = sentBackOf(state.events, record.id)
        const threads = questionThreads(state.events, record.id)
        const frozen = record.kind === "task" && state.events.some((event) => event.type === "claimed" && event.data.id === record.id)
        const stageWord: Record<string, string> = { draft: "Draft", ready: "Ready", running: "Running", review: "Review", needs_you: "Needs you" }
        const journey = clock.times.flatMap((item) => item.ms > 0 ? [`${stageWord[item.stage]} ${duration(item.ms)}${item.stage === clock.now ? " now" : ""}`] : []).join(" · ")
        return {
          stageTimes: clock.times,
          ...(clock.now ? { stageNow: clock.now } : {}),
          ...(journey ? { journey } : {}),
          ...(sent ? { sentBack: sent } : {}),
          ...(threads.length ? { questions: threads } : {}),
          ...(frozen ? { acceptanceFrozen: true } : {}),
        }
      })(),
      history: entries.slice(-BOUNDS.history),
      events: cardEvents(state.events, opts.activity ?? [], record.id, { limit: 100, roots: opts.roots ?? (opts.project ? [opts.project] : []), roles: state.config.roles }).events,
      ...signalsOf(record),
      branch,
      ...(() => {
        const decisionFile = decisionFileOf(state.events, record.id)
        return decisionFile ? { decisionFile } : {}
      })(),
      ...(historyCut || relationCut ? { truncated: true } : {}),
      ...(() => {
        const described = describeSeries(record)
        const meta = runNo.get(record.id)
        if (described) return { series: described.block }
        if (meta) return { series: meta.series, run: meta.run }
        return {}
      })(),
    }
  }

  if (cut) out.truncated = true
  return fitJson(out)
}

function decisionFileOf(events: readonly { type: string; data: Record<string, unknown> }[], id: string): { state: "committed" | "failed"; path?: string; commit?: string; reason?: string } | undefined {
  let found: { state: "committed" | "failed"; path?: string; commit?: string; reason?: string } | undefined
  for (const event of events) {
    if (event.data.id !== id) continue
    if (event.type === "decision_recorded") {
      found = {
        state: "committed",
        ...(typeof event.data.path === "string" ? { path: event.data.path } : {}),
        ...(typeof event.data.commit === "string" ? { commit: event.data.commit } : {}),
      }
    } else if (event.type === "decision_file_failed") {
      found = {
        state: "failed",
        ...(typeof event.data.path === "string" ? { path: event.data.path } : {}),
        ...(typeof event.data.reason === "string" ? { reason: event.data.reason } : {}),
      }
    }
  }
  return found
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
    if (spec.mode === "interactive" || !spec.independent_of) continue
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

function projectOf(board: Board): string {
  const boardDir = dirname(dirname(board.logPath))
  return boardRoot(basename(boardDir) === ".board" ? dirname(boardDir) : boardDir)
}

/** Read-only projection of a board. Does not call list(), sweep() or touch(). */
export function viewsFromBoard(board: Board, opts: ViewsOpts): Record<string, unknown> {
  const roleLines = statusData(board, viewsStatusFacts(board, opts)).roles.map((role) => ({ role: role.role, line: role.line, ...(role.claimMs === undefined ? {} : { claimMs: role.claimMs }) }))
  const boardDir = dirname(dirname(board.logPath))
  const project = opts.project ?? projectOf(board)
  const out = views({
    records: board.records(),
    history: (id) => {
      try { return board.history(id) } catch { return undefined }
    },
    events: board.events,
    runner: board.runner,
    config: board.config,
  }, {
    ...opts,
    roleLines,
    project,
    boardDir,
    ...((opts.activity !== undefined || opts.view === undefined || opts.view === "record" || opts.view === "activity" || opts.view === "agents")
      ? { activity: opts.activity ?? readActivity(boardDir), roots: opts.roots ?? [project] }
      : opts.roots ? { roots: opts.roots } : {}),
  })
  if (!opts.view) {
    out.health = boardHealth(board, opts.now)
    out.nextUp = { items: boardNext(board, opts.now) }
    out.setup = setupView(board)
  }
  return out
}

export { renderViews } from "../clients/shared/render.ts"
