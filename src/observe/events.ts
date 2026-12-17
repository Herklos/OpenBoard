import { shortenTarget, type ActivityLine } from "../activity.ts"
import { attachmentsOf } from "../attachments/fold.ts"
import type { Role } from "../config.ts"
import { logText } from "../tail.ts"
import { clip, isObject, type JournalEvent } from "./shared.ts"

const STATUS = new Set(["filed", "claimed", "submitted", "advanced", "held", "released", "lease_expired", "lease_released", "approved", "requeued", "cancelled", "rejected", "decided", "failed"])

function sessionsFor(events: readonly JournalEvent[], id: string): Set<string> {
  const sessions = new Set<string>()
  for (const event of events) {
    const data = event.data
    const lease = isObject(data.lease) ? data.lease : undefined
    if (data.id === id && typeof lease?.session === "string") sessions.add(lease.session)
    if ((data.record === id || data.resume_for === id || (isObject(data.diag) && data.diag.card === id)) && typeof data.session === "string") sessions.add(data.session)
  }
  return sessions
}

function cleanTarget(target: string | undefined, roots: readonly string[]): string | undefined {
  if (!target) return
  const text = logText(shortenTarget(target, [...roots]), 80, [process.env.OPENCODE_SERVER_PASSWORD ?? ""], true)
  return text || undefined
}

export type CardEvent = {
  seq: number
  t: string
  session?: string
  kind: "tool" | "status" | "runner" | "handoff" | "worklog" | "attach"
  verb: string
  target?: string
  durationMs?: number
  ok?: boolean
  reason?: string
  role?: string
  via?: string
  outcome?: string
}

function dataSession(data: Record<string, unknown>): string | undefined {
  if (typeof data.session === "string") return data.session
  if (isObject(data.lease) && typeof data.lease.session === "string") return data.lease.session
  if (isObject(data.last) && typeof data.last.session === "string") return data.last.session
}

function dataRole(data: Record<string, unknown>): string | undefined {
  if (typeof data.role === "string") return data.role
  if (isObject(data.by) && typeof data.by.role === "string") return data.by.role
  if (isObject(data.lease) && typeof data.lease.role === "string") return data.lease.role
  if (isObject(data.last) && typeof data.last.role === "string") return data.last.role
}

function dataVia(data: Record<string, unknown>): string | undefined {
  if (typeof data.via === "string" && data.via) return data.via
  if (isObject(data.by) && typeof data.by.via === "string" && data.by.via) return data.by.via
}

function toolVerb(tool: string): string {
  const name = tool.toLowerCase()
  if (name === "skill" || name === "load_skill") return "Loaded skill"
  if (name === "board_submit") return "Submitted"
  if (name === "board_verify") return "Verified"
  if (name === "read" || name === "grep" || name === "glob" || name === "list") return "Read"
  if (name === "edit" || name === "write" || name === "patch" || name === "apply_patch" || name === "multiedit") return "Edited"
  return "Ran"
}

function buildStream(events: readonly JournalEvent[], activity: readonly ActivityLine[], scope: { card?: string; session?: string }, opts: { roots?: readonly string[]; roles?: Record<string, Role | undefined> } = {}): CardEvent[] {
  const card = scope.card
  const sessions = card ? sessionsFor(events, card) : new Set<string>()
  if (scope.session) sessions.add(scope.session)
  const pending = new Map<string, ActivityLine[]>()
  for (const line of activity) {
    if (line.type !== "tool" || !sessions.has(line.session)) continue
    const list = pending.get(line.session)
    if (list) list.push(line)
    else pending.set(line.session, [line])
  }
  const cursor = new Map<string, number>()
  const phase = new Map<string, string>()
  const claimRole = new Map<string, string>()
  const liveFiles = card ? new Set(attachmentsOf(events, card).map((row) => row.sha256)) : new Set<string>()
  const built: CardEvent[] = []
  for (const event of events) {
    if (typeof event.seq !== "number") continue
    const data = event.data
    const session = dataSession(data)
    const role = dataRole(data)
    if (card && event.type === "attachment_added" && data.id === card && typeof data.sha256 === "string" && liveFiles.has(data.sha256)) {
      const purpose = typeof data.purpose === "string" && data.purpose ? data.purpose : undefined
      built.push({
        seq: event.seq, t: event.ts, kind: "attach", verb: "Attached", target: typeof data.name === "string" && data.name ? data.name : "file",
        ...(session ? { session } : {}), ...(role ? { role } : {}), ...(purpose ? { reason: purpose } : {}),
      })
      continue
    }
    const id = typeof data.id === "string" ? data.id : card
    if (card && data.id === card && event.type === "claimed" && role) claimRole.set(card, role)
    if (!card && scope.session && session === scope.session && event.type === "claimed" && role && typeof data.id === "string") claimRole.set(data.id, role)
    const guardWait = event.type === "block" || event.type === "worktree_waiting" || /guard|waiting/i.test(event.type)
    if (card && data.id === card && guardWait && !STATUS.has(event.type)) {
      const branch = clip(data.branch)
      const base = clip(data.base)
      const reason = clip(data.cause) || clip(data.reason) || clip(data.text)
        || (event.type === "worktree_waiting" && branch && base ? `merge ${branch} into ${base} first` : undefined)
      if (reason) {
        built.push({ seq: event.seq, t: event.ts, kind: "status", verb: "blocked", reason, ...(role ? { role } : {}) })
      }
      continue
    }
    const onCard = !!card && data.id === card && STATUS.has(event.type)
    const onSession = !card && !!scope.session && session === scope.session && (STATUS.has(event.type) || event.type === "runner_started" || event.type === "runner_stopped" || event.type === "runner_tool")
    if (onCard || (onSession && STATUS.has(event.type))) {
      const prev = id ? phase.get(id) : undefined
      if (event.type === "claimed" && id) phase.set(id, "leased")
      const next = typeof data.phase === "string" ? data.phase : event.type === "released" || event.type === "lease_expired" || event.type === "lease_released" ? "queued" : undefined
      if (next && id) phase.set(id, next)
      const handoff = isObject(data.handoff) && typeof data.handoff.from === "string" ? data.handoff.from : undefined
      const validator = id ? opts.roles?.[claimRole.get(id) ?? ""]?.class === "validator" : false
      let kind: CardEvent["kind"] = "status"
      let verb = "Advanced"
      if (handoff) { kind = "handoff"; verb = "Advanced" }
      else if (event.type === "filed") verb = "filed"
      else if (event.type === "claimed") verb = "Claimed"
      else if (event.type === "submitted" || isObject(data.last)) { kind = "worklog"; verb = "Submitted" }
      else if (event.type === "approved" || (event.type === "advanced" && validator && !isObject(data.last))) verb = "Verified"
      else if (next && prev && prev !== next) verb = `Status: ${prev} -> ${next}`
      const reason = clip(data.reason)
      const target = handoff ?? (event.type === "claimed" && card ? card : undefined)
      const via = event.type === "filed" ? dataVia(data) : undefined
      built.push({
        seq: event.seq, t: event.ts, kind, verb,
        ...(event.type === "filed" ? {} : session ? { session } : {}),
        ...(role ? { role } : {}),
        ...(via ? { via } : {}),
        ...(reason ? { reason } : {}),
        ...(target ? { target } : {}),
      })
      continue
    }
    const aboutCard = !!card && (data.record === card || data.resume_for === card || (isObject(data.diag) && data.diag.card === card) || (session !== undefined && sessions.has(session)))
    const sessionHit = session !== undefined && (scope.session ? session === scope.session : sessions.has(session))
    if ((!aboutCard && !onSession) || !sessionHit) continue
    if (event.type === "runner_started" || event.type === "runner_stopped") {
      const reason = event.type === "runner_stopped" ? clip(data.reason) : undefined
      const outcome = event.type === "runner_stopped" && typeof data.outcome === "string" ? data.outcome : undefined
      built.push({
        seq: event.seq, t: event.ts, kind: "runner", verb: event.type === "runner_started" ? "Started" : "Stopped",
        session, ...(role ? { role } : {}), ...(reason ? { reason } : {}), ...(outcome ? { outcome } : {}),
      })
    } else if (event.type === "runner_tool") {
      const list = pending.get(session) ?? []
      const at = cursor.get(session) ?? 0
      cursor.set(session, at + 1)
      const line = list[at]
      const tool = clip(data.tool, 80) || line?.tool
      if (!tool) continue
      const target = cleanTarget(line?.target, opts.roots ?? [])
      built.push({
        seq: event.seq, t: event.ts, kind: "tool", verb: toolVerb(tool), session, ...(role || line?.role ? { role: role || line?.role } : {}),
        ...(target ? { target } : {}),
        ...(typeof line?.ok === "boolean" ? { ok: line.ok } : {}),
        ...(typeof line?.ms === "number" ? { durationMs: line.ms } : {}),
      })
    }
  }
  return built
}

export function cardEvents(events: readonly JournalEvent[], activity: readonly ActivityLine[], id: string, opts: { after?: number; limit?: number; roots?: readonly string[]; roles?: Record<string, Role | undefined> } = {}): { events: CardEvent[]; truncated: boolean; next?: number } {
  const built = buildStream(events, activity, { card: id }, opts)
  const limit = Math.min(500, Math.max(0, Math.floor(opts.limit ?? 100)))
  const rows = opts.after === undefined ? built : built.filter((event) => event.seq > opts.after!)
  const truncated = rows.length > limit
  const window = opts.after === undefined ? rows.slice(-limit) : rows.slice(0, limit)
  const next = opts.after !== undefined && truncated ? window.at(-1)?.seq : undefined
  return { events: window, truncated, ...(next !== undefined ? { next } : {}) }
}

export function recentSessionEvents(events: readonly JournalEvent[], activity: readonly ActivityLine[], session: string, opts: { roots?: readonly string[]; roles?: Record<string, Role | undefined> } = {}): CardEvent[] {
  return buildStream(events, activity, { session }, opts).slice(-4)
}

