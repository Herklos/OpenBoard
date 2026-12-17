import { blockerText } from "../clients/shared/render.ts"
import type { ActivityLine } from "./activity.ts"
import { loginNeededLine, runnerDiagDetail, sanitizeProviderText, stripVTControlCharacters, suspensionLine, type RunnerDiag, type TokenUse } from "./cause.ts"
import { localTime } from "./clock.ts"
import type { BoardEvent } from "./events.ts"
import { clip, formatTokenCount, oneLine, stepPhrase } from "./text.ts"

const timeOf = (ts: string) => /^(\d{4}-\d{2}-\d{2}T)?(\d{2}:\d{2}:\d{2})/.exec(ts)?.[2] ?? ts

export function repeatedAgentChange(mark: { files: string; at: number } | undefined, files: unknown, at: number, windowMs = 1500): { skip: boolean; mark: { files: string; at: number } } {
  const key = Array.isArray(files) ? files.map((item) => String(item)).sort().join("\0") : ""
  const skip = !!mark && mark.files === key && at >= mark.at && at - mark.at < windowMs
  return { skip, mark: skip && mark ? mark : { files: key, at } }
}

function authProvider(event: BoardEvent): string | undefined {
  if (event.type !== "runner_suspended" || String(event.data.reason ?? "").startsWith("Needs you:")) return
  const cause = event.data.cause as { kind?: string; provider?: string } | undefined
  return cause?.kind === "auth" && cause.provider ? cause.provider : undefined
}

/** Consecutive pauses for one provider become one event that names every role. */
export function groupAuthSuspensions(events: BoardEvent[]): BoardEvent[] {
  const out: BoardEvent[] = []
  let i = 0
  while (i < events.length) {
    const provider = authProvider(events[i]!)
    if (!provider) { out.push(events[i]!); i++; continue }
    const roles: string[] = []
    let j = i
    while (j < events.length && authProvider(events[j]!)?.toLowerCase() === provider.toLowerCase()) {
      const role = events[j]!.data.role
      if (typeof role === "string" && role) roles.push(role)
      j++
    }
    const first = events[i]!
    out.push({ ...first, data: { ...first.data, loginRoles: roles } })
    i = j
  }
  return out
}

export function logText(value: unknown, max = 300, secrets: readonly string[] = [], shortenObjectIds = false): string {
  let text = typeof value === "string" || typeof value === "number" ? String(value) : ""
  text = oneLine(stripVTControlCharacters(text)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "[redacted]")
  return sanitizeProviderText(text, max, shortenObjectIds)
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${minutes ? `${minutes}m` : ""}${seconds % 60}s`
}

type LogEntry = { tag: string; level: "info" | "warn" | "error" | "verbose"; message: string }
type RecordLabel = { kind: string; domain: string }
type UpContext = {
  target?: RecordLabel
  card?: string
  title?: string
  model?: string
  step?: string
  elapsed?: number
  runnerClaim?: boolean
  source?: RecordLabel
  sentTo?: string
  level?: "quiet" | "info" | "normal" | "verbose"
  show?: readonly string[]
  domainTitle: (name: string) => string
  secrets: readonly string[]
}

const DEFAULT_SHOW = ["sessions", "tools", "flow", "config"]

export function formatToolGroup(calls: { tool?: string; target?: string }[]): string {
  const runs: { label: string; n: number }[] = []
  for (const call of calls) {
    const label = [call.tool, call.target].filter(Boolean).join(" ") || "tool"
    const last = runs.at(-1)
    if (last?.label === label) last.n++
    else runs.push({ label, n: 1 })
  }
  return runs.map((run) => run.n > 1 ? `${run.label} (${run.n})` : run.label).join(" · ")
}

export function formatStatus(input: {
  running: { role: string; card?: string; step?: string; elapsedMs: number; steps: number; lastTool?: string; lastToolMs?: number }[]
  needs: number
  queued: number
  sessions: number
  waiting?: string
}): string {
  if (input.running.length) {
    return input.running.map((run) => {
      const bits = [run.role, run.card, run.step, duration(run.elapsedMs), stepPhrase(run.steps)]
      if (run.lastTool) bits.push(`${run.lastTool} ${duration(run.lastToolMs ?? 0)} ago`)
      return bits.filter((bit) => bit !== undefined && bit !== "").join(" · ")
    }).join("; ")
  }
  const base = `0 running · ${formatTokenCount(input.needs)} need you · ${formatTokenCount(input.queued)} queued · ${formatTokenCount(input.sessions)} sessions today`
  return input.waiting ? `${base} · ${input.waiting}` : base
}

const rank = (level?: string) => level === "verbose" ? "verbose" : level === "quiet" ? "quiet" : "normal"

function shown(group: string, up?: UpContext): boolean {
  const level = rank(up?.level)
  const show = up?.show ?? DEFAULT_SHOW
  if (group === "text") return show.includes("text") && level !== "quiet"
  if (group === "failure" || group === "needs") return true
  if (level === "quiet") return false
  if (level === "verbose") return true
  return show.includes(group)
}

function compactTokens(tokens?: TokenUse): string | undefined {
  if (!tokens) return
  const n = (tokens.input ?? 0) + (tokens.output ?? 0) + (tokens.reasoning ?? 0) + (tokens.cache_read ?? 0) + (tokens.cache_write ?? 0)
  if (!n) return
  return formatTokenCount(n)
}

function formatActivity(line: ActivityLine, up?: UpContext): string | LogEntry | undefined {
  const value = (raw: unknown, max = 300) => logText(raw, max, up?.secrets)
  let message = ""
  let group = "sessions"
  if (line.type === "start") message = line.model ? `▶ started · ${value(line.model)}` : "▶ started"
  else if (line.type === "claim") {
    const card = value(line.card ?? up?.card)
    if (!card) return undefined
    const title = value(up?.title, typeof up?.title === "string" ? up.title.length : 300)
    const step = value(line.step)
    const model = value(up?.model ?? line.model)
    message = `▶ ${card}${title ? ` “${title}”` : ""}${step ? ` · ${step}` : ""}${model ? ` · ${model}` : ""}`
  } else if (line.type === "tool") {
    group = "tools"
    message = [value(line.tool, 80), logText(line.target, 80, up?.secrets, true)].filter(Boolean).join(" ") || "tool"
  } else if (line.type === "text") {
    group = "text"
    message = `“${value(line.text, 200)}”`
  } else if (line.type === "end") {
    const card = value(up?.card ?? line.card)
    const tokens = compactTokens(line.tokens)
    const outcome = value(line.outcome) || "done"
    const bad = line.outcome === "failed" || line.outcome === "idle" || line.outcome === "limit"
    if (bad && up && rank(up.level) !== "verbose") return undefined
    const mark = bad ? "✗" : line.outcome === "advanced" || !line.outcome ? "✓" : ""
    message = `${[mark, card, outcome].filter(Boolean).join(" ")} in ${duration(line.duration_ms ?? 0)} · ${stepPhrase(line.steps ?? 0)}${tokens ? ` · ${tokens} tokens` : ""}`
  } else return undefined
  if (up && !shown(group, up)) return undefined
  if (!up) return `${timeOf(line.ts)} ${message}`
  return { tag: value(line.role) || "runner", level: "info", message }
}

export type TailFilter = { role?: string; card?: string; session?: string }

function tailKeys(item: BoardEvent | ActivityLine): { role?: string; card?: string; session?: string } {
  if (!("data" in item)) return { role: item.role, card: item.card, session: item.session }
  const data = item.data as Record<string, any>
  const lease = data.lease as { role?: string; session?: string } | undefined
  const by = data.by as { role?: string } | undefined
  const card = ["filed", "claimed", "released", "advanced", "held", "decided", "requeued"].includes(item.type)
    ? data.id
    : data.record ?? data.diag?.card
  return { role: data.role ?? lease?.role ?? by?.role, card: typeof card === "string" ? card : undefined, session: data.session ?? lease?.session }
}

export function tailMatch(item: BoardEvent | ActivityLine, filter: TailFilter): boolean {
  const keys = tailKeys(item)
  if (filter.role && keys.role !== filter.role) return false
  if (filter.card && keys.card !== filter.card) return false
  if (filter.session && keys.session !== filter.session) return false
  return true
}

export type TailState = {
  titles: Map<string, string>
  roles: Map<string, string[]>
  held: Map<string, string>
  models: Map<string, string>
  agentMark?: { files: string; at: number }
  toolBuf: Map<string, { role: string; calls: { tool?: string; target?: string }[]; lastAt: number; lastTs: string }>
}

export function tailState(): TailState {
  return { titles: new Map(), roles: new Map(), held: new Map(), models: new Map(), toolBuf: new Map() }
}

export function renderTail(items: (BoardEvent | ActivityLine)[], opts: TailFilter & {
  level?: UpContext["level"]
  show?: readonly string[]
  json?: boolean
  limit?: number
  paint?: (at: Date, tag: string, message: string) => string
  state?: TailState
  now?: number
}): string[] {
  const titles = opts.state?.titles ?? new Map<string, string>()
  const roles = opts.state?.roles ?? new Map<string, string[]>()
  const held = opts.state?.held ?? new Map<string, string>()
  const models = opts.state?.models ?? new Map<string, string>()
  const matched = items.filter((item) => tailMatch(item, opts))
  const limited = opts.limit === undefined ? matched : matched.slice(-opts.limit)
  const slice: (BoardEvent | ActivityLine)[] = []
  if (opts.json) slice.push(...limited)
  else {
    let cursor = 0
    while (cursor < limited.length) {
      if (!("data" in limited[cursor]!)) { slice.push(limited[cursor]!); cursor++; continue }
      let end = cursor
      while (end < limited.length && "data" in limited[end]!) end++
      slice.push(...groupAuthSuspensions(limited.slice(cursor, end) as BoardEvent[]))
      cursor = end
    }
  }
  const out: string[] = []
  let agentMark: { files: string; at: number } | undefined = opts.state?.agentMark
  const toolBuf = opts.state?.toolBuf ?? new Map<string, { role: string; calls: { tool?: string; target?: string }[]; lastAt: number; lastTs: string }>()
  const paint = (ts: string, tag: string, message: string) =>
    opts.paint ? opts.paint(new Date(ts), tag, message) : `${timeOf(ts)}  ${tag}  ${message}`
  const toolsShown = rank(opts.level) !== "quiet" && (rank(opts.level) === "verbose" || (opts.show ?? DEFAULT_SHOW).includes("tools"))
  const flushTools = (session: string) => {
    const buf = toolBuf.get(session)
    if (!buf) return
    toolBuf.delete(session)
    if (!toolsShown || rank(opts.level) === "verbose") return
    out.push(paint(buf.lastTs, buf.role || "runner", formatToolGroup(buf.calls)))
  }
  for (const item of slice) {
    if ("data" in item && item.type === "agents_changed") {
      const at = Date.parse(item.ts)
      const repeat = repeatedAgentChange(agentMark, (item.data as { files?: unknown }).files, Number.isFinite(at) ? at : 0)
      agentMark = repeat.mark
      if (opts.state) opts.state.agentMark = agentMark
      if (repeat.skip) continue
    }
    if (opts.json) { out.push(JSON.stringify(item)); continue }
    if (!("data" in item) && item.type === "tool" && rank(opts.level) !== "verbose") {
      const at = Date.parse(item.ts)
      const when = Number.isFinite(at) ? at : 0
      const buf = toolBuf.get(item.session)
      if (buf && when - buf.lastAt > 5_000) flushTools(item.session)
      const next = toolBuf.get(item.session) ?? { role: item.role, calls: [], lastAt: when, lastTs: item.ts }
      next.calls.push({ tool: logText(item.tool, 80), target: logText(item.target, 80, [], true) })
      next.lastAt = when
      next.lastTs = item.ts
      next.role = item.role
      toolBuf.set(item.session, next)
      continue
    }
    const session = "data" in item ? String((item.data as { session?: string }).session ?? "") : item.session
    if (session && !("data" in item && item.type === "runner_tool")) flushTools(session)
    if (!("data" in item)) {
      if (item.type === "start" && item.model) models.set(item.session, item.model)
      if (item.type === "claim" && item.card) {
        held.set(item.session, item.card)
        const stack = roles.get(item.card) ?? []
        if (stack.at(-1) !== item.role) stack.push(item.role)
        roles.set(item.card, stack)
      }
    } else if (item.type === "filed" && typeof item.data.id === "string" && typeof item.data.title === "string") titles.set(item.data.id, item.data.title)
    else if (item.type === "claimed") {
      const data = item.data as { id?: string; lease?: { role?: string; session?: string } }
      const session = data.lease?.session
      if (typeof data.id === "string" && session) held.set(session, data.id)
      if (typeof data.id === "string" && data.lease?.role) {
        const stack = roles.get(data.id) ?? []
        if (stack.at(-1) !== data.lease.role) stack.push(data.lease.role)
        roles.set(data.id, stack)
      }
    }
    const card = "data" in item ? tailKeys(item).card : item.card ?? held.get(item.session)
    const stack = card ? roles.get(card) : undefined
    const entry = formatEvent(item, {
      domainTitle: () => "",
      secrets: [],
      level: opts.level,
      show: opts.show,
      card,
      title: card ? titles.get(card) : undefined,
      model: session ? models.get(session) : undefined,
      sentTo: stack && stack.length >= 2 ? stack.at(-2) : stack?.at(-1),
    })
    if (!entry || typeof entry === "string") continue
    out.push(paint(item.ts, entry.tag, entry.message))
  }
  const now = opts.state ? opts.now : undefined
  for (const session of [...toolBuf.keys()]) {
    if (now !== undefined && now - toolBuf.get(session)!.lastAt <= 5_000) continue
    if (opts.state && now === undefined) continue
    flushTools(session)
  }
  return out
}

export function formatEvent(event: BoardEvent | ActivityLine): string
export function formatEvent(event: BoardEvent | ActivityLine, up: UpContext): LogEntry | undefined
export function formatEvent(event: BoardEvent | ActivityLine, up?: UpContext): string | LogEntry | undefined {
  if (!("data" in event)) return formatActivity(event, up)
  const t = timeOf(event.ts)
  const d = event.data as Record<string, any>
  const value = (raw: unknown, max?: number) => logText(raw, max, up?.secrets)
  const id = value(d.id)
  const role = value(d.role)
  const card = value(up?.card)
  const cause = () => `${value(d.cause?.kind) || "unknown"} ${value(d.cause?.message)}`.trimEnd()
  const label = (id: string, kind: string, domain: string) => {
    const details = [value(kind), value(up?.domainTitle(domain))].filter(Boolean).join(", ")
    return details ? `${id} (${details})` : id
  }
  const entry = (tag: string, message: string, level: LogEntry["level"] = "info"): LogEntry => ({ tag, level, message })
  const configEntry = (message: string, level: LogEntry["level"] = "info") =>
    up ? entry("config", message, level) : `${t} ${message}`
  const list = (raw: unknown) => Array.isArray(raw) ? raw.map((item) => logText(item, 100, up?.secrets)).join(", ") : ""
  switch (event.type) {
    case "config_reloaded": {
      const changed = list(d.changed)
      const row = configEntry(`config reloaded: ${d.recovered === true && !changed ? "recovered (no changes)" : changed}`)
      return up && !shown("config", up) ? undefined : row
    }
    case "settings_saved":
      return configEntry("Settings changed")
    case "config_reload_failed": {
      const row = configEntry(`config reload failed: ${logText(d.error, 300, up?.secrets)} (last good config kept)`, "warn")
      return up && !shown("config", up) ? undefined : row
    }
    case "agents_changed": {
      const models = Array.isArray(d.models) ? d.models.filter((item) => typeof item === "string" && item) : []
      const hint = models.length ? " (run opencode reload or restart openboard up if a model changed)" : ""
      const row = configEntry(`agent files changed: ${list(d.files)}${hint}`)
      return up && !shown("config", up) ? undefined : row
    }
    case "filed":
      if (up && !shown("flow", up)) return undefined
      if (!up) return `${t} ${d.by?.role ?? "owner"} filed ${d.id}`
      if (typeof d.handoff?.from === "string")
        return entry("handoff", `${label(value(d.handoff.from), up.source?.kind ?? "", up.source?.domain ?? "")} → ${label(id, up.target?.kind ?? "", up.target?.domain ?? "")}`)
      return entry("flow", `filed ${id} ${value(d.kind)} “${value(d.title, typeof d.title === "string" ? d.title.length : 300)}” by ${value(d.by?.role) || "owner"}`)
    case "claimed": {
      const step = value(d.step)
      const who = value(d.lease?.role || d.role)
      if (up && rank(up.level) !== "verbose") return undefined
      const claim = `${who ? `${who} ` : ""}claimed ${id}${step ? ` (${step})` : ""}`
      return up ? entry("flow", claim, "verbose") : `${t} ${who || "?"} claimed ${d.id}`
    }
    case "released":
      if (up && !shown("flow", up) && rank(up.level) !== "verbose") return undefined
      return up ? entry("flow", `released ${id}`, "verbose") : `${t} released ${d.id}`
    case "advanced":
    case "held": {
      if (event.type === "advanced" && typeof d.reason === "string" && d.reason) {
        if (up && !shown("flow", up)) return undefined
        const who = value(up?.sentTo)
        const sent = `↩ ${id} sent back${who ? ` to ${who}` : ""}: “${value(d.reason, 160)}”`
        return up ? entry("flow", sent) : `${t} ${sent}`
      }
      const reason = event.type === "held" && d.reason ? value(d.reason, 160) : ""
      const needs = event.type === "held" || d.phase === "awaiting_approval" || d.phase === "held"
      const phase = d.phase === "awaiting_approval" ? "approval needed from you" : value(d.phase ?? d.status ?? event.type)
      const blockers = d.pending?.reason?.blockers
      const suffix = Array.isArray(blockers) && blockers.length
        ? ` · ${blockers.map((blocker) => value(blockerText(blocker, event.ts), 200)).join(" / ")}` : ""
      if (!up) return (reason ? `${t} ${value(d.id)} held: ${reason}` : `${t} ${d.id} ${event.type}`) + suffix
      if (event.type === "advanced" && d.phase === "queued" && rank(up.level) !== "verbose") return undefined
      if (!needs && !shown("flow", up)) return undefined
      return entry("flow", `${id} · ${phase}${reason ? `: ${reason}` : ""}${suffix}`, needs ? "info" : "info")
    }
    case "decided":
      if (up && !shown("flow", up)) return undefined
      return up ? entry("flow", `${id} decided${d.via ? ` via ${value(d.via)}` : ""}`) : `${t} decided`
    case "requeued":
      if (up && !shown("flow", up)) return undefined
      return up ? entry("flow", `${id} requeued by owner`) : `${t} ${d.id} requeued by owner`
    case "runner_fallback":
      return up ? entry("runner", value(d.message), "warn") : `${t} ${value(d.message)}`
    case "runner_provider_resumed":
    case "runner_provider_paused":
      return up ? undefined : ""
    case "runner_started":
      if (d.session === null) return up ? undefined : ""
      if (up && rank(up.level) !== "verbose") return undefined
      return up ? entry("runner", `${role} started${card ? ` ${card}` : ""} (${value(d.session)})`, "verbose")
        : `${t} runner ${d.role} started (${d.session})`
    case "runner_stopped": {
      if (d.retrying === true) return up ? undefined : ""
      const diag = d.diag as RunnerDiag | undefined
      if (diag && ["failed", "idle", "limit"].includes(d.outcome)) {
        const failed = d.outcome === "failed"
        const action = failed ? "failed" : d.outcome === "idle" ? "timed out" : "hit the step limit"
        const kind = value(d.cause?.kind) || (failed ? "unknown" : d.outcome)
        const status = typeof d.cause?.status === "number" && d.cause.status >= 400 ? ` (${d.cause.status})` : ""
        const detail = value(runnerDiagDetail(diag))
        const reason = kind === "no_progress" ? "" : value(d.cause?.message, !up || rank(up.level) === "verbose" ? 300 : 48)
        const session = value(d.session)
        const next = kind === "no_progress" ? ` · next: ${session ? `opencode session export ${session}` : "openboard status"}` : ""
        let start = `${role} ${action} after ${duration(diag.duration_ms)}: ${kind}${status} (${detail})${reason ? ` · ${reason}` : ""}`
        const room = 157
        const replyMark = " · reply «»"
        if (up && rank(up.level) !== "verbose" && start.length + next.length > room) start = clip(start, Math.max(0, room - next.length))
        const reply = value(diag.reply, up ? Math.max(0, room - start.length - next.length - replyMark.length) : 160)
        const message = `✗ ${start}${reply ? ` · reply «${reply}»` : ""}${next}`
        return up ? entry("runner", message, failed ? "error" : "warn") : `${t} ${message}`
      }
      if (!up) {
        const c = d.cause
        if (d.outcome === "failed")
          return `${t} ✗ ${role} failed: ${value(c?.kind) || "unknown"}${typeof c?.status === "number" && c.status >= 400 ? ` (${value(c.status)})` : ""} ${value(c?.message)}`.trim()
        return `${t} runner ${d.role} stopped: ${d.reason} (${d.outcome})`
      }
      if (d.reason === "idle") return entry("runner", `✗ ${role} timed out: no activity${typeof d.idle_seconds === "number" ? ` for ${value(d.idle_seconds)}s` : ""}`, "warn")
      if (d.reason === "step_limit") return entry("runner", `✗ ${role} hit the ${typeof d.limit === "number" ? `${value(d.limit)} ` : ""}step limit`, "warn")
      if (d.outcome === "failed") return entry("runner", `✗ ${role} failed: ${cause()}`, "error")
      const details = [value(d.outcome)]
      if (typeof d.steps === "number") details.push(stepPhrase(d.steps))
      if (up.elapsed !== undefined) details.push(value(duration(up.elapsed)))
      if (rank(up.level) !== "verbose") return undefined
      return entry("runner", [`${role} done${card ? ` ${card}` : ""}`, ...details.filter(Boolean)].join(" · "), "verbose")
    }
    case "runner_suspended":
      if (String(d.reason ?? "").startsWith("Needs you:")) return up ? entry("runner", value(d.reason, 1000), "error") : `${t} ${value(d.reason, 1000)}`
      if (d.cause?.kind === "auth" && d.cause?.provider && Array.isArray(d.loginRoles)) {
        const names = d.loginRoles.filter((item: unknown): item is string => typeof item === "string")
        const line = loginNeededLine(String(d.cause.provider), names)
        return up ? entry("runner", line, "error") : `${t} ${line}`
      }
      const when = value(localTime(String(d.until ?? "")))
      return up ? entry("runner", `${role} suspended${when ? ` until ${when}` : ""}: ${cause()}`, "error")
        : `${t} ${suspensionLine(String(d.role ?? ""), Number(d.failures ?? 0), String(d.until ?? ""), d.cause)}`
    case "runner_tool":
      return up ? undefined : ""
    case "runner_resumed":
      if (up && !shown("flow", up)) return undefined
      if (d.via === "login_refreshed") return up ? entry("runner", `login refreshed: resuming ${role}`) : `${t} login refreshed: resuming ${d.role}`
      return up ? entry("runner", `${role} resumed (${value(d.via) || "owner"})`)
        : `${t} runner ${d.role} resumed (${d.via ?? "owner"})`
    case "runner_usage_stopped":
      const amount = d.key === "cost" ? (n: unknown) => n : (n: unknown) => typeof n === "number" ? formatTokenCount(n) : n
      return up ? entry("runner", `usage stop: ${value(d.key)} reached ${value(amount(d.limit))} (used ${value(amount(d.used))}). Resume with openboard runner resume usage`, "error")
        : `${t} usage stop ${d.key} reached ${amount(d.limit)} (used ${amount(d.used)})`
    case "runner_usage_resumed":
      return up ? entry("runner", "usage stop resumed")
        : `${t} usage stop resumed (${d.via ?? "owner"})`
    case "runner_breaker_tripped":
      return up ? entry("runner", `breaker tripped at ${value(d.count)} (${cause()}). Resume with openboard runner resume ${role}`, "error")
        : `${t} runner breaker tripped at ${d.count}: openboard runner resume ${d.role}`
    case "runner_breaker_reset":
      return up ? entry("runner", `${role} breaker reset`)
        : `${t} runner breaker reset ${d.role ?? ""}`.trim()
    case "runner_model":
      if (!up) return `${t} runner ${d.role} model ${d.kind ?? "unknown"}: ${d.message ?? ""}`.trim()
      return d.kind === "mismatch" ? entry("runner", `${role} model mismatch: ${value(d.message)}`.trimEnd(), "error") : undefined
    case "runner_refused":
      return up ? entry("runner", `runner refused: ${cause()}`, "error")
        : `${t} runner refused: ${d.cause?.kind ?? "unknown"} ${d.reason ?? ""}`.trim()
    case "server_started":
      if (up && !shown("flow", up)) return undefined
      return up ? entry("up", `server ready · runner ${value(d.runner)}${d.why ? ` (${value(d.why)})` : ""}`)
        : `${t} server started pid ${d.pid} runner ${d.runner} (${d.why})`
    case "inbox_applied":
      if (up && d.action === "chat") return
      if (up && !shown("flow", up)) return undefined
      return up ? entry("inbox", [value(d.action), value(d.result?.id), d.via ? `via ${value(d.via)}` : ""].filter(Boolean).join(" ")) : `${t} inbox_applied`
    case "inbox_refused":
      if (up && d.action === "chat") return
      if (up && !shown("flow", up)) return undefined
      return up ? entry("inbox", `rejected${d.id ? ` ${value(d.id)}` : ""}: ${value(d.error?.code) || "unknown"}`, "warn") : `${t} inbox_refused`
    default:
      return up ? undefined : `${t} ${event.type}`
  }
}
