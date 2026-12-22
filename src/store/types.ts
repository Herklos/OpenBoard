import { createHash } from "node:crypto"
import { canonical, EventLog, type BoardEvent } from "../events.ts"
import type { Cause } from "../cause.ts"
import { KINDS, type Config, type FlowEntry } from "../config.ts"
import type { Repeat } from "../repeat.ts"
import { clip } from "../text.ts"

export const limits = { NOTE_MAX: 500, DECISION_NOTE_MAX: 2000, HANDOFF_MAX: 4000, SUMMARY_MAX: 500 }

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
export type Actor = { session: string; model: string; agent?: string; card?: string; root?: string }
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
export type Fields = Record<string, unknown>
export type FileInput = { kind: string; title: string; body?: string; cites?: string[]; refs?: string[]; dependsOn?: string[]; links?: LinkInput[]; fields?: Fields; workflow?: string; domain?: string; repeat?: unknown }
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
  archivedAt?: string
}

export type Blocker = { kind: string; cause: string; since?: string; ref?: string; unblock?: { action: string; hint?: string } }

export type FieldExists = (id: string) => boolean

export type NeedsReason = {
  summary: string
  blockers?: (string | Blocker)[]
  options?: { id: string; label: string; recommended?: boolean; needs_note?: boolean }[]
  groupKey?: string
}

export function checkedNeedsReason(value: unknown, exists: FieldExists): NeedsReason | undefined {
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
  decision: "requeue" | "approve" | "reject" | "answer"
  note: string
}
export type ReviewNote = { at: string; loop: number; role?: string; reason: string }
export type History = { created: string; updated: string; entries: HistoryEntry[] }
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
  /** Temporary model chosen at resume. `until` empty means it stays until cleared. */
  overrides?: Record<string, { model: string; until: string; setAt?: string }>
}
export type SnapshotState = { records: BoardRecord[]; history: Record<string, History>; logged: Record<string, Lease>; runner: RunnerState }
export type State = {
  records: Map<string, BoardRecord>
  sessions: Map<string, string>
  history: Map<string, History>
  logged: Map<string, Lease>
  runner: RunnerState
  format: number
  formatBy?: string
}
export const emptyBreaker = (): RunnerState["breaker"] => ({ day: "", starts: 0, exhausted: 0 })
export const emptyRunner = (): RunnerState => ({ suspended: {}, failures: {}, days: {}, level: {}, retryUntil: {}, probe: {}, quiet: {}, resume: {}, worktrees: {}, breaker: emptyBreaker(), overrides: {} })
export const emptyState = (): State => ({ records: new Map(), sessions: new Map(), history: new Map(), logged: new Map(), runner: emptyRunner(), format: BOARD_FORMAT })
export const snapshotSum = (state: SnapshotState) => createHash("sha256").update(canonical(state)).digest("hex")
export const stepLabel = (entry?: FlowEntry) => entry && ("step" in entry ? entry.step : "gate" in entry ? entry.gate : undefined)

export const PREFIX: Record<typeof KINDS[number], string> = {
  task: "T", spec_row: "S", decision: "D", roadmap_phase: "P", epic: "E", release: "R", milestone: "M", risk: "K", idea: "I",
  feedback: "F", persona: "N", vision: "V", experience: "X", goal: "G", brief: "B",
  deployment: "Y", incident: "H", audit: "A", report: "Q",
}
export const sameLink = (a: Link, b: Link) => a.type === b.type && a.target === b.target
export const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
export const hasNew = (item: object): item is { new: unknown } => Object.hasOwn(item, "new")

export const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
export type PreparedFile = {
  kind: string
  title: string
  body?: string
  workflow: string
  domain?: string
  flow: FlowEntry[]
  cites: string[]
  refs?: string[]
  fields: Fields
  links: Link[]
  repeat?: Repeat
}

export type ClaimBoard = {
  readonly config: Config
  eligible(roleName: string, opts?: { readonly?: boolean }): BoardRecord[]
}

export type Open = {
  state: State
  applied: number
  restored: number
  log: EventLog
  settings: Config
  now: () => Date
  stamp?: Record<string, unknown>
  handoffsBusy: boolean
  repeatsBusy: boolean
  readonly config: Config
  readonly events: readonly BoardEvent[]
  readonly writable: boolean
  readonly format: number
  readonly runner: Readonly<RunnerState>
  formatRefusal(): BoardError | undefined
  onCommit?: (e: BoardEvent) => void
  eligible(roleName: string, opts?: { readonly?: boolean }): BoardRecord[]
  file(input: FileInput, actorRole?: string, metadata?: { handoff: { from: string } } | { signal: { source: string; signature: string } } | { repeat: { from: string } }, session?: string): BoardRecord
}

export const boundText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return
  const text = clip(value.replace(/[\u0000-\u001F\u007F]/g, ""), max)
  return text || undefined
}
