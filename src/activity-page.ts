import type { ActivityLine } from "./activity.ts"
import { modelProvider } from "./cause.ts"
import { eventSentence } from "./web/event-label.ts"
import { clip } from "./text.ts"

const PAGE = 50
const DETAIL = 120
const SHORT = 80
const MERGE_MS = 10 * 60 * 1000
const HOUR = 3600_000
const DAY = 24 * HOUR

const SKIP = new Set([
  "server_started", "server_demoted", "domain_installed", "domain_removed",
  "lease_release_skipped", "inbox_applied", "inbox_refused", "config_reloaded",
  "runner_provider_paused", "runner_provider_resumed",
])

const SESSION_TYPES = new Set([
  "runner_started", "runner_stopped", "claimed", "released", "lease_expired", "lease_released",
  "advanced", "held", "check_failed",
])

export type ActivityChange = { field: string; from: string; to: string }

export type ActivityRow = {
  ts: string
  day: string
  clock: string
  icon: string
  kind: string
  card: string | null
  title?: string
  outcome?: string
  role?: string
  actor: string
  summary: string
  eventCount: number
  updates?: number
  changes?: ActivityChange[]
  problem?: true
}

type Atom = ActivityRow & { sort: string }

type JournalEvent = { ts: string; type: string; data: Record<string, unknown> }

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)

function clean(value: string, max: number): string {
  const text = value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim()
  return clip(text, max)
}

function rawRole(data: Record<string, unknown>): string | undefined {
  if (typeof data.actor === "string" && data.actor) return data.actor
  if (isObject(data.actor) && typeof data.actor.role === "string" && data.actor.role) return data.actor.role
  if (isObject(data.by) && typeof data.by.role === "string" && data.by.role) return data.by.role
  if (isObject(data.lease) && typeof data.lease.role === "string" && data.lease.role) return data.lease.role
  if (isObject(data.last) && typeof data.last.role === "string" && data.last.role) return data.last.role
  if (typeof data.role === "string" && data.role) return data.role
  return undefined
}

function actorOf(role: string | undefined, via: unknown): string {
  if (role === "owner") {
    if (via === "web") return "You (web)"
    if (via === "cli") return "You (cli)"
    return "You"
  }
  return role || "System"
}

function sessionOf(data: Record<string, unknown>): string | undefined {
  if (typeof data.session === "string" && data.session) return data.session
  if (isObject(data.lease) && typeof data.lease.session === "string" && data.lease.session) return data.lease.session
  if (isObject(data.last) && typeof data.last.session === "string" && data.last.session) return data.last.session
  return undefined
}

function cardOf(data: Record<string, unknown>): string | undefined {
  if (typeof data.id === "string" && data.id) return data.id
  if (typeof data.record === "string" && data.record) return data.record
  if (typeof data.card === "string" && data.card) return data.card
  return undefined
}

function shortValue(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  if (typeof value !== "string") return undefined
  const text = clean(value, SHORT + 1)
  if (!text || text.length > SHORT) return undefined
  return text
}

function changesOf(data: Record<string, unknown>): ActivityChange[] {
  const out: ActivityChange[] = []
  const push = (field: unknown, from: unknown, to: unknown) => {
    if (typeof field !== "string" || !field || field.length > 40) return
    const left = shortValue(from)
    const right = shortValue(to)
    if (left === undefined || right === undefined) return
    out.push({ field: clean(field, 40), from: left, to: right })
  }
  if (Array.isArray(data.changes)) {
    for (const item of data.changes) {
      if (!isObject(item)) continue
      push(item.field, item.from, item.to)
    }
  }
  if (typeof data.field === "string") push(data.field, data.from, data.to)
  return out.slice(0, 20)
}

function isEdit(type: string, data: Record<string, unknown>): boolean {
  return type === "edited" || type === "updated" || type === "fields_changed" || typeof data.field === "string" || Array.isArray(data.changes)
}

function isHandoff(type: string, data: Record<string, unknown>): boolean {
  return type === "handoff" || type === "session_handoff" || data.handoff !== undefined && type !== "filed"
}

function causeOf(data: Record<string, unknown>): string {
  const cause = isObject(data.cause) ? data.cause : undefined
  const message = typeof cause?.message === "string" ? cause.message : ""
  const reason = typeof data.reason === "string" ? data.reason : ""
  return clean(message || reason, DETAIL)
}

function isRejection(data: Record<string, unknown>): boolean {
  return typeof data.reason === "string" && data.reason.startsWith("rejected:")
}

function isLease(type: string, data: Record<string, unknown>): boolean {
  return type === "lease_expired" || data.reason === "lease_expired" || data.outcome === "lease_expired"
}

function isCheck(type: string, data: Record<string, unknown>): boolean {
  if (type === "check_failed" || type === "check") return true
  if (isObject(data.cause) && data.cause.kind === "check") return true
  const evidence = isObject(data.evidence) ? data.evidence : undefined
  return typeof evidence?.exit_code === "number" && evidence.exit_code !== 0
}

function isFailed(data: Record<string, unknown>): boolean {
  return data.outcome === "failed" || data.status === "failed" || data.phase === "failed"
}

function isDone(data: Record<string, unknown>): boolean {
  return data.status === "done" || data.phase === "done"
}

function rangeOf(value: string | undefined): { name: "24h" | "7d" | "30d"; span: number; buckets: number } {
  if (value === "7d") return { name: "7d", span: 7 * DAY, buckets: 7 }
  if (value === "30d") return { name: "30d", span: 30 * DAY, buckets: 30 }
  return { name: "24h", span: 24 * HOUR, buckets: 24 }
}

function filterOf(value: string | undefined): "all" | "you" | "agents" | "problems" {
  if (value === "you" || value === "agents" || value === "problems") return value
  return "all"
}

function stamp(ts: string): { day: string; clock: string } {
  const at = Date.parse(ts)
  const iso = Number.isFinite(at) ? new Date(at).toISOString() : ts
  return { day: iso.slice(0, 10), clock: iso.slice(11, 16) }
}

function iconFor(row: { kind: string; outcome?: string; problem?: true }): string {
  if (row.problem && row.outcome === "rejected") return "rejected"
  if (row.problem && row.outcome === "expired") return "expired"
  if (row.problem && row.outcome === "check") return "check"
  if (row.problem) return "failed"
  if (row.kind === "handoff") return "handoff"
  if (row.kind === "edit") return "edit"
  if (row.kind === "person") return "person"
  if (row.kind === "runner") return "runner"
  if (row.outcome === "done" || row.outcome === "advanced") return "done"
  return "session"
}

export function activityPage(input: {
  events: readonly JournalEvent[]
  lines?: readonly ActivityLine[]
  titles?: ReadonlyMap<string, string>
  now: Date
  range?: string
  filter?: string
  q?: string
  models?: Record<string, string | undefined>
  cursor?: string
}): {
  range: "24h" | "7d" | "30d"
  filter: "all" | "you" | "agents" | "problems"
  summary: { sessions: number; cardsDone: number; mostActiveRole: string | null; perHour: number[] }
  problems: number
  rows: ActivityRow[]
  cursor?: string
} {
  const range = rangeOf(input.range)
  const filter = filterOf(input.filter)
  const now = input.now.getTime()
  const start = now - range.span
  const width = range.span / range.buckets
  const perHour = Array.from({ length: range.buckets }, () => 0)
  const roles = new Map<string, number>()
  const titles = input.titles ?? new Map<string, string>()
  const inWindow = (ts: string) => {
    const at = Date.parse(ts)
    return Number.isFinite(at) && at >= start && at <= now
  }
  const addHit = (ts: string, role: string | undefined) => {
    if (!inWindow(ts)) return
    const at = Date.parse(ts)
    const index = Math.min(range.buckets - 1, Math.max(0, Math.floor((at - start) / width)))
    perHour[index] = (perHour[index] ?? 0) + 1
    if (role && role !== "System" && role !== "Runner") roles.set(role, (roles.get(role) ?? 0) + 1)
  }
  const titleFor = (card: string | undefined, data: Record<string, unknown>) => {
    const own = typeof data.title === "string" && data.title ? data.title : card ? titles.get(card) : undefined
    return own ? clean(own, DETAIL) : undefined
  }

  type Sess = {
    id: string
    role: string
    actor: string
    card?: string
    title?: string
    ts: string
    outcome?: string
    cause: string
    problem: boolean
    eventCount: number
    inRange: boolean
  }
  const sessions = new Map<string, Sess>()
  const ensure = (id: string, role: string | undefined, ts: string): Sess => {
    const existing = sessions.get(id)
    if (existing) return existing
    const created: Sess = { id, role: role || "", actor: actorOf(role, undefined), ts, cause: "", problem: false, eventCount: 0, inRange: false }
    sessions.set(id, created)
    return created
  }
  const noteSession = (sess: Sess, ts: string, role: string | undefined, card: string | undefined, title: string | undefined) => {
    if (role) {
      sess.role = role
      sess.actor = actorOf(role, undefined)
    }
    if (card) sess.card = card
    if (title) sess.title = title
    if (!sess.ts || ts > sess.ts) sess.ts = ts
    if (inWindow(ts)) sess.inRange = true
    sess.eventCount++
  }

  for (const line of input.lines ?? []) {
    if (line.type === "text") continue
    addHit(line.ts, line.role)
    const sess = ensure(line.session, line.role, line.ts)
    noteSession(sess, line.ts, line.role, line.card, titleFor(line.card, {}))
    if (line.type === "end" && line.outcome) sess.outcome = line.outcome
    if (line.outcome === "failed") {
      sess.problem = true
      sess.outcome = "failed"
    }
  }

  const atoms: Atom[] = []
  const done = new Set<string>()
  let sessionsInRange = 0
  const push = (row: Omit<Atom, "day" | "clock" | "icon">) => {
    const when = stamp(row.ts)
    const next: Atom = {
      ...row,
      day: when.day,
      clock: when.clock,
      icon: "session",
      sort: row.sort,
      summary: clean(row.summary, DETAIL),
      card: row.card ?? null,
    }
    next.icon = iconFor(next)
    atoms.push(next)
  }

  for (const event of input.events) {
    if (SKIP.has(event.type)) continue
    const data = event.data ?? {}
    const role = rawRole(data)
    const card = cardOf(data)
    const title = titleFor(card, data)
    const session = sessionOf(data)
    if (isDone(data) && card && inWindow(event.ts)) done.add(card)
    const edit = isEdit(event.type, data)
    const handoff = !edit && isHandoff(event.type, data)
    const own = role === "owner" && !edit && !handoff && !event.type.startsWith("runner_")
    if (handoff || edit || own || !session || !SESSION_TYPES.has(event.type)) {
      if (!inWindow(event.ts)) continue
      addHit(event.ts, role)
    }
    if (handoff) {
      push({
        ts: event.ts, kind: "handoff", card: card ?? null, ...(title ? { title } : {}), ...(role ? { role } : {}),
        actor: actorOf(role, data.via), summary: "left a handoff", eventCount: 1, sort: `h|${card ?? ""}|${event.ts}`,
      })
      continue
    }
    if (edit) {
      const changes = changesOf(data)
      push({
        ts: event.ts, kind: "edit", card: card ?? null, ...(title ? { title } : {}), ...(role ? { role } : {}),
        actor: actorOf(role, data.via), summary: title || card || "updated", eventCount: 1,
        ...(changes.length ? { changes } : {}), sort: `e|${card ?? ""}|${event.ts}`,
      })
      continue
    }
    if (session && SESSION_TYPES.has(event.type) && !own) {
      const sess = ensure(session, role, event.ts)
      if (inWindow(event.ts)) addHit(event.ts, role || sess.role)
      noteSession(sess, event.ts, role, card, title)
      const cause = causeOf(data)
      if (isLease(event.type, data)) {
        sess.problem = true
        sess.outcome = "expired"
        sess.cause = sess.cause || "lease expired"
      } else if (isCheck(event.type, data)) {
        sess.problem = true
        sess.outcome = "check"
        if (cause) sess.cause = cause
      } else if (isRejection(data)) {
        sess.problem = true
        sess.outcome = "rejected"
        const note = clean(data.reason!.toString().slice("rejected:".length), DETAIL)
        if (note) sess.cause = note
      } else if (isFailed(data)) {
        sess.problem = true
        sess.outcome = "failed"
        if (cause) sess.cause = cause
      } else if (isDone(data)) sess.outcome = sess.outcome || "done"
      else if (typeof data.outcome === "string" && data.outcome && !sess.outcome) sess.outcome = data.outcome
      continue
    }
    if (!inWindow(event.ts)) continue
    if (event.type.startsWith("runner_")) {
      const cause = causeOf(data)
      const causeObj = isObject(data.cause) ? data.cause : undefined
      const causeKind = typeof causeObj?.kind === "string" ? causeObj.kind : ""
      const named = typeof causeObj?.provider === "string" ? causeObj.provider : ""
      const problem = isFailed(data) || isLease(event.type, data) || isCheck(event.type, data)
      const outcome = isLease(event.type, data) ? "expired" : isCheck(event.type, data) ? "check" : isFailed(data) ? "failed" : typeof data.outcome === "string" ? data.outcome : undefined
      push({
        ts: event.ts, kind: "runner", card: card ?? null, ...(title ? { title } : {}), ...(role ? { role } : {}),
        actor: "Runner", summary: eventSentence({
          verb: event.type,
          reason: typeof data.reason === "string" ? data.reason : "",
          sentence: cause || event.type,
          record: card,
          role,
          causeKind,
          provider: named || modelProvider(role ? input.models?.[role] : undefined),
        }), eventCount: 1, ...(outcome ? { outcome } : {}),
        ...(problem ? { problem: true as const } : {}), sort: `r|${event.ts}`,
      })
      continue
    }
    const problem = isRejection(data) || isLease(event.type, data) || isCheck(event.type, data) || isFailed(data)
    const outcome = isRejection(data) ? "rejected" : isLease(event.type, data) ? "expired" : isCheck(event.type, data) ? "check" : isFailed(data) ? "failed" : isDone(data) ? "done" : undefined
    let summary = event.type === "settings_saved" ? "Settings changed" : title || event.type
    if (isRejection(data)) summary = clean(String(data.reason).slice("rejected:".length), DETAIL) || "rejected"
    else if (isLease(event.type, data)) summary = "lease expired"
    else if (problem) summary = causeOf(data) || summary
    const person = role === "owner"
    push({
      ts: event.ts, kind: person ? "person" : problem ? "problem" : "agent", card: card ?? null,
      ...(title ? { title } : {}), ...(role ? { role } : {}), actor: actorOf(role, data.via),
      summary, eventCount: 1, ...(outcome ? { outcome } : {}), ...(problem ? { problem: true as const } : {}),
      sort: `a|${card ?? ""}|${event.ts}`,
    })
  }

  for (const sess of sessions.values()) {
    if (!sess.inRange) continue
    sessionsInRange++
    const outcome = sess.outcome || "running"
    const summary = sess.problem ? (sess.cause || outcome) : (sess.cause || outcome)
    push({
      ts: sess.ts, kind: "session", card: sess.card ?? null, ...(sess.title ? { title: sess.title } : {}),
      outcome, ...(sess.role ? { role: sess.role } : {}), actor: sess.actor || "System",
      summary, eventCount: Math.max(1, sess.eventCount), ...(sess.problem ? { problem: true as const } : {}),
      sort: `s|${sess.id}`,
    })
  }

  atoms.sort((a, b) => a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.sort < b.sort ? -1 : 1)
  const folded: Atom[] = []
  for (const atom of atoms) {
    const prev = folded.at(-1)
    if (prev && atom.kind === "edit" && prev.kind === "edit" && prev.card && prev.card === atom.card && prev.actor === atom.actor) {
      const gap = Date.parse(atom.ts) - Date.parse(prev.ts)
      if (gap >= 0 && gap <= MERGE_MS) {
        const when = stamp(atom.ts)
        prev.ts = atom.ts
        prev.day = when.day
        prev.clock = when.clock
        prev.updates = (prev.updates ?? 1) + 1
        prev.eventCount += atom.eventCount
        if (atom.changes?.length) prev.changes = [...(prev.changes ?? []), ...atom.changes].slice(0, 20)
        continue
      }
    }
    folded.push(atom)
  }
  const burst: Atom[] = []
  for (const atom of folded) {
    const prev = burst.at(-1)
    if (prev && atom.kind === "runner" && prev.kind === "runner" && !prev.problem && !atom.problem && prev.summary === atom.summary) {
      if (atom.ts > prev.ts) {
        const when = stamp(atom.ts)
        prev.ts = atom.ts
        prev.day = when.day
        prev.clock = when.clock
      }
      prev.eventCount += atom.eventCount
      continue
    }
    burst.push(atom)
  }
  burst.sort((a, b) => a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : a.sort < b.sort ? -1 : 1)

  const needle = clean(input.q ?? "", 200).toLowerCase()
  const searched = needle ? burst.filter((row) => {
    const changes = (row.changes ?? []).flatMap((change) => [change.field, change.from, change.to])
    const hay = [row.card, row.title, row.role, row.actor, row.outcome, row.summary, ...changes].filter(Boolean).join(" ").toLowerCase()
    return hay.includes(needle)
  }) : burst
  const problems = searched.filter((row) => row.problem).length
  const visible = searched.filter((row) => {
    if (filter === "all") return true
    if (filter === "problems") return row.problem === true
    const person = row.actor.startsWith("You") || row.role === "owner"
    if (filter === "you") return person
    return !person && row.actor !== "System"
  })
  const offset = Number(input.cursor)
  const from = Number.isInteger(offset) && offset > 0 ? offset : 0
  const rows = visible.slice(from, from + PAGE).map((row) => {
    const { sort, ...rest } = row
    if (!rest.changes?.length) delete rest.changes
    if (!rest.updates || rest.updates < 2) delete rest.updates
    return rest
  })
  let best: string | null = null
  let bestN = 0
  for (const [role, count] of roles) {
    if (count > bestN || (count === bestN && best !== null && role < best)) {
      best = role
      bestN = count
    }
  }
  return {
    range: range.name,
    filter,
    summary: { sessions: sessionsInRange, cardsDone: done.size, mostActiveRole: best, perHour },
    problems,
    rows,
    ...(from + rows.length < visible.length ? { cursor: String(from + rows.length) } : {}),
  }
}
