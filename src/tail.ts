import { stripVTControlCharacters } from "node:util"
import { loginNeededLine, runnerDiagDetail, sanitizeProviderText, suspensionLine, type RunnerDiag } from "./cause.ts"
import { localTime } from "./clock.ts"
import type { BoardEvent } from "./events.ts"
import { clip } from "./text.ts"

const timeOf = (ts: string) => /^(\d{4}-\d{2}-\d{2}T)?(\d{2}:\d{2}:\d{2})/.exec(ts)?.[2] ?? ts

export function repeatedAgentChange(mark: { files: string; at: number } | undefined, files: unknown, at: number, windowMs = 1500): { skip: boolean; mark: { files: string; at: number } } {
  const key = Array.isArray(files) ? files.map((item) => String(item)).sort().join("\0") : ""
  const skip = !!mark && mark.files === key && at >= mark.at && at - mark.at < windowMs
  return { skip, mark: skip && mark ? mark : { files: key, at } }
}

export function logText(value: unknown, max = 300, secrets: readonly string[] = []): string {
  let text = typeof value === "string" || typeof value === "number" ? String(value) : ""
  text = stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "[redacted]")
  return sanitizeProviderText(text, max)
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
  elapsed?: number
  runnerClaim?: boolean
  source?: RecordLabel
  domainTitle: (name: string) => string
  secrets: readonly string[]
}

function authProvider(event: BoardEvent): string | undefined {
  if (event.type !== "runner_suspended") return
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

export function formatEvent(event: BoardEvent): string
export function formatEvent(event: BoardEvent, up: UpContext): LogEntry | undefined
export function formatEvent(event: BoardEvent, up?: UpContext): string | LogEntry | undefined {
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
      return configEntry(`config reloaded: ${d.recovered === true && !changed ? "recovered (no changes)" : changed}`)
    }
    case "config_reload_failed":
      return configEntry(`config reload failed: ${logText(d.error, 300, up?.secrets)} (last good config kept)`, "warn")
    case "agents_changed": {
      const models = Array.isArray(d.models) ? d.models.filter((item) => typeof item === "string" && item) : []
      const hint = models.length ? " (run opencode reload or restart openboard up if a model changed)" : ""
      return configEntry(`agent files changed: ${list(d.files)}${hint}`)
    }
    case "filed":
      if (!up) return `${t} ${d.by?.role ?? "owner"} filed ${d.id}`
      if (typeof d.handoff?.from === "string")
        return entry("handoff", `${label(value(d.handoff.from), up.source?.kind ?? "", up.source?.domain ?? "")} → ${label(id, up.target?.kind ?? "", up.target?.domain ?? "")}`)
      return entry("flow", `filed ${id} ${value(d.kind)} “${value(d.title, 60)}” by ${value(d.by?.role) || "owner"}`)
    case "claimed": {
      const step = value(d.step)
      return up ? entry("flow", `${value(d.lease?.role) || "?"} claimed ${id}${step ? ` (${step})` : ""}`, up.runnerClaim ? "info" : "verbose")
        : `${t} ${d.lease?.role ?? "?"} claimed ${d.id}`
    }
    case "released":
      return up ? entry("flow", `released ${id}`, "verbose") : `${t} released ${d.id}`
    case "advanced":
    case "held": {
      if (event.type === "advanced" && typeof d.reason === "string" && d.reason) {
        const sent = `sent back${typeof d.loops === "number" ? ` (round ${d.loops})` : ""}: ${value(d.reason, 160)}`
        return up ? entry("flow", `${id} · ${sent}`) : `${t} ${d.id} · ${sent}`
      }
      const reason = event.type === "held" && d.reason ? value(d.reason, 160) : ""
      const phase = d.phase === "awaiting_approval" ? "approval needed from you" : value(d.phase ?? d.status ?? event.type)
      if (!up) return reason ? `${t} ${value(d.id)} held: ${reason}` : `${t} ${d.id} ${event.type}`
      return entry("flow", `${id} · ${phase}${reason ? `: ${reason}` : ""}`)
    }
    case "decided":
      return up ? entry("flow", `${id} decided${d.via ? ` via ${value(d.via)}` : ""}`) : `${t} decided`
    case "requeued":
      return up ? entry("flow", `${id} requeued by owner`) : `${t} ${d.id} requeued by owner`
    case "runner_started":
      return up ? entry("runner", `${role} started${card ? ` ${card}` : ""} (${value(d.session)})`)
        : `${t} runner ${d.role} started (${d.session})`
    case "runner_stopped": {
      const diag = d.diag as RunnerDiag | undefined
      if (diag && ["failed", "idle", "limit"].includes(d.outcome)) {
        const failed = d.outcome === "failed"
        const action = failed ? "failed" : d.outcome === "idle" ? "timed out" : "hit the step limit"
        const kind = value(d.cause?.kind) || (failed ? "unknown" : d.outcome)
        const status = typeof d.cause?.status === "number" && d.cause.status >= 400 ? ` (${d.cause.status})` : ""
        const detail = value(runnerDiagDetail(diag))
        const reason = kind === "no_progress" ? "" : value(d.cause?.message, up ? 48 : 300)
        const session = value(d.session)
        const next = kind === "no_progress" ? ` · next: ${session ? `opencode session export ${session}` : "openboard status"}` : ""
        let start = `${role} ${action} after ${duration(diag.duration_ms)}: ${kind}${status} (${detail})${reason ? ` · ${reason}` : ""}`
        const room = 159
        const replyMark = " · reply «»"
        if (up && start.length + next.length > room) start = clip(start, Math.max(0, room - next.length))
        const reply = value(diag.reply, up ? Math.max(0, room - start.length - next.length - replyMark.length) : 160)
        const message = `${start}${reply ? ` · reply «${reply}»` : ""}${next}`
        return up ? entry("runner", message, failed ? "error" : "warn") : `${t} runner ${message}`
      }
      if (!up) {
        const c = d.cause
        if (d.outcome === "failed")
          return `${t} runner ${role} failed: ${value(c?.kind) || "unknown"}${typeof c?.status === "number" && c.status >= 400 ? ` (${value(c.status)})` : ""} ${value(c?.message)}`.trim()
        return `${t} runner ${d.role} stopped: ${d.reason} (${d.outcome})`
      }
      if (d.reason === "idle") return entry("runner", `${role} timed out: no activity${typeof d.idle_seconds === "number" ? ` for ${value(d.idle_seconds)}s` : ""}`, "warn")
      if (d.reason === "step_limit") return entry("runner", `${role} hit the ${typeof d.limit === "number" ? `${value(d.limit)} ` : ""}step limit`, "warn")
      if (d.outcome === "failed") return entry("runner", `${role} failed: ${cause()}`, "error")
      const details = [value(d.outcome)]
      if (typeof d.steps === "number") details.push(`${value(d.steps)} steps`)
      if (up.elapsed !== undefined) details.push(value(duration(up.elapsed)))
      return entry("runner", [`${role} done${card ? ` ${card}` : ""}`, ...details.filter(Boolean)].join(" · "))
    }
    case "runner_suspended":
      if (d.cause?.kind === "auth" && d.cause?.provider && Array.isArray(d.loginRoles)) {
        const names = d.loginRoles.filter((item: unknown): item is string => typeof item === "string")
        const line = loginNeededLine(String(d.cause.provider), names)
        return up ? entry("runner", line, "error") : `${t} ${line}`
      }
      return up ? entry("runner", `${role} suspended until ${value(localTime(String(d.until ?? "")))}: ${cause()}`, "error")
        : `${t} ${suspensionLine(String(d.role ?? ""), Number(d.failures ?? 0), String(d.until ?? ""), d.cause)}`
    case "runner_tool":
      return up ? undefined : ""
    case "runner_resumed":
      if (d.via === "login_refreshed") return up ? entry("runner", `login refreshed: resuming ${role}`) : `${t} login refreshed: resuming ${d.role}`
      return up ? entry("runner", `${role} resumed (${value(d.via) || "owner"})`)
        : `${t} runner ${d.role} resumed (${d.via ?? "owner"})`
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
      return up ? entry("up", `server ready · runner ${value(d.runner)}${d.why ? ` (${value(d.why)})` : ""}`)
        : `${t} server started pid ${d.pid} runner ${d.runner} (${d.why})`
    case "inbox_applied":
      if (up && d.action === "chat") return
      return up ? entry("inbox", [value(d.action), value(d.result?.id), d.via ? `via ${value(d.via)}` : ""].filter(Boolean).join(" ")) : `${t} inbox_applied`
    case "inbox_refused":
      if (up && d.action === "chat") return
      return up ? entry("inbox", `rejected: ${value(d.error?.code) || "unknown"}`, "warn") : `${t} inbox_refused`
    default:
      return up ? undefined : `${t} ${event.type}`
  }
}
