import { stripVTControlCharacters } from "node:util"
import { sanitizeProviderText, suspensionLine } from "./cause.ts"
import type { BoardEvent } from "./events.ts"

const timeOf = (ts: string) => /^(\d{4}-\d{2}-\d{2}T)?(\d{2}:\d{2}:\d{2})/.exec(ts)?.[2] ?? ts

export function logText(value: unknown, max = 300, secrets: readonly string[] = []): string {
  let text = typeof value === "string" || typeof value === "number" ? String(value) : ""
  text = stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "[redacted]")
  return sanitizeProviderText(text
    .replace(/(\bAuthorization["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Basic\s+|Bearer\s+)?[^\s"',;}]+)/gi, "$1[redacted]")
    .replace(/(\bBasic\s+)[A-Za-z0-9+/=]+/gi, "$1[redacted]")
    .replace(/(#t=)[^\s&"']+/g, "$1[redacted]"), max)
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
  source?: RecordLabel
  domainTitle: (name: string) => string
  secrets: readonly string[]
}

export function formatEvent(event: BoardEvent): string
export function formatEvent(event: BoardEvent, up: UpContext): LogEntry | undefined
export function formatEvent(event: BoardEvent, up?: UpContext): string | LogEntry | undefined {
  const t = timeOf(event.ts)
  const d = event.data as Record<string, any>
  const value = (raw: unknown, max?: number) => up ? logText(raw, max, up.secrets) : ""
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
    case "config_reloaded":
      return configEntry(`config reloaded: ${list(d.changed)}`)
    case "config_reload_failed":
      return configEntry(`config reload failed: ${logText(d.error, 300, up?.secrets)} (last good config kept)`, "warn")
    case "agents_changed":
      return configEntry(`agent files changed: ${list(d.files)} (restart openboard up if a model changed)`)
    case "filed":
      if (!up) return `${t} ${d.by?.role ?? "owner"} filed ${d.id}`
      if (typeof d.handoff?.from === "string")
        return entry("handoff", `${label(value(d.handoff.from), up.source?.kind ?? "", up.source?.domain ?? "")} → ${label(id, up.target?.kind ?? "", up.target?.domain ?? "")}`)
      return entry("flow", `filed ${id} ${value(d.kind)} “${value(d.title, 60)}” by ${value(d.by?.role) || "owner"}`)
    case "claimed":
      return up ? entry("flow", `${value(d.lease?.role) || "?"} claimed ${id}`, "verbose")
        : `${t} ${d.lease?.role ?? "?"} claimed ${d.id}`
    case "released":
      return up ? entry("flow", `released ${id}`, "verbose") : `${t} released ${d.id}`
    case "advanced":
    case "held":
      if (!up) return `${t} ${d.id} ${event.type}`
      return entry("flow", `${id} · ${d.phase === "awaiting_approval" ? "approval needed from you" : value(d.phase ?? d.status ?? event.type)}`)
    case "decided":
      return up ? entry("flow", `${id} decided${d.via ? ` via ${value(d.via)}` : ""}`) : `${t} decided`
    case "requeued":
      return up ? entry("flow", `${id} requeued by owner`) : `${t} ${d.id} requeued by owner`
    case "runner_started":
      return up ? entry("runner", `${role} started${card ? ` ${card}` : ""} (${value(d.session)})`)
        : `${t} runner ${d.role} started (${d.session})`
    case "runner_stopped": {
      if (!up) {
        const c = d.cause
        if (d.outcome === "failed")
          return `${t} runner ${d.role} failed: ${c?.kind ?? "unknown"}${c?.status ? ` (${c.status})` : ""} ${c?.message ?? ""}`.trim()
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
      return up ? entry("runner", `${role} suspended until ${value(d.until)}: ${cause()}`, "error")
        : `${t} ${suspensionLine(String(d.role ?? ""), Number(d.failures ?? 0), String(d.until ?? ""), d.cause)}`
    case "runner_resumed":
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
