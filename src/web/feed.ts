import type { ActivityLine } from "../activity.ts"
import { modelProvider } from "../cause.ts"
import type { BoardEvent } from "../events.ts"
import { duration, formatEvent, logText } from "../tail.ts"
import { formatCost, formatTokenCount, stepPhrase } from "../text.ts"
import { eventSentence } from "./event-label.ts"

export const ACTIVITY_LIMIT = 200

const TOKEN_KEYS = ["input", "output", "reasoning", "cache_read", "cache_write"] as const

export function visibleActivity(lines: ActivityLine[], showText: boolean): ActivityLine[] {
  const secrets = [process.env.OPENCODE_SERVER_PASSWORD ?? ""]
  const out: ActivityLine[] = []
  for (const line of lines) {
    if (line.type === "text" && !showText) continue
    const next: ActivityLine = { ts: line.ts, session: logText(line.session, 300, secrets), role: logText(line.role, 300, secrets), type: line.type }
    const put = (key: "model" | "card" | "step" | "tool" | "target" | "text" | "outcome", max: number) => {
      const text = logText(line[key], max, secrets, line.type === "tool" && key === "target")
      if (text) next[key] = text
    }
    put("model", 300)
    put("card", 300)
    put("step", 300)
    put("tool", 80)
    put("target", 80)
    put("outcome", 300)
    if (showText) put("text", 200)
    if (typeof line.ok === "boolean") next.ok = line.ok
    if (typeof line.ms === "number") next.ms = line.ms
    if (typeof line.steps === "number") next.steps = line.steps
    if (typeof line.duration_ms === "number") next.duration_ms = line.duration_ms
    if (typeof line.cost === "number") next.cost = line.cost
    if (line.tokens) {
      const tokens: NonNullable<ActivityLine["tokens"]> = {}
      for (const key of TOKEN_KEYS) if (typeof line.tokens[key] === "number") tokens[key] = line.tokens[key]
      if (Object.keys(tokens).length) next.tokens = tokens
    }
    out.push(next)
  }
  return out.slice(-ACTIVITY_LIMIT)
}

function activityText(value: unknown): string {
  return logText(value, 100_000)
}

export function withJournalSentences<T extends { ts: string; verb: string; detail?: string; actor?: string }>(
  rows: T[],
  sources: readonly { ts: string; type: string; data?: Record<string, unknown> }[],
  models: Record<string, string | undefined> = {},
): (T & { sentence: string })[] {
  const pending = sources.map((source) => ({ source, used: false }))
  return rows.map((row) => {
    const hit = pending.find((item) => !item.used && item.source.ts === row.ts && item.source.type === row.verb)
    if (hit) hit.used = true
    const data = hit?.source.data ?? {}
    const cause = data.cause && typeof data.cause === "object" ? data.cause as { kind?: unknown; provider?: unknown } : undefined
    const errObj = data.error && typeof data.error === "object" ? data.error as { code?: unknown } : undefined
    const role = typeof data.role === "string" ? data.role : undefined
    const named = typeof cause?.provider === "string" ? cause.provider : ""
    const provider = named || modelProvider(role ? models[role] : undefined)
    return {
      ...row,
      sentence: journalSentence({
        ...row,
        role,
        provider,
        causeKind: typeof cause?.kind === "string" ? cause.kind : undefined,
        code: typeof errObj?.code === "string" ? errObj.code : undefined,
      }),
    }
  })
}

export function journalSentence(row: { ts: string; verb: string; actor?: string; record?: string | null; detail?: string; title?: string; action?: string; step?: string; role?: string; provider?: string; causeKind?: string; code?: string }): string {
  if (row.verb === "runner_suspended" && row.causeKind === "quota" && !row.detail?.startsWith("Needs you:")) {
    return eventSentence({ verb: "runner_suspended", causeKind: "quota", role: row.role, provider: row.provider })
  }
  if (row.verb === "runner_fallback" || (row.verb === "runner_suspended" && row.detail?.startsWith("Needs you:"))) return row.detail ?? ""
  if (row.verb === "running") return "running"
  if (row.verb === "submitted" || row.action === "submitted") return `submitted${row.detail ? `: ${activityText(row.detail)}` : ""}`
  if (row.verb === "claimed") return row.step ? `claimed (${logText(row.step)})` : "claimed"
  if (row.verb === "inbox_refused") {
    const label = row.code === "primary_failed" ? "Orchestrator reply failed" : row.code === "primary_unavailable" ? "Orchestrator unavailable" : row.code ? `rejected${row.record ? ` ${row.record}` : ""}: ${row.code}` : `rejected${row.record ? ` ${row.record}` : ""}`
    const detail = row.detail ? activityText(row.detail) : ""
    return detail && !label.includes(detail) ? `${label} · ${detail}` : label
  }
  const type = row.verb === "lease_released" || row.verb === "lease_expired" ? "released"
    : row.action === "rejected" ? "advanced" : row.verb
  const reason = row.action === "rejected" && row.verb === "held"
    ? row.detail?.replace(/^(rejected|loop_exhausted):\s*/, "") || row.detail : row.detail
  const event = {
    ts: row.ts || "2000-01-01T00:00:00.000Z",
    seq: 0,
    prev: "",
    hash: "",
    type,
    data: {
      id: row.record ?? undefined,
      role: row.actor,
      title: row.title,
      reason: type !== "advanced" || row.action === "rejected" ? reason : undefined,
      message: row.detail || undefined,
      summary: row.detail || undefined,
    },
  } as BoardEvent
  const formatted = formatEvent(event, {
    level: "verbose",
    show: ["sessions", "tools", "flow", "config", "text"],
    domainTitle: () => "",
    secrets: [],
    card: typeof row.record === "string" ? row.record : undefined,
    title: row.title,
  })
  const message = formatted && typeof formatted !== "string" ? formatted.message.replace(/\s+\((?:undefined)?\)/g, "") : ""
  if (message && message !== row.verb && message !== row.actor) {
    const detail = reason ? activityText(reason) : ""
    if (detail && !message.includes(detail)) return `${message} · ${detail}`
    return message
  }
  const target = typeof row.record === "string" ? row.record : ""
  const verb = row.verb && row.verb !== row.actor ? row.verb : ""
  const text = [verb, target].filter(Boolean).join(" ")
  if (!text) return ""
  const detail = row.detail ? activityText(row.detail) : ""
  if (detail && !text.includes(detail)) return `${text} · ${detail}`
  return text
}

const upFor = (showText: boolean) => ({
  level: "verbose" as const,
  show: ["sessions", "tools", "flow", "config", ...(showText ? ["text"] : [])],
  domainTitle: () => "",
  secrets: [] as string[],
})

export function activityLineSentence(line: ActivityLine, showText: boolean): string {
  const formatted = formatEvent(line, upFor(showText))
  let message = formatted ? formatted.message : ""
  if (line.type === "tool" && typeof line.ms === "number") {
    const bit = line.ms < 1000 ? `${line.ms}ms` : duration(line.ms)
    if (bit && !message.includes(bit)) message = `${message} · ${bit}`
  }
  return message
}

export type FeedStep = {
  ts: string
  role: string
  sentence: string
  verb?: string
  model?: string
  tokens?: string
  duration?: string
}

export type FeedItem = {
  ts: string
  role: string
  sentence: string
  session?: string
  card?: string
  title?: string
  verb?: string
  problem: boolean
  key: string
  steps?: FeedStep[]
}

const BAD = new Set(["failed", "idle", "limit"])

function toolKey(line: ActivityLine): string {
  return `${line.tool ?? ""}\0${line.target ?? ""}`
}

function tokenText(line: ActivityLine): string {
  const tokens = line.tokens
  if (!tokens) return ""
  const sum = Object.values(tokens).reduce((total, n) => total + (typeof n === "number" ? n : 0), 0)
  return sum ? formatTokenCount(sum) : ""
}

function stepsFor(rows: ActivityLine[], showText: boolean): FeedStep[] {
  const model = rows.find((line) => line.model)?.model
  return collapseToolCalls(rows).filter((line) => showText || line.type !== "text").map((line) => {
    const dur = typeof line.ms === "number" ? (line.ms < 1000 ? `${line.ms}ms` : duration(line.ms))
      : typeof line.duration_ms === "number" ? duration(line.duration_ms) : ""
    const tokens = tokenText(line)
    const modelName = line.model || model || ""
    return {
      ts: line.ts,
      role: line.role,
      sentence: activityLineSentence(line, showText),
      ...(modelName ? { model: modelName } : {}),
      ...(tokens ? { tokens } : {}),
      ...(dur ? { duration: dur } : {}),
    }
  })
}

function cardTitle(events: Record<string, unknown>[], card?: string): string | undefined {
  if (!card) return undefined
  const hit = events.find((event) => event.record === card && typeof event.title === "string" && event.title)
  return hit ? String(hit.title) : undefined
}

function collapseToolCalls(lines: ActivityLine[]): ActivityLine[] {
  const open = new Map<string, number[]>()
  const drop = new Set<number>()
  lines.forEach((line, index) => {
    if (line.type !== "tool") return
    const key = toolKey(line)
    if (typeof line.ms !== "number") {
      const queue = open.get(key) ?? []
      queue.push(index)
      open.set(key, queue)
      return
    }
    const queue = open.get(key)
    if (queue?.length) drop.add(queue.shift()!)
  })
  return drop.size ? lines.filter((_, index) => !drop.has(index)) : lines
}

const RUN_START = new Set(["claimed", "running"])
const RUN_END = new Set(["advanced", "submitted", "verified", "held", "blocked", "failed", "error", "released", "lease_expired", "lease_released"])

function foldRuns(journal: FeedItem[], sessions: FeedItem[]): FeedItem[] {
  const items: FeedItem[] = []
  const bySession = new Map<string, FeedItem>()
  const active = new Map<string, FeedItem>()
  for (const event of journal.sort((a, b) => a.ts.localeCompare(b.ts))) {
    const verb = event.verb ?? ""
    const run = event.card && event.role ? `${event.card}\0${event.role}` : ""
    const lifecycle = RUN_START.has(verb) || RUN_END.has(verb)
    const previous = lifecycle && run ? active.get(run) : undefined
    const match = (event.session ? bySession.get(event.session) : undefined)
      ?? (verb !== "claimed" && previous && (!event.session || !previous.session) ? previous : undefined)
    if (!match) items.push(event)
    else {
      match.steps!.push(...event.steps!)
      Object.assign(match, { ts: event.ts, verb, sentence: event.sentence, problem: event.problem,
        session: match.session ?? event.session, card: event.card ?? match.card, title: event.title ?? match.title })
    }
    const group = match ?? event
    if (group.session) {
      group.key = `session|${group.session}`
      bySession.set(group.session, group)
    }
    if (run && RUN_START.has(verb)) active.set(run, group)
    if (run && RUN_END.has(verb) && previous === group) active.delete(run)
  }
  for (const session of sessions) {
    const start = session.steps?.[0]?.ts ?? session.ts
    const match = bySession.get(session.session!) ?? items.findLast((item) =>
      !item.session && item.card && item.card === session.card && item.role === session.role
      && (RUN_START.has(item.steps?.[0]?.verb ?? "") || RUN_END.has(item.verb ?? ""))
      && start <= item.ts && (item.steps?.[0]?.ts ?? item.ts) <= session.ts)
    if (!match) { items.push(session); continue }
    const terminal = RUN_END.has(match.verb ?? "")
    const outcome = terminal && !(session.problem && session.ts >= match.ts) ? match
      : session.verb === "end" || session.ts >= match.ts ? session : match
    Object.assign(match, {
      ts: session.ts > match.ts ? session.ts : match.ts, verb: outcome.verb, sentence: outcome.sentence,
      problem: outcome.problem, session: session.session, key: session.key, card: match.card ?? session.card,
      title: match.title ?? session.title,
      steps: [...match.steps!, ...session.steps!].sort((a, b) => a.ts.localeCompare(b.ts)),
    })
  }
  return items
}

export function mergeFeed(
  events: Record<string, unknown>[],
  lines: ActivityLine[],
  opts?: { showText?: boolean },
): FeedItem[] {
  const showText = opts?.showText === true
  const bySession = new Map<string, ActivityLine[]>()
  for (const line of lines) {
    const rows = bySession.get(line.session) ?? []
    rows.push(line)
    bySession.set(line.session, rows)
  }
  const items: FeedItem[] = []
  const covered = new Set<string>()
  for (const [session, rows] of bySession) {
    const end = rows.find((line) => line.type === "end")
    const claim = [...rows].reverse().find((line) => line.type === "claim")
    const card = end?.card ?? claim?.card
    const role = claim?.role || rows[0]!.role
    if (end) {
      covered.add(session)
      const stop = events.find((event) => event.verb === "runner_stopped" && (event.session === session || (card && event.record === card)))
      let sentence = activityLineSentence(end, showText)
      const cause = typeof stop?.detail === "string" ? stop.detail : ""
      if (cause && !sentence.includes(cause)) sentence = `${sentence} · ${cause}`
      const next = `opencode session export ${session}`
      if (BAD.has(String(end.outcome ?? "")) && !sentence.includes(next)) sentence = `${sentence} · ${next}`
      const title = cardTitle(events, card)
      items.push({
        ts: end.ts, role, sentence, session, card, verb: "end",
        ...(title ? { title } : {}),
        steps: stepsFor(rows, showText),
        problem: BAD.has(String(end.outcome ?? "")), key: `session|${session}`,
      })
      continue
    }
    covered.add(session)
    const start = rows.find((line) => line.type === "start") ?? rows[0]!
    const last = rows[rows.length - 1]!
    const steps = collapseToolCalls(rows).filter((line) => line.type === "tool").length
    const elapsed = Date.parse(last.ts) - Date.parse(start.ts)
    const cardBit = card ? `${card} ` : ""
    const title = cardTitle(events, card)
    items.push({
      ts: last.ts, role, session, card, verb: "running", problem: false, key: `session|${session}`,
      ...(title ? { title } : {}),
      steps: stepsFor(rows, showText),
      sentence: `${cardBit}running in ${duration(Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0)} · ${stepPhrase(steps)}`,
    })
  }
  const journal: FeedItem[] = []
  for (const event of events) {
    const verb = String(event.verb ?? "")
    const session = typeof event.session === "string" ? event.session : ""
    if (session && covered.has(session) && verb.startsWith("runner_")) continue
    const card = typeof event.record === "string" ? event.record : ""
    if (card && verb.startsWith("runner_") && items.some((item) => item.card === card && item.session && covered.has(item.session))) continue
    if (verb.startsWith("runner_") && !BAD.has(String(event.outcome ?? "")) && verb !== "runner_refused" && verb !== "runner_suspended" && verb !== "runner_resumed" && verb !== "runner_fallback"
      && !BAD.has(String(event.detail ?? ""))) continue
    if (["server_started", "server_demoted", "domain_installed", "lease_release_skipped", "inbox_applied"].includes(verb)) continue
    const sentence = journalSentence({
      ts: String(event.ts ?? ""),
      verb,
      actor: typeof event.actor === "string" ? event.actor : undefined,
      record: card || null,
      detail: typeof event.detail === "string" ? event.detail : undefined,
      action: typeof event.action === "string" ? event.action : undefined,
      step: typeof event.step === "string" ? event.step : undefined,
      title: typeof event.title === "string" ? event.title : undefined,
    })
    if (!sentence || (sentence === verb && !RUN_START.has(verb))) continue
    const problem = verb === "runner_refused" || verb === "runner_suspended" || BAD.has(String(event.outcome ?? "")) || BAD.has(String(event.detail ?? ""))
      || ["blocked", "held", "rejected", "refused", "inbox_refused", "failed", "error"].includes(verb)
    const title = typeof event.title === "string" && event.title ? event.title : undefined
    const ts = String(event.ts ?? "")
    const role = String(event.actor ?? "")
    journal.push({
      ts, role,
      sentence,
      session: session || undefined,
      card: card || undefined,
      ...(title ? { title } : {}),
      verb,
      problem,
      steps: [{ ts, role, sentence, verb, ...(typeof event.model === "string" ? { model: event.model } : {}) }],
      key: `${event.ts ?? ""}|${verb}|${verb === "runner_fallback" ? event.eventIndex : card}`,
    })
  }
  return foldRuns(journal, items).sort((a, b) => a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)
}

export function sessionView(lines: ActivityLine[], opts?: { showText?: boolean; now?: number; parts?: { type: string; name?: string; text: string }[] }): {
  title: string
  meta: string
  events: { ts: string; sentence: string }[]
  parts?: { type: string; name?: string; text: string }[]
  exportCommand?: string
} {
  const showText = opts?.showText === true
  const now = opts?.now ?? Date.now()
  const start = lines.find((line) => line.type === "start") ?? lines[0]
  const end = [...lines].reverse().find((line) => line.type === "end")
  const claim = [...lines].reverse().find((line) => line.type === "claim")
  const role = claim?.role || start?.role || ""
  const card = end?.card ?? claim?.card
  const model = start?.model ?? end?.model
  const state = end?.outcome ?? (lines.length ? "running" : "unknown")
  const elapsedMs = start ? (end ? Date.parse(end.ts) : now) - Date.parse(start.ts) : 0
  const visible = collapseToolCalls(lines).filter((line) => showText || line.type !== "text")
  const steps = end?.steps ?? visible.filter((line) => line.type === "tool").length
  const tokens = end?.tokens
  const tokenSum = tokens ? Object.values(tokens).reduce((sum, n) => sum + (typeof n === "number" ? n : 0), 0) : 0
  const tokenText = tokenSum ? `${formatTokenCount(tokenSum)} tokens` : ""
  const meta = [model, state, Number.isFinite(elapsedMs) ? duration(elapsedMs) : "", stepPhrase(steps), tokenText, typeof end?.cost === "number" ? formatCost(end.cost) : ""].filter(Boolean).join(" · ")
  const events = visible.map((line) => ({ ts: line.ts, sentence: activityLineSentence(line, showText) }))
  const parts = (opts?.parts ?? []).filter((part) => showText || part.type !== "text")
  return {
    title: card ? `${role} on ${card}` : role,
    meta,
    events,
    ...(parts.length ? { parts } : { exportCommand: `opencode session export ${start?.session ?? ""}` }),
  }
}
