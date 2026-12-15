import { localTime, utcTime } from "./clock.ts"
import { clip } from "./text.ts"

export function stripVTControlCharacters(text: string): string {
  let out = ""
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code !== 0x1b && code !== 0x9b) { out += text[i]; continue }
    if (code === 0x9b) {
      i++
      while (i < text.length && text.charCodeAt(i) < 0x40) i++
      continue
    }
    const next = text[i + 1]
    if (next === "[" || next === "]") {
      const osc = next === "]"
      i += 2
      while (i < text.length) {
        const at = text.charCodeAt(i)
        if (at === 0x07) break
        if (at === 0x1b && text[i + 1] === "\\") { i++; break }
        if (!osc && at >= 0x40) break
        i++
      }
      continue
    }
    if (i + 1 < text.length) i++
  }
  return out
}

// Provider error text is untrusted data. It is cut, stripped and redacted before it reaches the journal.
export type CauseKind = "provider_error" | "quota" | "auth" | "model_unavailable" | "model_mismatch" | "sandbox" | "read_only" | "start_failed" | "worktree_failed" | "no_progress" | "idle" | "limit" | "permission_pending" | "permission_denied" | "unknown"

export const HINTS: Record<CauseKind, string> = {
  permission_denied: "add the command to the agent's shell rules in .opencode/agents, or to `sandbox.allow_read` if it is a read",
  permission_pending: "answer the request, or add an allow rule for this command",
  quota: "wait, or switch to another model",
  auth: "the provider login expired or is invalid: run `openboard login <provider>`",
  model_unavailable: "set another model: in .opencode/agents/<role>.md, then run `opencode reload`; the role resumes by itself once the model changes",
  model_mismatch: "set the agent's model to the configured one, or set runner.require_configured_model to false",
  sandbox: "openboard doctor",
  read_only: "another process holds the journal: stop it, then restart opencode",
  start_failed: "read the cause, then restart with openboard runner resume or board_runner_resume",
  worktree_failed: "free the path or the branch, then retry: the card stays eligible",
  no_progress: "openboard status, then opencode session export <session>",
  idle: "the session produced nothing: raise idle_stop_seconds or shrink the work of one step",
  limit: "the session reached max_steps_per_session: raise the limit or split the work",
  provider_error: "the provider's text is data: fix the account or switch to another model",
  unknown: "the cause is not available: read openboard tail",
}

export function isQuotaStop(event: { type?: string; causeKind?: string; data?: { cause?: unknown } }): boolean {
  if (event.type !== "runner_stopped") return false
  if (event.causeKind === "quota") return true
  const cause = event.data?.cause
  return !!cause && typeof cause === "object" && (cause as { kind?: unknown }).kind === "quota"
}

export function quotaPauseWhy(role: string, provider: string, until: string): string {
  return `Paused: ${provider} quota reached. Wait until ${localTime(until)}, or switch the ${role}'s model.`
}

/** The provider id in `provider/model`. A fingerprint hash has no slash and is not a model. */
export function modelProvider(model: string | undefined): string {
  if (!model || !model.includes("/")) return ""
  return model.slice(0, model.indexOf("/"))
}

export function causeHint(kind: CauseKind, cause?: Pick<Cause, "provider">): string {
  if (kind === "auth" && cause?.provider) return `${cause.provider} login expired or invalid: run \`openboard login ${cause.provider}\``
  return HINTS[kind]
}

export function loginNeededLine(provider: string, roles: string[]): string {
  const names = [...new Set(roles)].sort().join(", ")
  return `${provider} login expired or invalid: run \`openboard login ${provider}\` (${names})`
}

export function loginGroups(entries: { role: string; cause?: { kind?: string; provider?: string } }[]): { provider: string; roles: string[] }[] {
  const map = new Map<string, { provider: string; roles: string[] }>()
  for (const { role, cause } of entries) {
    if (cause?.kind !== "auth" || !cause.provider || !role) continue
    const key = cause.provider.toLowerCase()
    const row = map.get(key) ?? { provider: cause.provider, roles: [] }
    row.roles.push(role)
    map.set(key, row)
  }
  return [...map.values()].map((group) => ({ provider: group.provider, roles: [...new Set(group.roles)].sort() }))
}

/** One sentence for Needs you, status, board_status and tail. */
export function causeDetail(cause?: Pick<Cause, "kind" | "action" | "resource" | "message">): string {
  const kind = cause?.kind ?? "unknown"
  const resource = cause?.resource ? sanitizeProviderText(cause.resource, 80) : cause?.message ? sanitizeProviderText(cause.message, 80) : ""
  const action = cause?.action ? sanitizeProviderText(cause.action, 40) : ""
  if (!action && (kind === "auth" || kind === "model_unavailable") && resource) return `${kind}: ${resource}`
  return action ? `${kind}: ${action}${resource ? ` «${resource}»` : ""}` : kind
}

export function breakerLine(role: string, count: number, cause?: Pick<Cause, "kind" | "action" | "resource" | "message">): string {
  return `runner breaker: ${count} failures today (${causeDetail(cause)}). Resume with openboard runner resume ${role}.`
}

export function suspensionLine(role: string, failures: number, until: string, cause?: Pick<Cause, "kind" | "action" | "resource" | "message" | "provider">, pinned = false): string {
  const when = (pinned ? utcTime : localTime)(until)
  return `runner suspended: role ${role}${cause?.kind === "auth" || cause?.kind === "model_unavailable" ? " " : ` after ${failures} failures `}(${causeDetail(cause)}), resume at ${when} or with openboard runner resume (board_runner_resume). Fix: ${causeHint(cause?.kind ?? "unknown", cause)}`
}
export type Cause = {
  kind: CauseKind; message: string; status?: number; code?: string; provider?: string; configured?: string; actual?: string
  tool?: string; action?: string; resource?: string
}

const QUOTA_CODES = new Set([
  "insufficient_quota", "rate_limit_exceeded", "billing_hard_limit_reached",
  "subscription_sharing_usage_limit_exceeded", "quota_exceeded",
])
const AUTH_CODES = new Set(["invalid_grant", "invalid_api_key", "invalid_authentication", "authentication_error", "unauthorized"])
const MODEL_CODES = new Set(["model_not_found", "model_unavailable", "model_not_available"])

export function classifyCause(status?: number, code?: string): CauseKind {
  if (status === 401 || status === 403) return "auth"
  if (status === 402 || status === 429) return "quota"
  if (code && AUTH_CODES.has(code)) return "auth"
  if (code && QUOTA_CODES.has(code)) return "quota"
  if (code && MODEL_CODES.has(code)) return "model_unavailable"
  if (status !== undefined || code) return "provider_error"
  return "unknown"
}

export function sanitizeProviderText(raw: string, max = 300, shortenObjectIds = false): string {
  const clean = stripVTControlCharacters(raw).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
  const redacted = clean
    .replace(/(\b(?:refresh_token|access_token|id_token|client_secret)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;}]+)/gi, "$1[redacted]")
    .replace(/(\bAuthorization["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Basic\s+|Bearer\s+)?[^\s"',;}]+)/gi, "$1[redacted]")
    .replace(/(\bBasic\s+)[A-Za-z0-9+/=]+/gi, "$1[redacted]")
    .replace(/(#t=)[^\s&"']+/g, "$1[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_\-]{4,}\b/g, "[redacted]")
  const target = shortenObjectIds ? redacted.replace(/(?<![\w+/])[\da-f]{40}(?![\w+/=])/gi, (id) => id.slice(0, 7)) : redacted
  return clip(target
    .replace(/\b[a-fA-F0-9]{32,}\b/g, "[redacted]")
    .replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "[redacted]"), max)
}

export function makeCause(kind: CauseKind, message: string, status?: number, code?: string, models?: { configured?: string; actual?: string }): Cause {
  const cause: Cause = { kind, message: sanitizeProviderText(message) }
  if (status !== undefined) cause.status = status
  if (code) cause.code = code
  if (models?.configured) cause.configured = models.configured
  if (models?.actual) cause.actual = models.actual
  return cause
}

const UNKNOWN: Cause = { kind: "unknown", message: "cause not available from opencode" }

type Found = { blocked?: "sandbox" | "permission_denied"; status?: number; code?: string; message?: string; named?: { name: string; message: string }; typed?: { type: string; message: string } }

function take(found: Found, value: unknown, depth: number) {
  if (value === null || value === undefined || depth > 8) return
  if (typeof value === "string") {
    if (value.startsWith("{") || value.startsWith("[")) {
      try { take(found, JSON.parse(value), depth + 1) } catch { /* a message, not a document */ }
    }
    return
  }
  if (typeof value !== "object") return
  if (value instanceof Error) {
    take(found, value.message, depth + 1)
  }
  const o = value as Record<string, unknown>
  const message = objectOf(o.data)?.message ?? o.message
  if (!found.blocked) {
    for (const tag of [o.type, o.kind, o.code, o.name]) {
      if (typeof tag !== "string") continue
      if (/^sandbox/i.test(tag)) found.blocked = "sandbox"
      else if (/^(permission|EACCES$|EPERM$)/i.test(tag)) found.blocked = "permission_denied"
      if (found.blocked) break
    }
  }
  if (!found.named && typeof o.name === "string" && o.name && typeof message === "string")
    found.named = { name: o.name, message }
  if (!found.typed && typeof o.type === "string" && o.type.startsWith("provider.") && typeof message === "string")
    found.typed = { type: o.type, message }
  const status = [o.status, o.statusCode].find((n) => typeof n === "number" && n >= 400 && n <= 599) as number | undefined
  if (found.status === undefined && status !== undefined) found.status = status
  if (found.code === undefined && typeof o.code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(o.code)) found.code = o.code
  if (found.message === undefined && typeof o.message === "string") found.message = o.message
  for (const key of ["error", "data", "info", "body", "response", "waited", "failed", "extra", "messages", "parts", "context", "get", "retry"]) {
    if (key in o) take(found, o[key], depth + 1)
  }
  if (Array.isArray(value)) for (const item of value.slice(-30).reverse()) take(found, item, depth + 1)
}

export function extractCause(value: unknown, providerOnly = false): Cause | undefined {
  const found: Found = {}
  take(found, value, 0)
  const typed = found.typed
  if (found.blocked && !typed) return providerOnly ? undefined
    : makeCause(found.blocked, found.message ?? found.blocked, found.status, found.code)
  if (typed && found.status === undefined) {
    const status = Number(/\((\d{3})\)/.exec(typed.message)?.[1])
    if (status >= 400 && status <= 599) found.status = status
  }
  let kind = classifyCause(found.status, found.code)
  if (typed) kind = typed.type === "provider.auth" ? "auth" : typed.type === "provider.no-route" ? "model_unavailable" : kind === "unknown" ? "provider_error" : kind
  const authText = /invalid_grant|invalid or unknown refresh token|(?:refresh )?token (?:has )?expired|expired (?:refresh )?token/i
  if (kind !== "auth" && !(found.status !== undefined && found.status >= 500) && authText.test(typed?.message ?? found.message ?? "")) kind = "auth"
  if (found.named) {
    const { name } = found.named
    if (name === "ProviderAuthError") kind = "auth"
    else if (/Quota|RateLimit/.test(name)) kind = "quota"
    else if (kind === "unknown") kind = "provider_error"
  }
  if (kind === "unknown") return undefined
  if (providerOnly && !typed && !(found.status && (kind !== "provider_error" || found.status >= 500)) && !QUOTA_CODES.has(found.code ?? "")
    && !AUTH_CODES.has(found.code ?? "") && !MODEL_CODES.has(found.code ?? "") && found.code !== "resource_exhausted"
    && !/^(?:ProviderAuthError|QuotaError|RateLimitError|APIError)$/.test(found.named?.name ?? "")) return undefined
  const cause = makeCause(kind, found.named?.message ?? typed?.message ?? found.message ?? kind, found.status, found.code)
  const provider = /^([A-Za-z][\w.-]{0,30}) request failed/.exec(typed?.message ?? "")?.[1]
  if (provider) cause.provider = provider
  return cause
}

function failedOutcome(value: unknown, depth = 0): boolean {
  if (depth > 6) return false
  if (Array.isArray(value)) return value.slice(-30).some((item) => failedOutcome(item, depth + 1))
  const o = objectOf(value)
  if (!o) return false
  return o.outcome === "failed" || ["waited", "get", "info", "context", "messages", "data"].some((key) => failedOutcome(o[key], depth + 1))
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined
}

function* assistantMessages(value: unknown) {
  const facts = objectOf(value)
  if (!facts) return
  const context = objectOf(facts.context)
  for (const source of [context?.messages ?? facts.context, facts.messages, facts.waited, value]) {
    const messages = Array.isArray(source) ? source : [source]
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = objectOf(messages[i])
      if (message && (message.type ?? objectOf(message.info)?.role ?? message.role) === "assistant") yield message
    }
  }
}

const TERMINAL_FINISHES = new Set(["stop", "end_turn", "length", "content-filter", "error"])

export function sessionFinished(value: unknown): boolean {
  if (failedOutcome(value)) return true
  const facts = objectOf(value)
  if ([facts, objectOf(facts?.get), objectOf(facts?.waited)].some((session) =>
    session?.status === "idle" || objectOf(session?.status)?.type === "idle")) return true
  const message = assistantMessages(value).next().value
  const info = objectOf(message?.info) ?? message
  if (info?.error || message?.error) return true
  return typeof info?.finish === "string" && TERMINAL_FINISHES.has(info.finish)
}

export function lastAssistantText(value: unknown): string | undefined {
  for (const message of assistantMessages(value)) {
    const parts = message.content ?? message.parts
    if (!Array.isArray(parts)) continue
    const text = parts.flatMap((value) => {
      const part = objectOf(value)
      return part?.type === "text" && typeof part.text === "string" ? [part.text] : []
    }).join(" ")
    const reply = sanitizeProviderText(text, 160).trim()
    if (reply) return reply
  }
}

export type TokenUse = { input?: number; output?: number; reasoning?: number; cache_read?: number; cache_write?: number }

export type RunnerDiag = {
  claimed: boolean
  card?: string
  steps: number
  last_tool?: string
  duration_ms: number
  reply?: string
  model?: string
  tokens?: TokenUse
  cost?: number
}

export function runnerDiagDetail(diag: RunnerDiag): string {
  const claim = diag.claimed ? `claimed ${diag.card ?? "a card"}` : diag.last_tool ? "" : "no claim yet"
  return `${diag.steps} ${diag.steps === 1 ? "step" : "steps"}${claim ? `, ${claim}` : ""}${diag.last_tool ? `, last tool ${diag.last_tool}` : ""}`
}

export function unknownCause(): Cause {
  return { ...UNKNOWN }
}
