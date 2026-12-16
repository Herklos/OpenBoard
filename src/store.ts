// The board: validated operations on top of the event log. Single writer by construction:
// every public method is synchronous, so in one process operations cannot interleave.
// Events carry the resulting transition, so replaying the log never depends on today's config files.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createHash } from "node:crypto"
import { canonical, EventLog, type BoardEvent } from "./events.ts"
import { holderAdvice, lockedMessage, LockHeld, processAlive, processCommand, processStart, sameProcessStart } from "./lock.ts"
import { sanitizeProviderText, type Cause } from "./cause.ts"
import { familyOf, KINDS, triggerMatches, type Config, type FlowEntry, type Role, type Trigger, type Workflow } from "./config.ts"
export { KINDS }

function filingDomain(config: Config, domainName: string | undefined) {
  const name = domainName === undefined ? undefined : canonicalDomain(domainName)
  const domain = name !== undefined && Object.hasOwn(config.domains, name) ? config.domains[name] : undefined
  if (domainName !== undefined && (!domain || domain.scope === "global"))
    throw new BoardError("unknown_domain", `Domain ${domainName} is not installed.`, "Install it with openboard domain install.")
  return domain
}

export function selectWorkflow(config: Config, input: { kind: string; workflow?: string; domain?: string }): Workflow {
  const applies = (w: Workflow) => w.applies_to.split(",").some((kind) => kind.trim() === input.kind)
  const domain = filingDomain(config, input.domain)
  const inDomain = (w: Workflow) => !domain || domain.workflows.includes(w.name)
  const auto = (w: Workflow) => applies(w) && inDomain(w) && !w.trigger && !w.flow.some((entry) => "file" in entry)
  const candidates = Object.values(config.workflows).filter(auto)
  const ownerName = domain?.name ?? (() => {
    for (const row of Object.values(config.domains)) {
      if ((row.owns ?? []).includes(input.kind)) return canonicalDomain(row.name)
    }
  })()
  const preferred = () => {
    if (candidates.length <= 1) return candidates[0]
    const order = ownerName ? config.domains[canonicalDomain(ownerName)]?.workflows : undefined
    if (!order) return undefined
    for (const listed of order) {
      const hit = candidates.find((w) => w.name === listed)
      if (hit) return hit
    }
    return undefined
  }
  if (input.workflow === undefined && candidates.length > 1 && !preferred())
    throw new BoardError("workflow_required", `Several workflows apply to ${input.kind}.`, `Choose a workflow: ${candidates.map((w) => w.name).join(", ")}.`)
  const wf = input.workflow === undefined ? preferred() : Object.hasOwn(config.workflows, input.workflow) && inDomain(config.workflows[input.workflow]!) ? config.workflows[input.workflow] : undefined
  if (!wf) throw new BoardError("no_workflow", `No workflow ${input.workflow ?? `for kind ${input.kind}`}.`, input.workflow ? WORKFLOW_HINT : workflowInstallHint(input.kind))
  if (!applies(wf)) throw new BoardError("workflow_kind_mismatch", `Workflow ${wf.name} applies to ${wf.applies_to}, not ${input.kind}.`, "Choose a workflow for this kind.")
  if (wf.flow.some((entry) => "file" in entry))
    throw new BoardError("workflow_unsupported", `Workflow ${wf.name} contains a file entry.`, "File workflow entries are not supported yet; use another workflow.")
  return wf
}
import { canonicalDomain } from "./domain-alias.ts"
import { domainTag, publishDecision } from "./decisions.ts"

import { acceptanceCheckRefusal, acceptanceText, checkFieldTypes, dependencies, guardAt, guardBlockedSentence, published, reaches, type Refusal } from "./guards.ts"
import { failureStreak, isSchedule, parseRepeat, RepeatError, runsBySeries, seriesBlock, type Repeat, type RepeatRun } from "./repeat.ts"
import { recordUsage } from "./stats.ts"
import { sharesHierarchy } from "./relations.ts"
import { clip } from "./text.ts"

/** Eligible records for a role, in filing order. Empty triggers match every eligible record. */
export function claimOrder(board: Board, roleName: string, triggers: Trigger[], opts?: { readonly?: boolean; skip?: ReadonlySet<string> }): BoardRecord[] {
  const spec = board.config.roles[roleName]
  if (!spec || roleName === "owner" || spec.mode === "interactive") return []
  let waiting = board.eligible(roleName, { readonly: opts?.readonly ?? true })
  if (triggers.length) waiting = waiting.filter((record) => triggerMatches(record, triggers))
  if (opts?.skip?.size) waiting = waiting.filter((record) => !opts.skip!.has(record.id))
  return waiting
}

const WORKFLOW_HINT = "Choose an existing workflow or add one under .board/workflows/."

function workflowInstallHint(kind: string): string {
  let root: string
  try { root = fileURLToPath(new URL("../templates/domains", import.meta.url)) } catch { return WORKFLOW_HINT }
  if (!existsSync(root)) return WORKFLOW_HINT
  const names: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const workflows = join(root, entry.name, "workflows")
    if (!existsSync(workflows)) continue
    const provides = readdirSync(workflows).some((file) => {
      if (!file.endsWith(".yaml")) return false
      const text = readFileSync(join(workflows, file), "utf8")
      if (/^trigger:/m.test(text)) return false
      const applies = /^applies_to:\s*(.+)$/m.exec(text)?.[1]
      if (!applies) return false
      return applies.split(",").some((part) => part.trim().replace(/^["']|["']$/g, "") === kind)
    })
    if (provides) names.push(entry.name)
  }
  if (!names.length) return WORKFLOW_HINT
  return `Install it with: ${names.sort().map((name) => `openboard domain install ${name}`).join(", ")}`
}

/** Journal shape this binary can write. A higher `board_format` event is read-only. */
export const BOARD_FORMAT = 1

export function formatNewerHint(product?: string): string {
  const who = product?.trim() ? product.trim() : "a newer version"
  return `This board was migrated by OpenBoard ${who}; update OpenBoard (install.sh) to write to it.`
}

export class BoardError extends Error {
  readonly code: string
  readonly next?: string
  constructor(code: string, message: string, next?: string) {
    super(message)
    this.name = "BoardError"
    this.code = code
    this.next = next
  }
}

export type Phase = "queued" | "leased" | "awaiting_approval" | "done" | "held" | "failed" | "cancelled"
export type Actor = { session: string; model: string; agent?: string; card?: string }
export type Lease = { session: string; role: string; agent?: string; model: string; family: string; expiresAt: string }
export type Submission = { commit?: string; evidence?: unknown; summary?: string; files_changed?: string[]; session: string; role: string; model: string; family: string }
export type Run = {
  pos: number
  phase: Phase
  loops: number
  lease?: Lease
  last?: Submission // the latest submission: who produced it and with which model family
  pending?: { gate: boolean; summary?: string; reason?: NeedsReason }
  reason?: string
  leaseExpired?: boolean // only set on a read-only board, which cannot record the expiry
}
export const LINK_TYPES = ["depends_on", "related_to", "part_of", "ships_in", "targets", "supersedes", "duplicates"] as const
export type Link = { type: typeof LINK_TYPES[number]; target: string }
export type LinkInput = { type: string; target: string } | { type: string; new: { title: string; kind?: string; criterion?: string } }
type Fields = Record<string, unknown>
type FileInput = { kind: string; title: string; body?: string; cites?: string[]; refs?: string[]; dependsOn?: string[]; links?: LinkInput[]; fields?: Fields; workflow?: string; domain?: string; repeat?: unknown }
export type BoardRecord = {
  id: string
  kind: string
  title: string
  body: string
  status: string // open | approved | done | held | failed
  workflow: string
  domain?: string
  flow: FlowEntry[] // snapshot pinned at filing (HBoard C4)
  cites: string[]
  refs?: string[]
  links: Link[]
  tags: string[]
  fields: Fields
  run: Run
  seq: number
  repeat?: Repeat
}

export type Blocker = { kind: string; cause: string; since?: string; ref?: string; unblock?: { action: string; hint?: string } }

export type NeedsReason = {
  summary: string
  blockers?: (string | Blocker)[]
  options?: { id: string; label: string; recommended?: boolean; needs_note?: boolean }[]
  groupKey?: string
}

function checkedNeedsReason(value: unknown, exists: FieldExists): NeedsReason | undefined {
  if (value === undefined) return
  const invalid = (field: string): never => { throw new BoardError("invalid_reason", `Invalid structured reason ${field}.`) }
  if (!isObject(value)) return invalid("object")
  const { summary, blockers, options, groupKey } = value
  const line = (text: unknown): text is string =>
    typeof text === "string" && !!text.trim() && !/[\p{Cc}\u2028\u2029]/u.test(text)
  if (!line(summary) || summary.length > 200) return invalid("summary")
  if (groupKey !== undefined && (typeof groupKey !== "string" || !/^[A-Za-z0-9:_-]{1,64}$/.test(groupKey))) return invalid("groupKey")
  const checked: NonNullable<NeedsReason["options"]> = []
  if (options !== undefined) {
    if (!Array.isArray(options) || options.length > 3) return invalid("options")
    for (const option of options) {
      if (!isObject(option)) return invalid("option")
      const { id, label, recommended, needs_note } = option
      if (typeof id !== "string" || !/^[a-z0-9_-]{1,32}$/.test(id) || !line(label) ||
        (recommended !== undefined && typeof recommended !== "boolean") ||
        (needs_note !== undefined && typeof needs_note !== "boolean") ||
        checked.some((other) => other.id === id || (other.recommended && recommended))) return invalid("option")
      checked.push({ id, label, ...(recommended === undefined ? {} : { recommended }), ...(needs_note === undefined ? {} : { needs_note }) })
    }
  }
  const structured = (item: unknown) => {
    if (isObject(item) && Object.hasOwn(item, "since"))
      throw new BoardError("invalid_reason", "since is computed by OpenBoard; do not write it.")
    if (!isObject(item) || !["dependency", "conflict", "limit", "failure", "decision", "merge", "other"].includes(item.kind as string)
      || !line(item.cause) || item.cause.length > 120 || Object.keys(item).some((key) => !["kind", "cause", "ref", "unblock"].includes(key))) return false
    if (item.ref !== undefined && (!line(item.ref) || item.ref.length > 64 || !exists(item.ref))) return invalid("blockers.ref (use an existing record id)")
    const hint = item.unblock
    if (hint === undefined) return true
    if (!isObject(hint)) return invalid("blockers.unblock")
    if (hint.action !== "external" && !checked.some(({ id }) => id === hint.action))
      return invalid("blockers.unblock.action (use an option id or external)")
    return (hint.hint === undefined || (line(hint.hint) && hint.hint.length <= 100))
      && Object.keys(hint).every((key) => key === "action" || key === "hint")
  }
  if (blockers !== undefined) {
    if (!Array.isArray(blockers) || blockers.length > 10) return invalid("blockers (use at most 10 entries)")
    if (blockers.filter((item) => typeof item !== "string").length > 5) return invalid("blockers (use at most 5 objects)")
    if (![...blockers].every((item) => typeof item === "string" ? item.length <= 200 : structured(item))) return invalid("blockers")
  }
  return {
    summary, ...(blockers === undefined ? {} : { blockers: structuredClone(blockers) }),
    ...(options === undefined ? {} : { options: checked }), ...(groupKey === undefined ? {} : { groupKey }),
  }
}

export type HistoryEntry = {
  seq: number; ts: string; event: string; step?: string
  by?: { role: string; model?: string; family?: string }
  reason?: string; summary?: string; commit?: string; evidence?: unknown
  milestone?: string
  files_changed?: string[]
  rule?: string
}
export type HistoryBy = NonNullable<HistoryEntry["by"]>

export function historyByOf(actor: unknown): HistoryBy | undefined {
  if (!actor || typeof actor !== "object") return
  const role = (actor as { role?: unknown }).role
  if (typeof role !== "string" || !role) return
  const by: HistoryBy = { role }
  const model = (actor as { model?: unknown }).model
  const family = (actor as { family?: unknown }).family
  if (typeof model === "string") by.model = model
  if (typeof family === "string") by.family = family
  return by
}

export function historyActorOf(
  type: string,
  data: Record<string, unknown>,
  lease: HistoryBy | undefined,
): HistoryBy | undefined {
  let actor: unknown = lease
  switch (type) {
    case "filed":
      actor = data.by
      break
    case "claimed":
      actor = data.lease
      break
    case "released":
    case "lease_expired":
    case "lease_released":
      break
    case "advanced":
      if (data.by === "policy") actor = { role: "policy" }
      else if (data.last) actor = data.last
      break
    case "held":
      break
    case "requeued":
    case "cancelled":
      actor = { role: "owner" }
      break
    case "decision_logged":
    case "block":
    case "unblock":
    case "handoff":
      actor = typeof data.role === "string" ? { role: data.role } : undefined
      break
    default:
      return undefined
  }
  return historyByOf(actor)
}
export type OwnerNote = {
  at: string
  /** Absent unless the event's via is owner_agent, form, cli, or web. */
  via?: "owner_agent" | "form" | "cli" | "web"
  decision: "requeue" | "approve" | "reject"
  note: string
}
type ReviewNote = { at: string; loop: number; role?: string; reason: string }
type History = { created: string; updated: string; entries: HistoryEntry[] }
export type SuspendedRole = {
  ts: string
  failures: number
  until: string
  level: number
  reason?: string
  cause?: Cause
  fingerprint?: { config: string; model: string; credentials?: string }
}
export type RunnerState = {
  suspended: Record<string, SuspendedRole>
  failures: Record<string, number>
  days: Record<string, number>
  level: Record<string, number>
  retryUntil: Record<string, string>
  probe: Record<string, string>
  /** Consecutive idle or limit stops with no progress. Not the failure count. */
  quiet: Record<string, number>
  /** Handed to the next claim after an idle or step_limit stop. */
  resume: Record<string, { session: string; steps: number; summary?: string }>
  /** Card id to the worktree the runner created. Format 4. Older snapshots replay the events. */
  worktrees: Record<string, { path: string; branch: string; base: string; head: string }>
  breaker: {
    day: string
    starts: number
    exhausted: number
    last?: { role: string; cause?: Cause }
    tripped?: { day: string; role: string; count: number; ts: string; cause?: Cause }
  }
}
export type SnapshotState = { records: BoardRecord[]; history: Record<string, History>; logged: Record<string, Lease>; runner: RunnerState }
type State = {
  records: Map<string, BoardRecord>
  sessions: Map<string, string>
  history: Map<string, History>
  logged: Map<string, Lease>
  runner: RunnerState
  format: number
  formatBy?: string
}
const emptyBreaker = (): RunnerState["breaker"] => ({ day: "", starts: 0, exhausted: 0 })
const emptyRunner = (): RunnerState => ({ suspended: {}, failures: {}, days: {}, level: {}, retryUntil: {}, probe: {}, quiet: {}, resume: {}, worktrees: {}, breaker: emptyBreaker() })
const emptyState = (): State => ({ records: new Map(), sessions: new Map(), history: new Map(), logged: new Map(), runner: emptyRunner(), format: BOARD_FORMAT })
export const snapshotSum = (state: SnapshotState) => createHash("sha256").update(canonical(state)).digest("hex")
export const stepLabel = (entry?: FlowEntry) => entry && ("step" in entry ? entry.step : "gate" in entry ? entry.gate : undefined)

const PREFIX: Record<typeof KINDS[number], string> = {
  task: "T", spec_row: "S", decision: "D", roadmap_phase: "P", epic: "E", release: "R", milestone: "M", risk: "K", idea: "I",
  feedback: "F", persona: "N", vision: "V", experience: "X", goal: "G", brief: "B",
  deployment: "Y", incident: "H", audit: "A", report: "Q",
}
const sameLink = (a: Link, b: Link) => a.type === b.type && a.target === b.target
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const hasNew = (item: object): item is { new: unknown } => Object.hasOwn(item, "new")

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
const boundText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return
  const text = clip(value.replace(/[\u0000-\u001F\u007F]/g, ""), max)
  return text || undefined
}
function validRunnerV2(value: unknown): boolean {
  return isObject(value) && isObject(value.suspended) && isObject(value.failures) && isObject(value.days)
    && Object.values(value.failures).every(isCount) && Object.values(value.days).every(isCount)
    && Object.values(value.suspended).every((entry) => isObject(entry) && typeof entry.ts === "string"
      && isCount(entry.failures) && (entry.reason === undefined || typeof entry.reason === "string"))
}
function validCause(value: unknown): boolean {
  return value === undefined || (isObject(value) && typeof value.kind === "string" && typeof value.message === "string"
    && (value.status === undefined || typeof value.status === "number") && (value.code === undefined || typeof value.code === "string")
    && (value.configured === undefined || typeof value.configured === "string") && (value.actual === undefined || typeof value.actual === "string")
    && (value.tool === undefined || typeof value.tool === "string") && (value.action === undefined || typeof value.action === "string")
    && (value.resource === undefined || typeof value.resource === "string"))
}
function validRunnerV3(value: unknown): value is RunnerState {
  return isObject(value) && validRunnerV2(value) && isObject(value.level) && isObject(value.retryUntil) && isObject(value.probe)
    && Object.values(value.level).every(isCount)
    && Object.values(value.retryUntil).every((entry) => typeof entry === "string")
    && Object.values(value.probe).every((entry) => typeof entry === "string")
    && (value.quiet === undefined || (isObject(value.quiet) && Object.values(value.quiet).every(isCount)))
    && (value.resume === undefined || (isObject(value.resume) && Object.values(value.resume).every((entry) => isObject(entry) && typeof entry.session === "string" && isCount(entry.steps) && (entry.summary === undefined || typeof entry.summary === "string"))))
    && (value.worktrees === undefined || (isObject(value.worktrees) && Object.values(value.worktrees).every((entry) => isObject(entry) && typeof entry.path === "string" && typeof entry.branch === "string" && typeof entry.base === "string" && typeof entry.head === "string")))
    && isObject(value.suspended) && Object.values(value.suspended).every((entry) => isObject(entry) && typeof entry.until === "string" && isCount(entry.level) && validCause(entry.cause)
      && (entry.fingerprint === undefined || (isObject(entry.fingerprint) && typeof entry.fingerprint.config === "string" && typeof entry.fingerprint.model === "string" && (entry.fingerprint.credentials === undefined || typeof entry.fingerprint.credentials === "string"))))
    && validBreaker(value.breaker)
}

function validBreaker(value: unknown): boolean {
  if (value === undefined) return true
  if (!isObject(value) || typeof value.day !== "string" || !isCount(value.starts) || !isCount(value.exhausted)) return false
  if (value.last !== undefined && (!isObject(value.last) || typeof value.last.role !== "string" || !validCause(value.last.cause))) return false
  if (value.tripped === undefined) return true
  const tripped = value.tripped
  return isObject(tripped) && typeof tripped.day === "string" && typeof tripped.role === "string" && isCount(tripped.count) && typeof tripped.ts === "string" && validCause(tripped.cause)
}

const countFor = (counts: Record<string, number>, key: string) => Object.hasOwn(counts, key) ? counts[key]! : 0

function rollBreaker(runner: RunnerState, ts: string | undefined) {
  if (!runner.breaker) runner.breaker = emptyBreaker()
  if (!ts) return
  const day = ts.slice(0, 10)
  if (runner.breaker.day === day) return
  runner.breaker = { day, starts: 0, exhausted: 0 }
}

function applyBreaker(runner: RunnerState, e: BoardEvent) {
  const d = e.data as Record<string, any>
  if (e.type === "runner_stopped") {
    if (d.retrying === true) return
    rollBreaker(runner, e.ts)
    const failedStart = d.reason === "start_failed" && d.outcome === "failed"
    const exhausted = !failedStart && isObject(d.cause) && d.cause.code === "resource_exhausted"
    if (!failedStart && !exhausted) return
    if (failedStart) runner.breaker.starts++
    else runner.breaker.exhausted++
    const last: NonNullable<RunnerState["breaker"]["last"]> = { role: typeof d.role === "string" ? d.role : "" }
    if (validCause(d.cause) && d.cause) last.cause = d.cause as Cause
    runner.breaker.last = last
    return
  }
  if (e.type === "runner_breaker_tripped") {
    rollBreaker(runner, e.ts)
    const tripped: NonNullable<RunnerState["breaker"]["tripped"]> = {
      day: typeof d.day === "string" ? d.day : e.ts?.slice(0, 10) ?? runner.breaker.day,
      role: typeof d.role === "string" ? d.role : "",
      count: isCount(d.count) ? d.count : runner.breaker.starts + runner.breaker.exhausted,
      ts: e.ts ?? "",
    }
    if (validCause(d.cause) && d.cause) tripped.cause = d.cause as Cause
    runner.breaker.tripped = tripped
    return
  }
  if (e.type === "runner_resumed" || e.type === "runner_breaker_reset") {
    rollBreaker(runner, e.ts)
    const owner = e.type === "runner_breaker_reset" || d.via === "cli" || d.via === "web"
    if (!owner) return
    runner.breaker.starts = 0
    runner.breaker.exhausted = 0
    delete runner.breaker.tripped
    delete runner.breaker.last
  }
}

const sessionStarts = new WeakMap<RunnerState, Map<string, string>>()
const startsOf = (runner: RunnerState) => {
  let starts = sessionStarts.get(runner)
  if (!starts) sessionStarts.set(runner, starts = new Map())
  return starts
}

function accountDays(runner: RunnerState, e: BoardEvent) {
  const d = e.data as Record<string, any>
  if (e.type === "runner_started") {
    if (!e.ts || d.retry === true) return
    const day = e.ts.slice(0, 10)
    setRunnerValue(runner.days, day, countFor(runner.days, day) + 1)
    if (typeof d.session === "string") startsOf(runner).set(d.session, day)
    return
  }
  if (e.type !== "runner_stopped") return
  if (d.counted !== true && d.reason === "start_failed" && d.outcome === "failed" && (d.session === null || d.session === undefined) && e.ts) {
    const day = e.ts.slice(0, 10)
    setRunnerValue(runner.days, day, countFor(runner.days, day) + 1)
  }
  if (d.counted !== true && isObject(d.cause) && (d.cause.kind === "auth" || d.cause.kind === "model_unavailable") && e.ts) {
    const started = typeof d.session === "string" ? startsOf(runner).get(d.session) : undefined
    const day = started ?? e.ts.slice(0, 10)
    const left = countFor(runner.days, day) - 1
    if (left > 0) setRunnerValue(runner.days, day, left)
    else delete runner.days[day]
  }
  if (typeof d.session === "string") startsOf(runner).delete(d.session)
}

function replayDays(runner: RunnerState, events: readonly BoardEvent[]) {
  runner.days = {}
  sessionStarts.set(runner, new Map())
  for (const event of events) accountDays(runner, event)
}

const TEN_MIN = 600_000
/** A snapshot written before character-boundary cuts can keep the first half of an emoji. Replay drops it. */
function repairSnapshotCuts(runner: RunnerState) {
  for (const note of Object.values(runner.resume ?? {})) {
    const summary = note?.summary
    if (typeof summary !== "string" || summary.length === 0) continue
    const end = summary.charCodeAt(summary.length - 1)
    if (end >= 0xD800 && end <= 0xDBFF) note.summary = summary.slice(0, -1)
  }
}
function applyRunner(runner: RunnerState, e: BoardEvent) {
  applyBreaker(runner, e)
  const d = e.data as Record<string, any>
  switch (e.type) {
    case "runner_started":
      accountDays(runner, e)
      if (typeof d.probe === "string") setRunnerValue(runner.probe, d.role, d.probe)
      break
    case "runner_stopped": {
      if (d.retrying === true) { accountDays(runner, e); break }
      if (d.outcome === "failed") {
        const n = countFor(runner.failures, d.role) + 1
        setRunnerValue(runner.failures, d.role, n)
        if (e.ts) setRunnerValue(runner.retryUntil, d.role, new Date(Date.parse(e.ts) + (n === 1 ? 30_000 : 120_000)).toISOString())
      }
      if (d.outcome === "idle" || d.outcome === "limit") {
        const n = countFor(runner.quiet, d.role) + 1
        setRunnerValue(runner.quiet, d.role, n)
        setRunnerValue(runner.failures, d.role, 0)
        if (e.ts) setRunnerValue(runner.retryUntil, d.role, new Date(Date.parse(e.ts) + (n === 1 ? 30_000 : 120_000)).toISOString())
      }
      if (d.outcome === "advanced" || d.outcome === "failed") setRunnerValue(runner.quiet, d.role, 0)
      if (d.outcome === "advanced") {
        setRunnerValue(runner.failures, d.role, 0)
        delete runner.retryUntil[d.role]
        delete runner.level[d.role]
      }
      if (typeof d.resume_for === "string" && isObject(d.resume) && typeof d.resume.session === "string" && isCount(d.resume.steps)) {
        const note: RunnerState["resume"][string] = { session: d.resume.session, steps: d.resume.steps }
        if (typeof d.resume.summary === "string") note.summary = sanitizeProviderText(d.resume.summary, 500)
        setRunnerValue(runner.resume, d.resume_for, note)
      }
      accountDays(runner, e)
      delete runner.probe[d.role]
      break
    }
    case "worktree_created":
    case "worktree_reused":
      if (typeof d.id === "string" && typeof d.path === "string" && typeof d.branch === "string" && typeof d.base === "string" && typeof d.head === "string")
        runner.worktrees[d.id] = { path: d.path, branch: d.branch, base: d.base, head: d.head }
      break
    case "worktree_removed":
      if (typeof d.id === "string") delete runner.worktrees[d.id]
      break
    case "runner_suspended": {
      const level = typeof d.level === "number" ? d.level : 0
      const until = typeof d.until === "string" ? d.until : new Date(Date.parse(e.ts) + TEN_MIN).toISOString()
      const entry: SuspendedRole = { ts: e.ts, failures: d.failures, until, level }
      if (typeof d.reason === "string") entry.reason = d.reason
      if (validCause(d.cause) && d.cause) entry.cause = d.cause as Cause
      if (isObject(d.fingerprint) && typeof d.fingerprint.config === "string" && typeof d.fingerprint.model === "string") {
        entry.fingerprint = { config: d.fingerprint.config, model: d.fingerprint.model }
        if (typeof d.fingerprint.credentials === "string") entry.fingerprint.credentials = d.fingerprint.credentials
      }
      setRunnerValue(runner.suspended, d.role, entry)
      setRunnerValue(runner.failures, d.role, 0)
      setRunnerValue(runner.quiet, d.role, 0)
      setRunnerValue(runner.level, d.role, level)
      delete runner.retryUntil[d.role]
      delete runner.probe[d.role]
      break
    }
    case "runner_resumed":
      delete runner.suspended[d.role]
      setRunnerValue(runner.failures, d.role, 0)
      setRunnerValue(runner.quiet, d.role, 0)
      delete runner.retryUntil[d.role]
      delete runner.probe[d.role]
      break
  }
}
const setRunnerValue = <T>(map: Record<string, T>, key: string, value: T) =>
  Object.defineProperty(map, key, { value, writable: true, enumerable: true, configurable: true })

type FieldExists = (id: string) => boolean

function fieldError(subject: string, path: string, rule: string, next: string): never {
  throw new BoardError("schema_invalid", `${subject}: ${path} ${rule}`, next)
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function unknownField(subject: string, value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fieldError(subject, path, `has unknown key ${key}.`, `Remove ${key}.`)
  }
}

function listed(allowed: readonly string[]): string {
  return allowed.join(", ").replace(/, ([^,]*)$/, " or $1")
}

function asList(value: unknown, max: number, subject: string, path: string): unknown[] {
  if (!Array.isArray(value) || value.length > max)
    fieldError(subject, path, `must be a list of ${max} items or fewer.`, `Remove items until ${path} has at most ${max}.`)
  return value
}

function asText(value: unknown, max: number, subject: string, path: string): string {
  if (typeof value !== "string" || value.length > max)
    fieldError(subject, path, `must be a string of ${max} characters or fewer.`, `Shorten ${path} to ${max} characters or fewer.`)
  return value
}

function oneOf(value: unknown, allowed: readonly string[], subject: string, path: string, next: string): string {
  if (typeof value !== "string" || !allowed.includes(value)) fieldError(subject, path, `must be ${listed(allowed)}.`, next)
  return value
}

/** ISO-8601 timestamp with a time and Z or a numeric offset. Date-only values are refused. */
function isIsoTimestamp(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return false
  const frac = match[7]
  const ms = frac ? Number(frac.slice(1).padEnd(3, "0").slice(0, 3)) : 0
  let expected = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  const offset = match[8] ?? ""
  if (offset !== "Z") {
    const oh = Number(match[9])
    const om = Number(match[10])
    if (oh > 23 || om > 59) return false
    const sign = offset.startsWith("-") ? -1 : 1
    expected -= sign * ((oh * 60) + om) * 60_000
  }
  return Date.parse(value) === expected
}

function httpUrl(value: unknown, subject: string, path: string): string {
  const rule = "must be an http or https url."
  const next = "Use an http or https url, or an existing record id instead."
  if (typeof value === "string") {
    try {
      const url = new URL(value)
      if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname) return value
    } catch { /* refused below */ }
  }
  fieldError(subject, path, rule, next)
}

function checkedCriteria(value: unknown): { id: string; state: "pass" | "fail" | "na" }[] | undefined {
  if (value === undefined) return
  const next = "Pass one {id, state} per acceptance item, with state pass, fail or na, each id once."
  if (!Array.isArray(value)) throw new BoardError("schema_invalid", "criteria must be a list of {id, state}.", next)
  const seen = new Set<string>()
  return value.map((item, index) => {
    if (!plainObject(item)) throw new BoardError("schema_invalid", `criteria[${index}] must be an object with id and state.`, next)
    for (const key of Object.keys(item)) {
      if (key !== "id" && key !== "state") throw new BoardError("schema_invalid", `criteria[${index}] has unknown key ${key}.`, next)
    }
    if (typeof item.id !== "string" || item.id.length < 1)
      throw new BoardError("schema_invalid", `criteria[${index}].id must be an acceptance id.`, "Use an id from the record's acceptance list.")
    if (item.state !== "pass" && item.state !== "fail" && item.state !== "na")
      throw new BoardError("schema_invalid", `criteria[${index}].state must be pass, fail or na.`, "Use pass, fail or na.")
    if (seen.has(item.id)) throw new BoardError("schema_invalid", `criteria lists ${item.id} more than once.`, "Pass each acceptance id once.")
    seen.add(item.id)
    return { id: item.id, state: item.state }
  })
}

function acceptanceWithStates(acceptance: unknown, criteria: { id: string; state: string }[]): unknown {
  if (criteria.length === 0) return acceptance
  if (!Array.isArray(acceptance))
    throw new BoardError("schema_invalid", "criteria names acceptance ids, and this record has no acceptance list.", "Omit criteria, or file acceptance items with ids first.")
  const known = new Set(acceptance.flatMap((item) => plainObject(item) && typeof item.id === "string" ? [item.id] : []))
  for (const item of criteria) {
    if (!known.has(item.id))
      throw new BoardError("schema_invalid", `Unknown acceptance id ${item.id}.`, known.size ? `Use an id from the acceptance list: ${[...known].join(", ")}.` : "Use an id from the record's acceptance list.")
  }
  const byId = new Map(criteria.map((item) => [item.id, item.state]))
  return acceptance.map((item) => plainObject(item) && typeof item.id === "string" && byId.has(item.id) ? { ...item, state: byId.get(item.id) } : item)
}

function acceptanceItem(value: unknown, index: number, subject: string): { id: string; text: string; state?: string; gate?: string; check?: string } {
  const path = `fields.acceptance[${index}]`
  if (!plainObject(value)) fieldError(subject, path, "must be an object with id and text.", "Provide id (1 to 16 characters) and text (at most 140).")
  unknownField(subject, value, ["id", "text", "state", "gate", "check"], path)
  if (typeof value.id !== "string" || value.id.length < 1 || value.id.length > 16)
    fieldError(subject, `${path}.id`, "must be a string of 1 to 16 characters.", "Use an id of 1 to 16 characters.")
  const text = asText(value.text, 140, subject, `${path}.text`)
  const state = value.state === undefined ? undefined : oneOf(value.state, ["todo", "pass", "fail", "na"], subject, `${path}.state`, "Use todo, pass, fail or na, or omit state.")
  const gate = value.gate === undefined ? undefined : oneOf(value.gate, ["test", "review"], subject, `${path}.gate`, "Use test or review, or omit gate.")
  if (value.check !== undefined && gate !== "test")
    fieldError(subject, `${path}.check`, "is only for a test gate.", "Set gate to test, or omit check.")
  const check = value.check === undefined ? undefined : asText(value.check, 80, subject, `${path}.check`)
  return {
    id: value.id, text,
    ...(state === undefined ? {} : { state }),
    ...(gate === undefined ? {} : { gate }),
    ...(check === undefined ? {} : { check }),
  }
}

const RULE_ID = /^[A-Z]{1,3}[0-9]{1,2}$/

function checkedRule(value: unknown, known: readonly string[] | undefined): string | undefined {
  if (value === undefined) return
  if (typeof value !== "string" || !RULE_ID.test(value))
    throw new BoardError("schema_invalid", "rule must look like OB4.", "Use 1 to 3 letters and 1 to 2 digits, such as OB4.")
  if (known && !known.includes(value))
    throw new BoardError("schema_invalid", `Unknown rule ${value}.`, known.length ? `Use one of ${known.join(", ")}.` : "Add the rule id to .board/rules.yaml.")
  return value
}

function stringList(value: unknown, max: number, subject: string, path: string): string[] {
  return asList(value, max, subject, path).map((item, index) => asText(item, 100, subject, `${path}[${index}]`))
}

function scopeField(value: unknown, subject: string): { in?: string[]; out?: string[] } {
  if (!plainObject(value)) fieldError(subject, "fields.scope", "must be an object with in and out lists.", "Provide {in?, out?}, at most 8 strings of 100 characters each.")
  unknownField(subject, value, ["in", "out"], "fields.scope")
  const inn = value.in === undefined ? undefined : stringList(value.in, 8, subject, "fields.scope.in")
  const out = value.out === undefined ? undefined : stringList(value.out, 8, subject, "fields.scope.out")
  return { ...(inn === undefined ? {} : { in: inn }), ...(out === undefined ? {} : { out }) }
}

function riskItem(value: unknown, index: number, subject: string): { text: string; level?: string } {
  const path = `fields.risks[${index}]`
  if (!plainObject(value)) fieldError(subject, path, "must be an object with text.", "Provide text of at most 140 characters.")
  unknownField(subject, value, ["text", "level"], path)
  const text = asText(value.text, 140, subject, `${path}.text`)
  if (value.level === undefined) return { text }
  return { text, level: oneOf(value.level, ["low", "med", "high"], subject, `${path}.level`, "Use low, med or high, or omit level.") }
}

function checkItem(value: unknown, index: number, subject: string): { name: string; result: string; summary?: string; at?: string } {
  const path = `fields.evidence.checks[${index}]`
  if (!plainObject(value)) fieldError(subject, path, "must have a name and a result of pass, fail or skipped.", "Provide name and result.")
  unknownField(subject, value, ["name", "result", "summary", "at"], path)
  if (typeof value.name !== "string") fieldError(subject, `${path}.name`, "must be a string.", "Provide the check name.")
  const result = oneOf(value.result, ["pass", "fail", "skipped"], subject, `${path}.result`, "Use pass, fail or skipped.")
  const summary = value.summary === undefined ? undefined : asText(value.summary, 140, subject, `${path}.summary`)
  if (value.at !== undefined && (typeof value.at !== "string" || !isIsoTimestamp(value.at)))
    fieldError(subject, `${path}.at`, "must be an ISO-8601 timestamp.", "Use a timestamp like 2026-12-14T16:45:20.030Z.")
  return { name: value.name, result, ...(summary === undefined ? {} : { summary }), ...(value.at === undefined ? {} : { at: value.at }) }
}

function testsField(value: unknown, subject: string): { passed: number; failed: number; total: number } {
  const path = "fields.evidence.tests"
  if (!plainObject(value)) fieldError(subject, path, "must be passed, failed and total as non-negative integers.", "Provide {passed, failed, total}.")
  unknownField(subject, value, ["passed", "failed", "total"], path)
  const num = (key: "passed" | "failed" | "total") => {
    const n = value[key]
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
      fieldError(subject, `${path}.${key}`, "must be a non-negative integer.", `Provide a non-negative integer for ${path}.${key}.`)
    return n
  }
  return { passed: num("passed"), failed: num("failed"), total: num("total") }
}

function fileItem(value: unknown, index: number, subject: string): { path: string; change: string } {
  const path = `fields.evidence.files[${index}]`
  if (!plainObject(value)) fieldError(subject, path, "must have a path and a change of add, mod or del.", "Provide path and change.")
  unknownField(subject, value, ["path", "change"], path)
  if (typeof value.path !== "string") fieldError(subject, `${path}.path`, "must be a string.", "Provide the file path.")
  return { path: value.path, change: oneOf(value.change, ["add", "mod", "del"], subject, `${path}.change`, "Use add, mod or del.") }
}

function linkItem(value: unknown, index: number, subject: string, exists: FieldExists): { label: string; url: string } | { label: string; record: string } {
  const path = `fields.evidence.links[${index}]`
  const xor = "must have an http(s) url or an existing record id, not both."
  if (!plainObject(value)) fieldError(subject, path, xor, "Provide label and exactly one of url or record.")
  unknownField(subject, value, ["label", "url", "record"], path)
  const label = asText(value.label, 40, subject, `${path}.label`)
  const hasUrl = Object.hasOwn(value, "url")
  const hasRecord = Object.hasOwn(value, "record")
  if (hasUrl === hasRecord) fieldError(subject, path, xor, "Provide exactly one of url or record.")
  if (hasUrl) return { label, url: httpUrl(value.url, subject, `${path}.url`) }
  if (typeof value.record !== "string" || !exists(value.record))
    fieldError(subject, `${path}.record`, "must be an existing record id.", "Use board_list to find a record id, or pass an http(s) url instead.")
  return { label, record: value.record }
}

function evidenceField(value: unknown, subject: string, exists: FieldExists): Record<string, unknown> {
  if (!plainObject(value)) fieldError(subject, "fields.evidence", "must be an object.", "Provide checks, tests, files or links.")
  unknownField(subject, value, ["checks", "tests", "files", "links"], "fields.evidence")
  const checks = value.checks === undefined ? undefined : asList(value.checks, 10, subject, "fields.evidence.checks").map((item, index) => checkItem(item, index, subject))
  const tests = value.tests === undefined ? undefined : testsField(value.tests, subject)
  const files = value.files === undefined ? undefined : asList(value.files, 200, subject, "fields.evidence.files").map((item, index) => fileItem(item, index, subject))
  const links = value.links === undefined ? undefined : asList(value.links, 10, subject, "fields.evidence.links").map((item, index) => linkItem(item, index, subject, exists))
  return {
    ...(checks === undefined ? {} : { checks }),
    ...(tests === undefined ? {} : { tests }),
    ...(files === undefined ? {} : { files }),
    ...(links === undefined ? {} : { links }),
  }
}

/** Optional structured record.fields. Other top-level keys are kept. Caps and unknown nested keys are refused. */
function structuredFields(fields: Record<string, unknown>, subject: string, exists: FieldExists): Fields {
  const out: Fields = { ...fields }
  if (Object.hasOwn(fields, "goal")) out.goal = asText(fields.goal, 280, subject, "fields.goal")
  if (Array.isArray(fields.acceptance))
    out.acceptance = asList(fields.acceptance, 12, subject, "fields.acceptance").map((item, index) => acceptanceItem(item, index, subject))
  if (Object.hasOwn(fields, "scope")) out.scope = scopeField(fields.scope, subject)
  if (Object.hasOwn(fields, "risks")) out.risks = asList(fields.risks, 5, subject, "fields.risks").map((item, index) => riskItem(item, index, subject))
  if (Object.hasOwn(fields, "evidence")) out.evidence = evidenceField(fields.evidence, subject, exists)
  return out
}

function checkedFields(fields: unknown, subject: string, exists: FieldExists): Fields {
  if (!isObject(fields)) throw new BoardError("schema_invalid", `${subject}: fields must be an object.`, "Provide a fields object.")
  if (Object.hasOwn(fields, "tags")) throw new BoardError("tags_owner_only", "Tags are managed by the owner.", "Ask the owner to use board_tag.")
  for (const key of ["usage", "branch", "owner_role", "schema", "evidence.verdict", "repeat"]) {
    if (key === "evidence.verdict" ? isObject(fields.evidence) && Object.hasOwn(fields.evidence, "verdict") : Object.hasOwn(fields, key))
      throw new BoardError("schema_invalid", `${key} is computed by OpenBoard; do not write it`)
  }
  const error = checkFieldTypes(fields, subject)
  if (error) throw new BoardError(error.code, error.message, error.next)
  return structuredFields(fields, subject, exists)
}

function normalizeTag(label: string): string {
  const tag = typeof label === "string" ? label.trim().toLowerCase() : ""
  if (!/^[a-z0-9._-]{1,32}$/.test(tag))
    throw new BoardError("invalid_tag", `Invalid tag ${JSON.stringify(label)}.`, "Use 1–32 letters, digits, periods, underscores or hyphens.")
  return tag
}

function invalidLink(): BoardError {
  return new BoardError("invalid_link", "Malformed link.", "Provide a type and target, or a depends_on or related_to link with a new record title.")
}

function linkType(value: unknown): Link["type"] {
  const type = String(value).trim().toLowerCase() as Link["type"]
  if (!LINK_TYPES.includes(type)) throw new BoardError("invalid_link_type", `Unknown link type ${type}.`, `Use ${LINK_TYPES.join(", ")}.`)
  return type
}

function duplicateLink(id: string, link: Link): BoardError {
  return new BoardError("duplicate_link", `${id} already has a ${link.type} relationship with ${link.target}.`, "For a reverse related_to link, unlink the reverse or reject the proposal.")
}

const roleOfEntry = (e: FlowEntry): string | undefined => ("step" in e ? e.step.split(".")[0] : undefined)

const OWNER_VIAS = new Set(["owner_agent", "form", "cli", "web"])
/** Approve notes are stored on the transition. Empty and control-only text is omitted. */
function decisionNote(note?: string): string | undefined {
  if (typeof note !== "string" || note.length === 0) return
  if (note.length > Board.DECISION_NOTE_MAX)
    throw new BoardError("too_large", `A decision note is at most ${Board.DECISION_NOTE_MAX} characters.`, "Shorten the note.")
  const text = sanitizeProviderText(note, Board.DECISION_NOTE_MAX)
  return text.length > 0 ? text : undefined
}

export class Board {
  private state = emptyState()
  private applied = 0
  private restored = 0
  onCommit?: (e: BoardEvent) => void
  private log: EventLog
  private settings: Config
  get config(): Config { return this.settings }
  reconfigure(config: Config): void { this.settings = config }
  private now: () => Date
  private constructor(log: EventLog, config: Config, now: () => Date, snapshot = true, end = log.events.length) {
    this.log = log
    this.settings = config
    this.now = now
    if (snapshot) {
      try {
        const { seq, state } = this.readSnapshot(join(dirname(dirname(log.path)), "state", "snapshot.json"))
        if (seq > 0) {
          this.state = state
          this.applied = seq
          for (const e of log.events.slice(0, seq)) if (e.type === "board_format") this.noteFormat(e)
          for (const e of log.events.slice(seq)) this.apply(e)
          this.restored = seq
          return
        }
      } catch {
        this.state = emptyState()
        this.applied = 0
      }
    }
    for (const e of log.events.slice(0, end)) this.apply(e)
  }

  static open(logPath: string, config: Config, now: () => Date = () => new Date()): Board {
    let log: EventLog
    try { log = EventLog.open(logPath) }
    catch (e) {
      if (!(e instanceof LockHeld)) throw e
      const owner = e.owner
      const command = owner ? processCommand(owner.pid) : undefined
      throw new BoardError("board_locked", lockedMessage(owner, command, config.lockRetrySeconds), `${holderAdvice(command)} Reads (openboard list, show, stats, verify, status, tail) do not need the lock.`)
    }
    try { return new Board(log, config, now) }
    catch (e) { log.close(); throw e }
  }
  static openReadOnly(logPath: string, config: Config, now: () => Date = () => new Date(), snapshot = true): Board {
    return new Board(EventLog.openReadOnly(logPath), config, now, snapshot)
  }
  get events(): readonly BoardEvent[] { return this.log.events }

  get writable(): boolean { return this.log.writable }
  /** Folded `board_format` version. Absent events stay at {@link BOARD_FORMAT}. */
  get format(): number { return this.state.format }
  formatRefusal(): BoardError | undefined {
    if (this.format <= BOARD_FORMAT) return
    const hint = formatNewerHint(this.state.formatBy)
    return new BoardError("board_format_newer", hint, hint)
  }
  get logPath(): string { return this.log.path }
  static readonly NOTE_MAX = 500
  static readonly DECISION_NOTE_MAX = 2000
  static readonly HANDOFF_MAX = 4000
  static readonly SUMMARY_MAX = 500
  get lockOwner(): { pid: number; start: string; id: string } | undefined { return this.log.owner }
  get runner(): Readonly<RunnerState> { return this.state.runner }
  utcDay(): string { return this.now().toISOString().slice(0, 10) }
  worktree(id: string): RunnerState["worktrees"][string] | undefined { return this.state.runner.worktrees[id] }
  worktreeList(): { id: string; path: string; branch: string; base: string; head: string }[] {
    return Object.entries(this.state.runner.worktrees).map(([id, tree]) => ({ id, ...tree })).sort((a, b) => a.id < b.id ? -1 : 1)
  }

  heldBy(session: string): string | undefined { return this.state.sessions.get(session) }

  runnerResume(role: string, via = "owner"): void {
    if (role === "usage") {
      this.commit("runner_usage_resumed", { via })
      return
    }
    if (!Object.hasOwn(this.runner.suspended, role))
      throw new BoardError("not_suspended", `Runner role ${role} is not suspended.`, "Use board_list with needs_you to see suspended roles.")
    this.commit("runner_resumed", { role, via })
  }

  suspendedRoles() {
    return Object.keys(this.runner.suspended).sort().map((role) => ({ role, ...this.runner.suspended[role]! }))
  }

  get fromSnapshot(): number { return this.restored }

  history(id: string): History {
    this.rec(id)
    return this.state.history.get(id)!
  }

  /** The person's last notes for this record, read from its journal events. Not part of replayed state. */
  ownerNotes(id: string): OwnerNote[] {
    this.rec(id)
    const notes: OwnerNote[] = []
    for (const event of this.log.events) {
      const data = event.data
      if (data.id !== id) continue
      let decision: OwnerNote["decision"] | undefined
      let raw: string | undefined
      if (event.type === "requeued" && typeof data.note === "string") {
        decision = "requeue"
        raw = data.note
      } else if (event.type === "held" && typeof data.reason === "string" && data.reason.startsWith("rejected:")) {
        decision = "reject"
        raw = data.reason.slice("rejected:".length).trim()
      } else if (event.type === "advanced" && typeof data.note === "string") {
        decision = "approve"
        raw = data.note
      }
      if (!decision || raw === undefined) continue
      const note = sanitizeProviderText(raw, decision === "requeue" ? Board.NOTE_MAX : Board.DECISION_NOTE_MAX)
      if (!note) continue
      const via = typeof data.via === "string" && OWNER_VIAS.has(data.via) ? data.via as OwnerNote["via"] : undefined
      notes.push({ at: event.ts, ...(via ? { via } : {}), decision, note })
    }
    return notes.slice(-5)
  }

  reviewNotes(id: string): ReviewNote[] {
    this.rec(id)
    const notes: ReviewNote[] = []
    let role: string | undefined
    for (const { type, data, ts } of this.log.events) {
      if (data.id !== id) continue
      if (type === "claimed") role = historyByOf(data.lease)?.role
      if (
        typeof data.loops === "number" && typeof data.reason === "string" &&
        (type === "advanced" || (type === "held" && data.reason.startsWith("loop_exhausted:")))
      ) {
        notes.push({
          at: ts, loop: data.loops, ...(role ? { role } : {}),
          reason: sanitizeProviderText(data.reason, Board.NOTE_MAX),
        })
      }
      if (["released", "lease_expired", "lease_released", "advanced", "held", "requeued"].includes(type)) role = undefined
    }
    return notes.slice(-5)
  }

  snapshotState(): { seq: number; hash: string; state: SnapshotState } {
    const { records, history, logged, runner } = this.state
    return {
      seq: this.applied,
      hash: this.events[this.applied - 1]?.hash ?? "0".repeat(64),
      state: {
        records: [...records.values()].map((record) => {
          const { leaseExpired, ...run } = record.run
          return { ...record, run: { ...run, phase: leaseExpired ? "leased" : run.phase, lease: logged.get(record.id) } }
        }),
        history: Object.fromEntries(history),
        logged: Object.fromEntries(logged),
        runner,
      },
    }
  }

  private readSnapshot(path: string) {
    const { format, seq, hash, sum, state: saved } = JSON.parse(readFileSync(path, "utf8"))
    if ((format !== 2 && format !== 3 && format !== 4) || !Number.isInteger(seq) || seq < 0 || seq > this.events.length
      || (this.events[seq - 1]?.hash ?? "0".repeat(64)) !== hash || snapshotSum(saved) !== sum
      || !Array.isArray(saved.records) || !isObject(saved.history) || !isObject(saved.logged)
      || (format === 2 ? !validRunnerV2(saved.runner) : !validRunnerV3(saved.runner))) throw new Error("Invalid snapshot")
    const state = emptyState()
    for (const record of saved.records as BoardRecord[]) {
      const { id, run } = record
      const history = Object.hasOwn(saved.history, id) ? saved.history[id] : undefined
      const lease = Object.hasOwn(saved.logged, id) ? saved.logged[id] as Lease : undefined
      if (typeof id !== "string" || state.records.has(id) || !isObject(run) || !Array.isArray(record.flow)
        || !isObject(history) || typeof history.created !== "string" || typeof history.updated !== "string" || !Array.isArray(history.entries)
        || (lease !== undefined && (!isObject(lease) || typeof lease.session !== "string" || typeof lease.expiresAt !== "string"
          || typeof lease.role !== "string" || typeof lease.model !== "string" || typeof lease.family !== "string" || state.sessions.has(lease.session)))
        || (run.phase === "leased") !== !!lease) throw new Error("Invalid snapshot record")
      if (record.domain !== undefined) record.domain = canonicalDomain(record.domain)
      state.records.set(id, { ...record, run: { ...run, lease } })
      state.history.set(id, history as History)
      if (lease) {
        state.logged.set(id, lease)
        state.sessions.set(lease.session, id)
      }
    }
    if (format === 2) {
      state.runner = emptyRunner()
      for (const event of this.events.slice(0, seq)) applyRunner(state.runner, event)
      saved.runner = state.runner
    } else {
      state.runner = saved.runner
      repairSnapshotCuts(state.runner)
      if (!isObject(state.runner.quiet)) state.runner.quiet = {}
      if (!isObject(state.runner.resume)) state.runner.resume = {}
      if (!isObject(state.runner.breaker)) {
        state.runner.breaker = emptyBreaker()
        for (const event of this.events.slice(0, seq)) applyBreaker(state.runner, event)
      }
      if (!isObject(state.runner.worktrees) || format !== 4) {
        state.runner.worktrees = {}
        for (const event of this.events.slice(0, seq)) {
          if (event.type === "worktree_created" || event.type === "worktree_reused" || event.type === "worktree_removed")
            applyRunner(state.runner, event)
        }
      }
      replayDays(state.runner, this.events.slice(0, seq))
    }
    return { seq, state, saved }
  }

  matchesSnapshot(path: string): boolean {
    try {
      const { seq, saved } = this.readSnapshot(path)
      if (seq === 0 && this.events.length > 0) return false
      const full = this.restored === 0 && seq === this.applied ? this : new Board(this.log, this.config, this.now, false, seq)
      return canonical(saved) === canonical(full.snapshotState().state)
    } catch { return false }
  }

  private recordHistory(e: BoardEvent) {
    const d = e.data as any
    const { records, history, logged } = this.state
    if (e.type === "filed") history.set(d.id, { created: e.ts, updated: e.ts, entries: [] })
    const record = history.get(d.id)
    if (!record) return
    record.updated = e.ts
    const r = records.get(d.id)
    const entry: HistoryEntry = { seq: e.seq, ts: e.ts, event: e.type, step: r && stepLabel(this.entry(r)) }
    const lease = logged.get(d.id)
    switch (e.type) {
      case "filed":
      case "claimed":
      case "released":
      case "lease_expired":
      case "lease_released":
        break
      case "advanced":
        if (d.last) {
          const { summary, commit, evidence, files_changed } = d.last
          Object.assign(entry, { event: "submitted", summary, commit, evidence })
          if (Array.isArray(files_changed)) {
            entry.files_changed = files_changed
            entry.milestone = [typeof summary === "string" ? summary : "", ...files_changed].filter(Boolean).join(" · ")
          }
        } else {
          entry.event = lease ? d.reason ? "rejected" : "accepted" : "approved"
          entry.reason = d.reason
          if (typeof d.rule === "string") entry.rule = d.rule
        }
        break
      case "held":
        entry.event = d.phase === "awaiting_approval" ? "approval_requested" : d.phase === "failed" ? "failed" : "held"
        entry.reason = d.reason
        entry.summary = d.pending?.summary
        if (typeof d.rule === "string") entry.rule = d.rule
        break
      case "requeued":
        entry.event = "requeued"
        entry.reason = typeof d.note === "string" ? d.note : undefined
        break
      case "cancelled":
        entry.event = "cancelled"
        entry.reason = typeof d.note === "string" ? d.note : undefined
        break
      case "decision_logged":
        entry.milestone = `Decision logged by ${typeof d.role === "string" ? d.role : "unknown"}`
        entry.summary = typeof d.text === "string" ? d.text : undefined
        break
      case "block":
        entry.milestone = `Blocked: ${d.kind} · ${d.cause}`
        break
      case "unblock":
        entry.milestone = "Unblocked"
        entry.reason = typeof d.note === "string" ? d.note : undefined
        break
      default: return
    }
    const by = historyActorOf(e.type, d, historyByOf(lease))
    if (by) entry.by = by
    record.entries.push(entry)
  }

  close() {
    this.log.close()
  }

  // ---- projection -------------------------------------------------------------------------------------------
  private apply(e: BoardEvent) {
    const d = e.data as any
    const s = this.state
    if (e.seq !== undefined && e.ts !== undefined) {
      this.recordHistory(e)
      this.applied = e.seq
      if (e.type === "claimed") s.logged.set(d.id, d.lease)
      else if (["released", "lease_expired", "lease_released", "advanced", "held", "cancelled"].includes(e.type)) s.logged.delete(d.id)
    }
    switch (e.type) {
      case "runner_started":
      case "runner_stopped":
      case "runner_suspended":
      case "runner_resumed":
      case "runner_breaker_tripped":
      case "runner_breaker_reset":
      case "worktree_created":
      case "worktree_reused":
      case "worktree_removed":
        applyRunner(s.runner, e)
        break
      case "filed":
        s.records.set(d.id, {
          id: d.id, kind: d.kind, title: d.title, body: d.body ?? "", status: "open", workflow: d.workflow, ...(d.domain === undefined ? {} : { domain: canonicalDomain(d.domain) }), flow: d.flow,
          cites: d.cites ?? [], ...(Array.isArray(d.refs) && d.refs.length ? { refs: d.refs as string[] } : {}),
          links: d.links ?? (d.dependsOn ?? []).map((target: string) => ({ type: "depends_on", target })),
          tags: [], fields: d.fields ?? {}, run: { pos: 0, phase: "queued", loops: 0 }, seq: e.seq,
          ...(isSchedule(d.repeat) ? { repeat: d.repeat } : {}),
        })
        break
      case "repeat_set": {
        const series = s.records.get(d.id)
        if (series) {
          if (isSchedule(d.repeat)) series.repeat = d.repeat
          else delete series.repeat
        }
        break
      }
      case "linked":
      case "unlinked":
        s.records.get(d.id)!.links = d.links
        break
      case "tagged":
        s.records.get(d.id)!.tags = d.tags
        break
      case "claimed": {
        const r = s.records.get(d.id)!
        r.run.phase = "leased"
        r.run.lease = d.lease
        s.sessions.set(d.lease.session, d.id)
        delete s.runner.resume[d.id]
        break
      }
      case "released":
      case "lease_expired":
      case "lease_released": {
        const r = s.records.get(d.id)!
        if (r.run.lease) s.sessions.delete(r.run.lease.session)
        r.run.lease = undefined
        r.run.phase = "queued"
        if (e.type === "lease_released") {
          const session = boundText(d.session, 200)
          if (session) setRunnerValue(s.runner.resume, d.id, { session, steps: 0, summary: "the previous server stopped" })
        }
        break
      }
      case "requeued": {
        const r = s.records.get(d.id)!
        if (r.run.lease) s.sessions.delete(r.run.lease.session)
        r.run.phase = "queued"
        r.run.pending = undefined
        r.run.lease = undefined
        r.run.reason = undefined
        if (typeof d.loops === "number") r.run.loops = d.loops
        if (isObject(d.resume) && typeof d.resume.session === "string" && isCount(d.resume.steps)) {
          const note: RunnerState["resume"][string] = { session: d.resume.session, steps: d.resume.steps }
          if (typeof d.resume.summary === "string") note.summary = sanitizeProviderText(d.resume.summary, 500)
          setRunnerValue(s.runner.resume, d.id, note)
        }
        break
      }
      case "advanced": // submit, verify and decide all end in a transition
      case "held": {
        const r = s.records.get(d.id)!
        if (r.run.lease) s.sessions.delete(r.run.lease.session)
        r.run.lease = undefined
        r.run.pos = d.pos ?? r.run.pos
        r.run.phase = d.phase
        r.run.loops = d.loops ?? r.run.loops
        r.run.reason = d.reason
        r.run.pending = d.pending
        if (d.last) r.run.last = d.last
        if (d.status) r.status = d.status
        if (d.fields) r.fields = d.fields
        break
      }
      case "cancelled": {
        const r = s.records.get(d.id)!
        if (r.run.lease) s.sessions.delete(r.run.lease.session)
        r.run.lease = undefined
        r.run.phase = "cancelled"
        r.run.pending = undefined
        r.status = "cancelled"
        r.run.reason = typeof d.note === "string" ? d.note : undefined
        break
      }
      case "board_format":
        this.noteFormat(e)
        break
    }
  }

  private noteFormat(e: BoardEvent) {
    const version = e.data.version
    if (typeof version !== "number" || !Number.isFinite(version)) return
    this.state.format = version
    const product = e.data.product
    this.state.formatBy = typeof product === "string" && product.trim() ? product.trim() : undefined
  }

  private commit(type: string, data: Record<string, unknown>): BoardEvent {
    if (!this.log.writable) throw new BoardError("read_only", "This board was opened read-only.", "Run the command from the server, or use openboard list/show/verify/doctor.")
    const newer = this.formatRefusal()
    if (newer) throw newer
    const merged: Record<string, unknown> = { ...this.stamp, ...data }
    for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
    const ts = this.now().toISOString()
    const pending = merged.pending as BoardRecord["run"]["pending"]
    const reason = pending?.reason
    if (reason?.blockers?.some((blocker) => typeof blocker !== "string")) {
      merged.pending = { ...pending, reason: {
        ...reason, blockers: reason.blockers.map((blocker) => typeof blocker === "string" ? blocker : { ...blocker, since: ts }),
      } }
    }
    const e = this.log.append(type, merged, ts)
    this.apply(e)
    try { this.onCommit?.(e) } catch {}
    return e
  }

  // ---- helpers ----------------------------------------------------------------------------------------------
  private rec(id: string): BoardRecord {
    const r = this.state.records.get(id)
    if (!r) throw new BoardError("not_found", `No record ${id}.`, "Use board_list to see record ids.")
    return r
  }
  private entry(r: BoardRecord): FlowEntry | undefined {
    return r.flow[r.run.pos]
  }
  private holdsKind(role: string, kind: string): boolean {
    for (const record of this.state.records.values()) {
      if (record.kind === kind && record.run.lease?.role === role) return true
    }
    return false
  }
  private role(name: string): Role {
    const role = this.config.roles[name]
    if (!role) throw new BoardError("unknown_role", `Role ${name} is not defined.`, `Defined roles: ${Object.keys(this.config.roles).join(", ")}.`)
    return role
  }
  /** A step whose role has independent_of and directly follows another step is the verification stage of that step (HBoard D4). */
  private isVerifyStage(r: BoardRecord): boolean {
    const e = this.entry(r)
    if (!e || !("step" in e) || r.run.pos === 0) return false
    const prev = r.flow[r.run.pos - 1]
    return !!prev && "step" in prev && !!this.config.roles[roleOfEntry(e)!]?.independent_of
  }
  private holder(r: BoardRecord, session: string): Lease {
    const l = r.run.lease
    if (r.run.phase !== "leased" || !l) throw new BoardError("not_leased", `${r.id} is not leased.`, "Call board_claim first.")
    if (l.session !== session) throw new BoardError("not_lease_holder", `${r.id} is leased by another session.`, "Take other work with board_claim.")
    return l
  }
  private policyCloses(record: BoardRecord, roleName: string): boolean {
    const approvals = this.config.approvals
    if (!approvals?.delegate.includes(record.kind)) return false
    if (this.config.roles[roleName]?.class !== "validator") return false
    return !approvals.keep.some((rule) => rule.kind === record.kind && record.fields[rule.field] === rule.equals)
  }

  private land(id: string, roleName: string, transition: ReturnType<Board["advanceFrom"]>, extra?: Record<string, unknown>): BoardRecord {
    const current = this.rec(id)
    this.checkPublication(current, transition.status)
    this.commit("advanced", { id, ...transition, ...extra })
    let next = this.rec(id)
    const gate = next.flow[next.run.pos]
    if (next.run.phase === "awaiting_approval" && next.run.pending?.gate === true && gate && "gate" in gate && this.policyCloses(next, roleName)) {
      const closed = this.advanceFrom(next, next.run.pos)
      const status = gate.then?.status ?? closed.status
      try { this.checkPublication(next, status) }
      catch (error) {
        if (!(error instanceof BoardError)) throw error
        this.fireHandoffs(next)
        return next
      }
      this.commit("advanced", { id, ...closed, status, by: "policy" })
      next = this.rec(id)
    }
    this.fireHandoffs(next)
    this.publishDecision(next)
    return next
  }

  private advanceFrom(r: BoardRecord, fromPos: number, last?: Submission, reason?: NeedsReason) {
    const pos = fromPos + 1
    const next = r.flow[pos]
    if (!next) return { pos, phase: "done" as Phase, status: r.status === "approved" ? "approved" : "done", last }
    if ("gate" in next) return { pos, phase: "awaiting_approval" as Phase, pending: { gate: true, ...(reason ? { reason } : {}) }, last }
    return { pos, phase: "queued" as Phase, last }
  }
  private requiresOf(e: FlowEntry): string[] {
    return "step" in e ? (e.requires ?? []) : []
  }

  // ---- sweep: leases that ran out go back to the queue ------------------------------------------------------
  sweep(): string[] {
    const t = this.now().getTime()
    const expired: string[] = []
    for (const r of this.state.records.values()) {
      const l = r.run.lease
      if (r.run.phase === "leased" && l && Date.parse(l.expiresAt) <= t) {
        if (this.log.writable && !this.formatRefusal()) this.commit("lease_expired", { id: r.id, session: l.session })
        else {
          this.apply({ type: "lease_expired", data: { id: r.id, session: l.session } } as unknown as BoardEvent)
          r.run.leaseExpired = true
        }
        expired.push(r.id)
      }
    }
    this.retryHandoffs()
    this.spawnRepeats()
    return expired
  }
  releaseOrphanLeases(): string[] {
    if (!this.log.writable || this.formatRefusal()) return []
    let current: BoardEvent | undefined
    const link = new Map<string, BoardEvent | undefined>()
    const ended = new Set(["released", "lease_expired", "lease_released", "advanced", "held", "requeued"])
    for (const e of this.events) {
      if (e.type === "server_started") current = e
      const id = typeof e.data.id === "string" ? e.data.id : undefined
      if (!id) continue
      if (e.type === "claimed") link.set(id, current)
      else if (ended.has(e.type)) link.delete(id)
    }
    const mine = current
    const noted = new Set(this.events.filter((e) => e.type === "lease_release_skipped" && typeof e.data.id === "string").map((e) => String(e.data.id)))
    const released: string[] = []
    for (const r of [...this.state.records.values()].sort((a, b) => a.seq - b.seq)) {
      if (r.run.phase !== "leased" || !r.run.lease) continue
      const known = link.has(r.id)
      const start = link.get(r.id)
      if (!mine || !known || !start) {
        if (!noted.has(r.id)) {
          this.note("lease_release_skipped", { id: boundText(r.id, 64) ?? r.id, reason: "ambiguous" })
          noted.add(r.id)
        }
        continue
      }
      if (start === mine) continue
      const pid = start.data.pid
      const rawStart = typeof start.data.lock_start === "string" ? start.data.lock_start : typeof start.data.start === "string" ? start.data.start : undefined
      if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && rawStart && processAlive(pid)) {
        const observed = processStart(pid)
        if (observed && sameProcessStart(rawStart, observed)) continue
      }
      const session = boundText(r.run.lease.session, 200)
      if (!session) continue
      const startText = rawStart ? boundText(rawStart, 80) : undefined
      const previous = typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && startText ? { pid, start: startText } : undefined
      this.commit("lease_released", { id: r.id, reason: "server_restart", session, ...(previous ? { previous } : {}) })
      released.push(r.id)
    }
    return released
  }
  /** An audit line that changes no record. */
  note(type: string, data: Record<string, unknown>) {
    return this.commit(type, data)
  }

  /** Extra fields merged into each commit while `fn` runs. Data keys win. */
  runStamped<T>(stamp: Record<string, unknown>, fn: () => T): T {
    const prev = this.stamp
    this.stamp = { ...prev, ...stamp }
    let sync = true
    try {
      const value = fn()
      const promise = value as Promise<unknown> | undefined
      if (promise && typeof promise.then === "function") {
        sync = false
        return promise.finally(() => { this.stamp = prev }) as T
      }
      return value
    } finally {
      if (sync) this.stamp = prev
    }
  }

  private stamp?: Record<string, unknown>
  /** Any board call by the lease holder renews its lease (HBoard: "touch the board"). */
  private touch(session: string) {
    const id = this.state.sessions.get(session)
    if (!id) return
    const r = this.state.records.get(id)!
    if (r.run.lease) r.run.lease = { ...r.run.lease, expiresAt: new Date(this.now().getTime() + this.config.leaseMinutes * 60_000).toISOString() }
  }

  // ---- operations -------------------------------------------------------------------------------------------
  private prepareFile(input: FileInput, actorRole?: string) {
    if (!Object.hasOwn(PREFIX, input.kind))
      throw new BoardError("unknown_kind", `Unknown kind ${input.kind}.`, `Use ${KINDS.join(", ")}.`)
    if (actorRole && actorRole !== "owner") {
      if (!this.role(actorRole).writes.includes(input.kind))
        throw new BoardError("role_cannot_write", `Role ${actorRole} may not file ${input.kind}.`, "Ask a role that writes this kind, or ask the owner (/file in the owner agent).")
    }
    const wf = selectWorkflow(this.config, input)
    const domain = filingDomain(this.config, input.domain)
    if (input.repeat !== undefined && actorRole && actorRole !== "owner")
      throw new BoardError("repeat_owner_only", "Only the owner can set a repeat.", "Ask the owner to file the series.")
    const repeat = input.repeat === undefined ? undefined : this.checkedRepeat(input.repeat, input.kind, wf.name)
    const fields = input.fields === undefined ? {} : checkedFields(input.fields, input.title, (recordId) => this.state.records.has(recordId))
    const cites = input.cites ?? []
    for (const id of cites) this.rec(id)
    const refs = input.refs === undefined ? undefined : (() => {
      if (!Array.isArray(input.refs) || !input.refs.every((id) => typeof id === "string" && id))
        throw new BoardError("invalid_refs", "refs must be a list of record ids.")
      for (const id of input.refs) {
        if (!this.state.records.has(id)) throw new BoardError("ref_missing", `No ref target ${id}.`, "File the source record first, or drop the ref.")
      }
      return [...input.refs]
    })()
    const body = (input.body === undefined || input.body.trim() === "") && wf.template ? wf.template : input.body
    const prepared = {
      kind: input.kind, title: input.title, body, workflow: wf.name,
      ...(domain ? { domain: domain.name } : {}), flow: wf.flow, cites,
      ...(refs && refs.length ? { refs } : {}), fields, links: [] as Link[],
      ...(repeat ? { repeat } : {}),
    }
    this.refuseCheckMismatch(prepared)
    return prepared
  }

  /** First tests_pass step only. A missing step or check does not fall forward. */
  private roleCheckOf(flow: FlowEntry[]): string | undefined {
    const step = flow.find((entry) => "step" in entry && entry.requires?.includes("tests_pass"))
    if (!step || !("step" in step)) return undefined
    return this.config.roles[step.step.split(".")[0]!]?.check || undefined
  }

  /** Same-domain task workflow: coding-task if present, otherwise the first by name. No second workflow. */
  private specTaskFlow(domain: string | undefined): FlowEntry[] | undefined {
    const name = domain ?? this.ownerOfKind("spec_row")
    const listed = name ? this.config.domains[name]?.workflows : undefined
    if (!listed) return undefined
    const eligible = listed.flatMap((workflowName) => {
      const workflow = this.config.workflows[workflowName]
      return workflow && workflow.applies_to.split(",").some((kind) => kind.trim() === "task") ? [workflow] : []
    })
    if (!eligible.length) return undefined
    const selected = eligible.find((workflow) => workflow.name === "coding-task")
      ?? [...eligible].sort((a, b) => a.name < b.name ? -1 : 1)[0]!
    return selected.flow
  }

  private refuseCheckMismatch(record: { kind: string; body?: string; fields: Record<string, unknown>; flow: FlowEntry[]; domain?: string }) {
    if (record.kind !== "task" && record.kind !== "spec_row") return
    const flow = record.kind === "task" ? record.flow : this.specTaskFlow(record.domain)
    const texts = [record.body ?? "", ...acceptanceText(record.fields.acceptance)]
    const error = acceptanceCheckRefusal(texts, flow ? this.roleCheckOf(flow) : undefined)
    if (error) throw new BoardError(error.code, error.message, error.next)
  }

  ownerOfKind(kind: string): string | undefined {
    for (const domain of Object.values(this.config.domains)) {
      if ((domain.owns ?? []).includes(kind)) return canonicalDomain(domain.name)
    }
    return undefined
  }

  private hasRef(kind: string, sourceId: string): boolean {
    for (const record of this.state.records.values()) {
      if (record.kind === kind && record.refs?.includes(sourceId)) return true
    }
    return false
  }

  private handoffsBusy = false

  private fireHandoffs(source: BoardRecord) {
    if (source.status !== "approved" && source.status !== "done") return
    for (const domain of Object.values(this.config.domains)) {
      for (const handoff of domain.handoffs ?? []) {
        if (handoff.kind !== source.kind) continue
        const triggerOk = handoff.on === "done" ? source.status === "done" : source.status === "approved" || source.status === "done"
        if (!triggerOk) continue
        const domainName = this.ownerOfKind(handoff.to)
        if (!domainName) continue
        if (this.hasRef(handoff.to, source.id)) continue
        this.handoffsBusy = true
        try {
          const fields: Record<string, unknown> = {}
          for (const [key, value] of Object.entries(source.fields)) {
            if (key === "tags" || key === "evidence" || key === "usage" || key === "branch" || key === "owner_role" || key === "schema" || key === "blockers" || key === "cost" || key === "tokens") continue
            fields[key] = value
          }
          const sections = [`From ${source.id} (${source.kind}): ${source.title}`]
          if (source.body) sections.push(source.body)
          const acceptance = acceptanceText(fields.acceptance)
          if (acceptance.length) sections.push(`Acceptance criteria:\n${acceptance.join("\n")}`)
          this.file({ kind: handoff.to, title: source.title, body: sections.join("\n\n"), fields, refs: [source.id], domain: domainName }, undefined, { handoff: { from: source.id } })
        } catch { /* pending via pendingHandoffs(); retried on sweep/open */ }
        finally { this.handoffsBusy = false }
      }
    }
  }

  /** Approved/done sources whose downstream handoff target is missing. */
  pendingHandoffs(): { id: string; to: string }[] {
    const out: { id: string; to: string }[] = []
    for (const source of this.state.records.values()) {
      if (source.status !== "approved" && source.status !== "done") continue
      for (const domain of Object.values(this.config.domains)) {
        for (const handoff of domain.handoffs ?? []) {
          if (handoff.kind !== source.kind) continue
          const triggerOk = handoff.on === "done" ? source.status === "done" : source.status === "approved" || source.status === "done"
          if (!triggerOk) continue
          if (!this.ownerOfKind(handoff.to)) continue
          if (this.hasRef(handoff.to, source.id)) continue
          out.push({ id: source.id, to: handoff.to })
        }
      }
    }
    return out
  }

  private retryHandoffs() {
    if (!this.log.writable || this.handoffsBusy || this.formatRefusal()) return
    for (const record of [...this.state.records.values()]) this.fireHandoffs(record)
  }

  fileSignal(input: { source: string; signature: string; title: string; body?: string; fields?: Fields }): { id: string; deduplicated?: true } {
    const domain = this.ownerOfKind("incident")
    if (!domain) throw new BoardError("signal_no_incident_owner", "No installed domain owns incident.", "openboard domain install ops")
    const { source, title, body } = input
    const signature = `${source}/${input.signature}`
    const open = this.records().find((r) => r.kind === "incident" && r.run.phase !== "done" && r.run.phase !== "failed" && r.fields.signature === signature)
    if (open) return { id: open.id, deduplicated: true }
    const record = this.file({
      kind: "incident", domain, title, body, fields: { ...input.fields, signature, source },
    }, undefined, { signal: { source, signature: source === "runner" ? signature : input.signature } })
    return { id: record.id }
  }

  private runnerOpen(session: string): boolean {
    let open = false
    for (const event of this.events) {
      if (event.type === "runner_started" && event.data.session === session) open = true
      else if (event.type === "runner_stopped" && event.data.session === session) open = false
    }
    return open
  }

  private refuseForeignChild(input: FileInput, session?: string) {
    if (!session) return
    const targets = new Set<string>()
    for (const id of [...(input.refs ?? []), ...(input.cites ?? []), ...(input.dependsOn ?? [])]) if (id) targets.add(id)
    for (const item of input.links ?? []) if (isObject(item) && "target" in item && typeof item.target === "string" && item.target) targets.add(item.target)
    for (const id of targets) {
      const record = this.state.records.get(id)
      const lease = record?.run.lease
      if (!record || record.run.phase !== "leased" || !lease || lease.session === session) continue
      const linked = (input.refs ?? []).includes(id) || (input.dependsOn ?? []).includes(id)
        || (input.links ?? []).some((item) => isObject(item) && "target" in item && item.target === id)
      const entry = record.flow[record.run.pos]
      const step = entry && "step" in entry ? entry.step : undefined
      const split = input.kind === "task" && step === "planner.split_tasks" && (input.cites ?? []).includes(id)
      if (!linked && !split) continue
      throw new BoardError("lease_required", `${id} is leased by ${lease.role}. File its children from that session.`, `Use the ${lease.role} session that holds ${id}.`)
    }
  }

  file(input: FileInput, actorRole?: string, metadata?: { handoff: { from: string } } | { signal: { source: string; signature: string } } | { repeat: { from: string } }, session?: string): BoardRecord {
    this.refuseForeignChild(input, session)
    const parent = this.prepareFile(input, actorRole)
    if (input.links !== undefined && !Array.isArray(input.links)) throw invalidLink()
    const inputs = [...(input.links ?? []), ...(input.dependsOn ?? []).map((target) => ({ type: "depends_on", target }))]
    if (inputs.length > 30 || inputs.filter((item) => isObject(item) && hasNew(item)).length > 10)
      throw new BoardError("too_large", "A record can be filed with up to 30 links and 10 new linked records.", parent.kind === "task" ? "Call board_file again with the remaining tasks, each citing the spec; do not redraft the spec." : "File linked records separately.")
    const allowed = actorRole ? this.config.roles[actorRole]?.max_children : undefined
    const created = inputs.filter((item) => isObject(item) && hasNew(item)).length
    if (allowed !== undefined && created > allowed)
      throw new BoardError("too_many_children", `${actorRole} may create ${allowed} new linked record(s) per call; this call creates ${created}.`, `File only the record that was asked for. The owner raises roles.${actorRole}.max_children to allow more.`)
    const caps = actorRole ? this.config.roles[actorRole]?.children : undefined
    if (caps && actorRole) {
      const tally = new Map<string, number>()
      for (const item of inputs) {
        if (!isObject(item) || !hasNew(item)) continue
        const child = item.new
        const kind = isObject(child) && typeof child.kind === "string" ? child.kind : parent.kind
        tally.set(kind, (tally.get(kind) ?? 0) + 1)
      }
      for (const [kind, count] of tally) {
        const cap = caps[kind]
        if (cap !== undefined && count > cap)
          throw new BoardError("too_many_children", `${actorRole} may create ${cap} new linked ${kind} record(s) per call; this call creates ${count}.`, kind === "spec_row" ? "Keep tests inside the same spec." : `File only the record that was asked for. The owner raises roles.${actorRole}.children.${kind} to allow more.`)
      }
      if (caps[parent.kind] === 0 && this.holdsKind(actorRole, parent.kind))
        throw new BoardError("too_many_children", `${actorRole} may not file another ${parent.kind} while one is open.`, parent.kind === "spec_row" ? "Keep tests inside the same spec." : `File only the record that was asked for. The owner raises roles.${actorRole}.children.${parent.kind} to allow more.`)
    }
    const counts = new Map<string, number>()
    for (const r of this.state.records.values()) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1)
    const nextId = (kind: string) => {
      const n = (counts.get(kind) ?? 0) + 1
      counts.set(kind, n)
      return `${PREFIX[kind as typeof KINDS[number]]}-${n}`
    }
    const children: (ReturnType<Board["prepareFile"]> & { id: string })[] = []
    const indexed = <T>(index: number, validate: () => T): T => {
      try {
        return validate()
      } catch (e) {
        if (e instanceof BoardError) throw new BoardError(e.code, `links[${index}]: ${e.message}`, e.next)
        throw e
      }
    }
    const preparedLinks = inputs.map((item, index) => indexed(index, () => {
      if (!isObject(item) || !Object.hasOwn(item, "type") || Object.hasOwn(item, "target") === Object.hasOwn(item, "new")) throw invalidLink()
      const type = linkType(item.type)
      if (!("new" in item)) {
        if (item.target == null) throw invalidLink()
        return { link: { type, target: String(item.target).trim() }, created: false }
      }
      const child = item.new
      if ((type !== "depends_on" && type !== "related_to") || !isObject(child) || typeof child.title !== "string" || !child.title.trim()
        || (child.kind !== undefined && typeof child.kind !== "string")
        || (child.criterion != null && typeof child.criterion !== "string")) throw invalidLink()
      const prepared = this.prepareFile({ kind: child.kind ?? parent.kind, title: child.title, body: child.criterion ?? child.title }, actorRole)
      const target = nextId(prepared.kind)
      children.push({ ...prepared, id: target })
      return { link: { type, target }, created: true }
    }))
    const id = nextId(parent.kind)
    for (const [index, { link, created }] of preparedLinks.entries()) {
      if (created) continue
      indexed(index, () => {
        this.checkLinkTarget(id, link)
        if (parent.links.some((other) => sameLink(other, link))) throw duplicateLink(id, link)
        this.assertHierarchy(id, link, parent.links, parent.kind, parent.cites, false)
        parent.links.push(link)
      })
    }
    const links = preparedLinks.map(({ link }) => link)
    this.sweep()
    const by: { role: string } | undefined = actorRole ? { role: actorRole } : undefined
    for (const child of children) {
      this.commit("filed", { ...child, ...(by ? { by } : {}) })
      this.stampDomainTag(this.rec(child.id), actorRole, input.domain)
    }
    this.commit("filed", { ...parent, id, links, ...(by || (metadata && "signal" in metadata) ? { by } : {}), ...metadata })
    this.stampDomainTag(this.rec(id), actorRole, input.domain)
    return this.rec(id)
  }

  private stampDomainTag(record: BoardRecord, actorRole: string | undefined, domain: string | undefined) {
    if (record.kind !== "decision") return
    const label = actorRole && actorRole !== "owner"
      ? Object.values(this.config.domains).filter((item) => item.roles && Object.hasOwn(item.roles, actorRole)).map((item) => canonicalDomain(item.name)).sort()[0]
      : domain ? canonicalDomain(domain) : undefined
    if (!label || record.tags.includes(label)) return
    try { this.tag(record.id, { add: [label] }, "owner") } catch { /* an unusable domain id leaves the decision untagged */ }
  }

  private projectDir(): string {
    const board = dirname(dirname(this.log.path))
    return basename(board) === ".board" ? dirname(board) : dirname(dirname(this.log.path))
  }

  private publishDecision(record: BoardRecord) {
    if (record.kind !== "decision" || (record.status !== "approved" && record.status !== "done")) return
    try {
      const names = Object.values(this.config.domains).map((item) => canonicalDomain(item.name))
      const result = publishDecision(this.projectDir(), record, domainTag(record.tags, names), this.now(), this.config.decisions.commit)
      if (result.ok) this.note("decision_recorded", { id: record.id, path: result.path, ...(result.commit ? { commit: result.commit } : {}) })
      else this.note("decision_file_failed", { id: record.id, reason: result.reason, ...(result.path ? { path: result.path } : {}) })
    } catch (error) {
      try { this.note("decision_file_failed", { id: record.id, reason: error instanceof Error ? error.message : String(error) }) } catch { /* the approval already stands */ }
    }
  }

  private checkLinkTarget(id: string, link: Link): BoardRecord {
    if (link.target === id) throw new BoardError("link_self", `${id} cannot link to itself.`, "Choose a different target.")
    const target = this.state.records.get(link.target)
    if (!target) throw new BoardError("link_target_missing", `No link target ${link.target}.`, "Use board_list to find an existing target.")
    return target
  }

  private changeLink(id: string, input: { type: string; target: string }, actorRole: string | undefined, remove: boolean, replace = false): BoardRecord {
    const r = this.rec(id)
    if (!isObject(input) || !Object.hasOwn(input, "type") || input.target == null || Object.hasOwn(input, "new")) throw invalidLink()
    const link = { type: linkType(input.type), target: String(input.target).trim() }
    if (!remove) this.checkLinkTarget(id, link)
    if (actorRole !== undefined && actorRole !== "owner" && !this.config.roles[actorRole]?.writes.includes(r.kind)) {
      const writers = Object.entries(this.config.roles).filter(([, role]) => role.writes.includes(r.kind)).map(([name]) => name)
      const next = writers.length ? `Ask the owner or a role that writes ${r.kind}: ${writers.join(", ")}.` : `Only the owner can change links from ${r.kind} records.`
      throw new BoardError("link_not_permitted", `Role ${actorRole} may not change links from ${id} (${r.kind}).`, next)
    }
    const present = r.links.some((other) => sameLink(other, link))
    if (remove) {
      if (!present) throw new BoardError("link_not_found", `${id} has no ${link.type} link to ${link.target}.`, "Use board_get to find the stored outgoing link.")
      this.commit("unlinked", { id, link, links: r.links.filter((other) => !sameLink(other, link)) })
    } else {
      if (present || (link.type === "related_to" && published(r) && this.hasReverse(id, link)))
        throw duplicateLink(id, link)
      this.assertHierarchy(id, link, r.links, r.kind, r.cites, replace)
      if (replace && link.type === "part_of") {
        for (const old of [...r.links]) {
          if (old.type !== "part_of") continue
          this.commit("unlinked", { id, link: old, links: r.links.filter((other) => !sameLink(other, old)) })
        }
      }
      this.commit("linked", { id, link, links: [...r.links, link] })
    }
    return r
  }

  link(id: string, link: { type: string; target: string }, actorRole?: string, opts?: { replace?: boolean }): BoardRecord {
    return this.changeLink(id, link, actorRole, false, opts?.replace === true)
  }

  unlink(id: string, link: { type: string; target: string }, actorRole?: string): BoardRecord {
    return this.changeLink(id, link, actorRole, true)
  }

  private assertHierarchy(id: string, link: Link, links: Link[], kind: string, cites: string[], replace: boolean) {
    if (link.type === "part_of") {
      const parents = links.filter((other) => other.type === "part_of" && other.target !== link.target)
      if (parents.length && !replace)
        throw new BoardError("parent_exists", `${id} already has a parent ${parents[0]!.target}.`, "Unlink that parent first, or pass replace to change it.")
      if (reaches([link.target], id, (targetId) => this.state.records.get(targetId), "part_of"))
        throw new BoardError("hierarchy_cycle", `Linking ${id} under ${link.target} would make a cycle.`, "Choose a different parent, or remove a part_of link in the cycle.")
    }
    if (link.type === "depends_on" && reaches([link.target], id, (targetId) => this.state.records.get(targetId), "depends_on"))
      throw new BoardError("dependency_cycle", `${link.target} already depends on ${id}.`, "Choose a different dependency or remove a link in the cycle.")
    const base = replace && link.type === "part_of" ? links.filter((other) => other.type !== "part_of") : links
    const next = link.type === "part_of" ? [...base, link] : base
    const get = (targetId: string) => targetId === id ? { id, kind, links: next, cites } : this.state.records.get(targetId)
    const conflict = (left: string, right: string) => left !== right && sharesHierarchy(left, right, get)
    if (link.type === "depends_on" && conflict(id, link.target))
      throw new BoardError("hierarchy_block_conflict", `${id} cannot depend on ${link.target} because one is under the other.`, "Remove the parent link, or choose a record outside that hierarchy.")
    if (link.type !== "part_of") return
    if (next.some((other) => other.type === "depends_on" && conflict(id, other.target)))
      throw new BoardError("hierarchy_block_conflict", `${id} cannot sit under ${link.target} while a dependency stays inside that hierarchy.`, "Remove the dependency, or choose a parent outside it.")
    for (const other of this.state.records.values()) {
      if (other.id === id) continue
      if (other.links.some((item) => item.type === "depends_on" && item.target === id) && conflict(other.id, id))
        throw new BoardError("hierarchy_block_conflict", `${other.id} depends on ${id}, and that link would sit inside the hierarchy.`, "Remove the dependency, or choose a parent outside it.")
    }
  }

  private hasReverse(id: string, link: Link): boolean {
    return this.state.records.get(link.target)?.links.some((other) => other.type === "related_to" && other.target === id) ?? false
  }

  private checkPublication(r: BoardRecord, status?: string) {
    if (status !== "approved" && status !== "done") return
    for (const link of r.links) {
      if (link.type === "related_to" && published(this.state.records.get(link.target)) && this.hasReverse(r.id, link))
        throw duplicateLink(r.id, link)
    }
  }

  linksOf(id: string) {
    const result = this.rec(id).links.map(({ type, target }) => {
      const other = this.state.records.get(target)
      return { type: type as Link["type"] | "blocks" | "duplicated_by", target, direction: "out" as "out" | "in", title: other?.title, status: other?.status }
    })
    for (const other of this.state.records.values()) {
      for (const link of other.links) {
        if (link.target === id) {
          const type = link.type === "depends_on" ? "blocks" : link.type === "duplicates" ? "duplicated_by" : link.type
          result.push({ type, target: other.id, direction: "in", title: other.title, status: other.status })
        }
      }
    }
    return result
  }

  blockedBy(id: string): string[] {
    return dependencies(this.rec(id)).filter((target) => !published(this.state.records.get(target)))
  }

  tag(id: string, change: { add?: string[]; remove?: string[] }, by?: string): BoardRecord {
    if (by !== "owner") throw new BoardError("owner_only", "Only the owner can change tags.", "Use board_request_approval or ask the owner.")
    const r = this.rec(id)
    const tags = new Set(r.tags)
    for (const label of change.remove ?? []) tags.delete(normalizeTag(label))
    for (const label of change.add ?? []) tags.add(normalizeTag(label))
    if (tags.size > 12) throw new BoardError("too_many_tags", `${id} can have at most 12 tags.`, "Remove tags or add fewer labels.")
    this.commit("tagged", { id, tags: [...tags].sort() })
    return r
  }

  private guardRefusal(record: BoardRecord, entry: FlowEntry, at: "claim" | "submit", check?: string, evidence?: unknown, role?: string): Refusal | null {
    return guardAt(at, record, entry, {
      get: (id) => this.state.records.get(id), all: () => this.state.records.values(), check, evidence, now: this.now(), role,
      filedBy: (id) => this.history(id).entries.find((entry) => entry.event === "filed")?.by?.role,
    })
  }

  private *claimable(roleName: string): IterableIterator<BoardRecord> {
    for (const r of [...this.state.records.values()].sort((a, b) => a.seq - b.seq)) {
      const e = this.entry(r)
      if (r.run.phase !== "queued" || !e || roleOfEntry(e) !== roleName) continue
      if (r.repeat) continue
      if (r.links.some((link) => link.type === "duplicates")) continue
      if ((r.kind === "task" && this.blockedBy(r.id).length) || this.guardRefusal(r, e, "claim")) continue
      yield r
    }
  }

  eligible(roleName: string, opts?: { readonly?: boolean }): BoardRecord[] {
    if (!opts?.readonly) this.sweep()
    return [...this.claimable(roleName)]
  }

  /** The next eligible record for a role, in filing order. */
  claim(roleName: string, who: Actor, prefer?: string): { record: BoardRecord; verifies: boolean; resumed_from?: { session: string; steps: number; summary?: string }; handoff?: { id: string; session: string; role: string; text: string; at: string } } | { none: true } {
    this.sweep()
    this.touch(who.session)
    this.role(roleName)
    if (this.state.sessions.has(who.session))
      throw new BoardError("already_leased", `Session already holds ${this.state.sessions.get(who.session)}.`, "Submit, verify or release it first.")
    const triggers = this.config.runner.triggers.length && this.runnerOpen(who.session) ? this.config.runner.triggers : []
    const waiting = claimOrder(this, roleName, triggers, { readonly: true })
    const wanted = who.card ?? prefer
    const r = who.card && prefer && prefer !== who.card
      ? undefined
      : wanted ? waiting.find((record) => record.id === wanted) : waiting[0]
    if (!r) return { none: true }
    const lease: Lease = {
      session: who.session, role: roleName, agent: who.agent, model: who.model, family: familyOf(who.model, this.config.families),
      expiresAt: new Date(this.now().getTime() + this.config.leaseMinutes * 60_000).toISOString(),
    }
    const saved = this.state.runner.resume[r.id]
    const note = saved && (typeof saved.summary === "string" ? { ...saved, summary: sanitizeProviderText(saved.summary, 500) } : saved)
    const step = this.entry(r)
    this.commit("claimed", { id: r.id, lease, ...(step && "step" in step ? { step: step.step } : {}), ...(note ? { resumed_from: note } : {}) })
    const handoff = this.latestHandoff(r.id)
    return { record: this.rec(r.id), verifies: this.isVerifyStage(r), ...(note ? { resumed_from: note } : {}), ...(handoff ? { handoff } : {}) }
  }

  latestHandoff(id: string): { id: string; session: string; role: string; text: string; at: string } | undefined {
    let found: { id: string; session: string; role: string; text: string; at: string } | undefined
    for (const event of this.events) {
      if (event.type !== "handoff" || event.data.id !== id || typeof event.data.text !== "string") continue
      found = {
        id, session: String(event.data.session ?? ""), role: String(event.data.role ?? ""),
        text: event.data.text, at: typeof event.data.at === "string" ? event.data.at : event.ts,
      }
    }
    return found
  }

  private handoffText(value: unknown): string | undefined {
    if (value === undefined) return
    if (typeof value !== "string") throw new BoardError("invalid_handoff", "handoff must be text.", "Pass markdown text.")
    if (value.length > Board.HANDOFF_MAX)
      throw new BoardError("too_large", `A handoff is at most ${Board.HANDOFF_MAX} characters.`, `Shorten the handoff to ${Board.HANDOFF_MAX} characters or fewer.`)
    return value
  }

  recordHandoff(session: string, id: string, text: string, role: string) {
    const kept = this.handoffText(text)
    if (!kept) return
    this.rec(id)
    this.commit("handoff", { id, session, role, text: kept, at: this.now().toISOString() })
  }

  private repoPaths(value: unknown): string[] | undefined {
    if (value === undefined) return
    if (!Array.isArray(value) || value.length > 40)
      throw new BoardError("schema_invalid", "files_changed must be a list of at most 40 repo-relative paths.", "Pass paths like src/index.js.")
    return value.map((item, index) => {
      const bad = typeof item !== "string" || !item || item.length > 240 || item.startsWith("/") || item.includes("\\") || item.split("/").some((part) => part === "" || part === "..")
      if (bad) throw new BoardError("schema_invalid", `files_changed[${index}] must be a repo-relative path.`, "Use a path inside the repository, such as src/index.js.")
      return item
    })
  }

  submit(session: string, id: string, input: { commit?: string; evidence?: unknown; summary?: string; fields?: Fields; needs?: unknown; files_changed?: unknown; handoff?: unknown }): BoardRecord {
    this.sweep()
    this.touch(session)
    const handoff = this.handoffText(input.handoff)
    const files = this.repoPaths(input.files_changed)
    const r = this.rec(id)
    const l = this.holder(r, session)
    if (this.isVerifyStage(r)) throw new BoardError("wrong_tool", `${id} is at a verification stage.`, "Use board_verify with accept, reject or blocked.")
    const e = this.entry(r)!
    const parsed = input.fields === undefined ? undefined : checkedFields(input.fields, id, (recordId) => this.state.records.has(recordId))
    const roleClass = this.config.roles[l.role]?.class
    const sentAcceptance = input.fields !== undefined && Object.hasOwn(input.fields, "acceptance")
    if (sentAcceptance && (roleClass === "executor" || roleClass === "validator"))
      throw new BoardError("acceptance_frozen", "Acceptance criteria are frozen once a task is claimed.", "Hold the card and note the needed change; the planner or the owner changes acceptance and the card goes back to the queue.")
    if (parsed && r.kind === "task" && sentAcceptance && JSON.stringify(r.fields.acceptance) !== JSON.stringify(parsed.acceptance))
      throw new BoardError("acceptance_frozen", `${id} acceptance is frozen at claim.`, "Leave acceptance out of submit. Set it when the task is filed, before anyone claims it.")
    const fields = parsed === undefined ? undefined : { ...r.fields, ...parsed }
    const submitted = fields ? { ...r, fields } : r
    this.refuseCheckMismatch(submitted)
    const error = this.guardRefusal(submitted, e, "submit", this.config.roles[l.role]?.check, input.evidence, l.role)
    if (error) throw new BoardError(error.code, error.message, error.next)
    const last: Submission = { commit: input.commit, evidence: input.evidence, summary: input.summary, ...(files ? { files_changed: files } : {}), session, role: l.role, model: l.model, family: l.family }
    const transition = this.advanceFrom(r, r.run.pos, last, checkedNeedsReason(input.needs, (recordId) => this.state.records.has(recordId)))
    const landed = this.land(id, l.role, transition, fields && { fields })
    if (handoff) this.recordHandoff(session, id, handoff, l.role)
    return landed
  }

  /** Stop without finishing. The card can be claimed again. An optional handoff is what the next session reads first. */
  hold(session: string, id: string, handoff?: unknown): BoardRecord {
    this.sweep()
    const text = this.handoffText(handoff)
    const r = this.rec(id)
    const lease = this.holder(r, session)
    if (text) this.recordHandoff(session, id, text, lease.role)
    this.commit("released", { id, session })
    return this.rec(id)
  }

  logDecision(session: string, id: string, text: unknown) {
    const lease = this.holder(this.rec(id), session)
    if (typeof text !== "string" || !text.trim() || text.length > Board.DECISION_NOTE_MAX)
      throw new BoardError("too_large", `A decision is at most ${Board.DECISION_NOTE_MAX} characters.`, `Shorten the text to ${Board.DECISION_NOTE_MAX} characters or fewer.`)
    this.commit("decision_logged", { id, text, role: lease.role, session })
    return this.rec(id)
  }

  block(session: string, id: string, kind: unknown, cause: unknown) {
    const lease = this.holder(this.rec(id), session)
    const kinds = ["conflict", "dependency", "question", "environment", "other"]
    if (typeof kind !== "string" || !kinds.includes(kind))
      throw new BoardError("schema_invalid", `kind must be ${kinds.join(", ").replace(/, ([^,]*)$/, " or $1")}.`, "Pass conflict, dependency, question, environment or other.")
    if (typeof cause !== "string" || !cause.trim() || cause.length > Board.SUMMARY_MAX)
      throw new BoardError("too_large", `A block cause is at most ${Board.SUMMARY_MAX} characters.`, `Shorten the cause to ${Board.SUMMARY_MAX} characters or fewer.`)
    this.commit("block", { id, kind, cause, role: lease.role, session })
    return this.rec(id)
  }

  unblock(session: string, id: string, note?: unknown) {
    const lease = this.holder(this.rec(id), session)
    if (note !== undefined && (typeof note !== "string" || note.length > Board.SUMMARY_MAX))
      throw new BoardError("too_large", `An unblock note is at most ${Board.SUMMARY_MAX} characters.`, `Shorten the note to ${Board.SUMMARY_MAX} characters or fewer.`)
    this.commit("unblock", { id, ...(typeof note === "string" && note ? { note } : {}), role: lease.role, session })
    return this.rec(id)
  }

  verify(session: string, id: string, v: { verdict: "accept" | "reject" | "blocked"; reason?: string; needs?: unknown; minors?: number; criteria?: unknown; rule?: unknown }): BoardRecord {
    this.sweep()
    this.touch(session)
    const r = this.rec(id)
    const l = this.holder(r, session)
    if (!this.isVerifyStage(r)) throw new BoardError("wrong_tool", `${id} is not at a verification stage.`, "Use board_submit.")
    if (v.rule !== undefined && v.verdict !== "reject")
      throw new BoardError("schema_invalid", "A rule id is only for reject.", "Omit rule, or reject with the failing clause.")
    const rule = v.verdict === "reject" ? checkedRule(v.rule, this.config.rules) : undefined
    const criteria = checkedCriteria(v.criteria)
    if (v.verdict === "accept" && criteria?.some((item) => item.state === "fail"))
      throw new BoardError("criteria_failed", "An accept cannot record a failed acceptance item.", "Use reject, and set that item to fail.")
    const e = this.entry(r) as Extract<FlowEntry, { step: string }>
    const needs = checkedNeedsReason(v.needs, (recordId) => this.state.records.has(recordId))
    const pending = needs ? { gate: false, reason: needs } : undefined
    if (v.minors !== undefined && !isCount(v.minors))
      throw new BoardError("schema_invalid", "minors must be a non-negative integer.")
    const verdict = {
      by: l.role, result: { accept: "approved", reject: "changes", blocked: "blocked" }[v.verdict],
      ...(v.minors === undefined ? {} : { minors: v.minors }),
    }
    const acceptance = criteria === undefined ? undefined : acceptanceWithStates(r.fields.acceptance, criteria)
    const fields = {
      ...r.fields,
      ...(acceptance === undefined ? {} : { acceptance }),
      evidence: { ...(isObject(r.fields.evidence) ? r.fields.evidence : {}), verdict },
    }
    if (v.verdict === "blocked") {
      this.commit("held", { id, phase: "held", reason: `blocked: ${v.reason ?? ""}`, pending, fields })
      return this.rec(id)
    }
    if (v.verdict === "accept") {
      if (r.run.last && r.run.last.family === l.family)
        throw new BoardError("same_family", `The work was produced by the ${l.family} family; its verifier must be a different family.`, "Reject or release; another family must accept.")
      if (r.run.last && r.run.last.session === session) throw new BoardError("self_verify", "A session cannot verify its own work.", "Release the record.")
      const transition = this.advanceFrom(r, r.run.pos, undefined, needs)
      return this.land(id, l.role, transition, { fields })
    }
    // reject
    if (!v.reason) throw new BoardError("reason_required", "A reject needs a reason quoting the failing clause.", "Add reason.")
    const loops = r.run.loops + 1
    const max = e.max_loops ?? 3
    if (loops >= max) {
      if ((e.on_exhausted ?? "human") === "fail") this.commit("held", { id, phase: "failed", status: "failed", loops, reason: `loop_exhausted: ${v.reason}`, ...(rule ? { rule } : {}), fields })
      else this.commit("held", { id, phase: "held", loops, reason: `loop_exhausted: ${v.reason}`, ...(rule ? { rule } : {}), pending, fields })
      return this.rec(id)
    }
    const target = e.on_reject ? r.flow.findIndex((x) => "step" in x && x.step === e.on_reject) : r.run.pos - 1
    if (target < 0) throw new BoardError("bad_workflow", `on_reject target ${e.on_reject} not found.`)
    this.commit("advanced", { id, pos: target, phase: "queued", loops, reason: v.reason, ...(rule ? { rule } : {}), fields })
    return this.rec(id)
  }

  /** The holder asks for a person's decision and stops. The lease is dropped; the person decides with decide(). */
  requestApproval(session: string, id: string, summary?: string, structured?: unknown): BoardRecord {
    this.sweep()
    this.touch(session)
    const r = this.rec(id)
    this.holder(r, session)
    const reason = checkedNeedsReason(structured, (recordId) => this.state.records.has(recordId))
    if (typeof summary !== "string" && !reason) throw new BoardError("invalid_reason", "Pass a summary or a structured reason.")
    this.commit("held", { id, phase: "awaiting_approval", pending: {
      gate: false, summary: summary ?? reason?.summary, ...(reason ? { reason } : {}),
    } })
    return this.rec(id)
  }

  release(session: string, id: string) {
    this.sweep()
    const r = this.rec(id)
    this.holder(r, session)
    this.commit("released", { id, session })
  }

  /** Owner only. The plugin exposes this to the owner agent and the UI, never to the work agents (see .opencode/agents). */
  decide(id: string, decision: "approve" | "reject", note?: string, choice = false): BoardRecord {
    this.sweep()
    const r = this.rec(id)
    if (!r.run.pending || (r.run.phase !== "awaiting_approval" && !(choice && r.run.phase === "held" && r.run.pending.reason)))
      throw new BoardError("not_awaiting_approval", `${id} is not waiting for a decision.`)
    if (decision === "reject") {
      const kept = decisionNote(note)
      this.commit("held", { id, phase: "held", reason: `rejected: ${kept ?? ""}` })
      return this.rec(id)
    }
    const kept = decisionNote(note)
    if (!r.run.pending.gate) {
      this.commit("advanced", { id, phase: "queued", ...(r.run.reason?.startsWith("loop_exhausted") ? { loops: 0 } : {}), ...(kept ? { note: kept } : {}) }) // approved mid-step: a worker may claim it again
      return this.rec(id)
    }
    const g = this.entry(r) as Extract<FlowEntry, { gate: string }>
    const t = this.advanceFrom(r, r.run.pos)
    const status = g.then?.status ?? t.status
    this.checkPublication(r, status)
    this.commit("advanced", { id, ...t, status, ...(kept ? { note: kept } : {}) })
    const next = this.rec(id)
    this.fireHandoffs(next)
    this.publishDecision(next)
    return next
  }

  /** Owner only. Send a held record, or a mid-step approval, back to the same step. */
  requeue(id: string, note?: string): BoardRecord {
    this.sweep()
    const r = this.rec(id)
    const gate = r.run.phase === "awaiting_approval" && r.run.pending?.gate === true
    const ok = r.run.phase === "held" || (r.run.phase === "awaiting_approval" && !gate)
    if (!ok)
      throw new BoardError("not_requeueable", `${id} cannot be requeued.`, gate ? "Decide it with /approve." : "Only a held record, or one waiting without a gate, can be sent back.")
    if (typeof note === "string" && note.length > Board.NOTE_MAX)
      throw new BoardError("too_large", `A requeue note is at most ${Board.NOTE_MAX} characters.`, "Shorten the note.")
    const text = typeof note === "string" && note.length > 0 ? note : undefined
    const resume = text ? { session: "owner", steps: 0, summary: `the owner sent this back: ${text}` } : undefined
    this.commit("requeued", {
      id, ...(r.run.reason?.startsWith("loop_exhausted") ? { loops: 0 } : {}),
      ...(text ? { note: text } : {}), ...(resume ? { resume } : {}),
    })
    return this.rec(id)
  }

  private checkedRepeat(value: unknown, kind: string, workflow: string): Repeat {
    let repeat: Repeat
    try { repeat = parseRepeat(value) } catch (error) {
      if (error instanceof RepeatError) throw new BoardError(error.code, error.message, error.next)
      throw error
    }
    const runWorkflow = repeat.run_workflow ?? (kind === "task" ? workflow : undefined)
    if (!runWorkflow)
      throw new BoardError("run_workflow_required", "A series that is not a task needs a run workflow.", "Pass a workflow that applies to task, for example chore.")
    if (repeat.run_workflow) selectWorkflow(this.config, { kind: "task", workflow: repeat.run_workflow })
    return repeat
  }

  private filedAtOf(id: string): string {
    return this.events.find((event) => event.type === "filed" && event.data.id === id)?.ts ?? this.now().toISOString()
  }

  private seriesRuns(id: string): RepeatRun[] {
    const usage = recordUsage(this.events)
    return runsBySeries(this.events, (runId) => {
      const record = this.state.records.get(runId)
      if (!record) return
      const spent = usage.get(runId)
      return { status: record.status, phase: record.run.phase, column: "", sessions: spent?.sessions ?? 0, ...(spent?.cost_usd === undefined ? {} : { cost_usd: spent.cost_usd }) }
    }).get(id) ?? []
  }

  private resumedAt(id: string): string | undefined {
    let paused = false
    let at: string | undefined
    for (const event of this.events) {
      if (event.type === "filed" && event.data.id === id && isSchedule(event.data.repeat)) paused = !!event.data.repeat.paused
      if (event.type !== "repeat_set" || event.data.id !== id || !isSchedule(event.data.repeat)) continue
      const next = !!event.data.repeat.paused
      if (paused && !next) at = event.ts
      paused = next
    }
    return at
  }

  private spawnGuard(series: BoardRecord): string | null {
    const workflowName = series.repeat?.run_workflow ?? (series.kind === "task" ? series.workflow : undefined)
    if (!workflowName) return null
    let flow: BoardRecord["flow"]
    try { flow = selectWorkflow(this.config, { kind: "task", workflow: workflowName }).flow } catch { return null }
    const cites = series.kind === "spec_row" && series.status === "approved" ? [series.id] : [...series.cites]
    const shadow: BoardRecord = {
      ...series, id: `${series.id}#run`, kind: "task", workflow: workflowName, flow, cites, links: [],
      run: { pos: 0, phase: "queued", loops: 0 }, status: "open",
    }
    const entry = flow[0]
    if (!entry) return null
    const refusal = this.guardRefusal(shadow, entry, "claim")
    return refusal ? guardBlockedSentence(series.id, refusal) : null
  }

  private maybePause(series: BoardRecord) {
    const repeat = series.repeat
    if (!repeat || repeat.paused || series.status === "cancelled" || series.run.phase === "cancelled") return
    const limit = repeat.pause_after_failures ?? 3
    if (!failureStreak(this.seriesRuns(series.id), limit, this.resumedAt(series.id))) return
    this.commit("repeat_set", { id: series.id, repeat: { ...repeat, paused: { reason: `paused after ${limit} failed runs`, ts: this.now().toISOString(), auto: true } } })
  }

  private repeatsBusy = false

  private considerSeries(id: string, manual: boolean): BoardRecord | undefined {
    const current = this.state.records.get(id)
    if (!current?.repeat) {
      if (manual) throw new BoardError("not_a_series", `${id} is not an ongoing record.`, "Set a repeat with openboard repeat set.")
      return
    }
    if (current.status === "cancelled" || current.run.phase === "cancelled") {
      if (manual) throw new BoardError("repeat_blocked", `${id} is cancelled.`, "File a new series.")
      return
    }
    this.maybePause(current)
    const series = this.rec(id)
    const repeat = series.repeat
    if (!repeat) return
    const block = seriesBlock(this.now(), this.filedAtOf(id), repeat, this.seriesRuns(id), this.spawnGuard(series))
    const waiting = !manual && (!block.next_due || Date.parse(block.next_due) > this.now().getTime())
    if (block.reason || waiting) {
      if (manual) throw new BoardError("repeat_blocked", block.reason ?? `${id} is not due.`, "Change the series, or wait until the next run is due.")
      return
    }
    const workflow = repeat.run_workflow ?? series.workflow
    const cites = series.kind === "spec_row" && series.status === "approved" ? [series.id] : [...series.cites]
    return this.file({
      kind: "task", title: `${series.title} · ${this.now().toISOString().slice(0, 10)}`, body: series.body, cites, workflow,
      ...(series.domain ? { domain: series.domain } : {}),
      links: [{ type: "part_of", target: series.id }],
    }, undefined, { repeat: { from: series.id } })
  }

  private spawnRepeats() {
    if (!this.log.writable || this.repeatsBusy) return
    this.repeatsBusy = true
    try {
      for (const record of [...this.state.records.values()].sort((a, b) => a.seq - b.seq)) {
        if (!record.repeat) continue
        this.considerSeries(record.id, false)
      }
    } finally { this.repeatsBusy = false }
  }

  /** Owner only. Replace the schedule. An existing pause stays until resume. */
  setRepeat(id: string, value: unknown): BoardRecord {
    const record = this.rec(id)
    const next = this.checkedRepeat(value, record.kind, record.workflow)
    if (record.repeat?.paused) next.paused = record.repeat.paused
    this.commit("repeat_set", { id, repeat: next })
    return this.rec(id)
  }

  pauseRepeat(id: string): BoardRecord {
    const record = this.rec(id)
    if (!record.repeat) throw new BoardError("not_a_series", `${id} is not an ongoing record.`, "Set a repeat with openboard repeat set.")
    this.commit("repeat_set", { id, repeat: { ...record.repeat, paused: { reason: "paused by the owner.", ts: this.now().toISOString() } } })
    return this.rec(id)
  }

  resumeRepeat(id: string): BoardRecord {
    const record = this.rec(id)
    if (!record.repeat) throw new BoardError("not_a_series", `${id} is not an ongoing record.`, "Set a repeat with openboard repeat set.")
    const { paused: _paused, ...rest } = record.repeat
    this.commit("repeat_set", { id, repeat: rest })
    return this.rec(id)
  }

  /** Owner only. File a run now. Due time is ignored; every other rule still applies. */
  runRepeat(id: string): BoardRecord {
    this.repeatsBusy = true
    try {
      const filed = this.considerSeries(id, true)
      if (!filed) throw new BoardError("repeat_blocked", `${id} did not file a run.`, "Check the series.")
      return filed
    } finally { this.repeatsBusy = false }
  }

  /** Owner only. A record that is not done becomes cancelled and is never claimed. */
  cancel(id: string, note?: string): BoardRecord {
    this.sweep()
    const r = this.rec(id)
    if (r.status === "done" || r.run.phase === "done" || r.status === "cancelled" || r.run.phase === "cancelled")
      throw new BoardError("not_cancellable", r.run.phase === "cancelled" || r.status === "cancelled" ? `${id} is already cancelled.` : `${id} is done.`, "A done record stays done.")
    const kept = decisionNote(note)
    this.commit("cancelled", { id, ...(kept ? { note: kept } : {}) })
    return this.rec(id)
  }

  // ---- views ------------------------------------------------------------------------------------------------
  get(id: string): BoardRecord {
    return this.rec(id)
  }
  /** A snapshot of records that does not sweep leases or write. */
  records(): BoardRecord[] {
    return [...this.state.records.values()].sort((a, b) => a.seq - b.seq)
  }

  list(filter: { needsYou?: boolean; status?: string; tag?: string } = {}): BoardRecord[] {
    const tag = filter.tag === undefined ? undefined : normalizeTag(filter.tag)
    this.sweep()
    return [...this.state.records.values()]
      .filter((r) => tag === undefined || r.tags.includes(tag))
      .filter((r) => (filter.status ? r.status === filter.status : true))
      .filter((r) => (filter.needsYou ? ["awaiting_approval", "held"].includes(r.run.phase) : true))
      .sort((a, b) => a.seq - b.seq)
  }
}
