// Provider error text is untrusted data. It is cut, stripped and redacted before it reaches the journal.
export type CauseKind = "provider_error" | "quota" | "auth" | "model_unavailable" | "model_mismatch" | "sandbox" | "read_only" | "start_failed" | "worktree_failed" | "no_progress" | "idle" | "limit" | "permission_pending" | "permission_denied" | "unknown"

const HINTS: Record<CauseKind, string> = {
  permission_denied: "ajoute la commande aux règles shell de l'agent dans .opencode/agents ou à `sandbox.allow_read` si c'est une lecture",
  permission_pending: "réponds à la demande, ou ajoute une règle allow pour cette commande",
  quota: "attendre ou changer de modèle",
  auth: "vérifie l'identifiant du fournisseur avec openboard doctor",
  model_unavailable: "choisis un modèle que le fournisseur propose",
  model_mismatch: "aligne le modèle de l'agent sur celui qui est configuré, ou mets runner.require_configured_model à false",
  sandbox: "openboard doctor",
  read_only: "un autre processus tient le journal: arrête-le, puis relance opencode",
  start_failed: "relis la cause, puis relance avec openboard runner resume ou board_runner_resume",
  worktree_failed: "libère le chemin ou la branche, puis relance: la fiche reste éligible",
  no_progress: "la session n'a pas avancé de record: corrige la tâche ou le skill",
  idle: "la session n'a rien produit: augmente idle_stop_seconds ou réduis le travail d'une étape",
  limit: "la session a atteint max_steps_per_session: augmente la limite ou découpe le travail",
  provider_error: "le texte du fournisseur est une donnée: corrige le compte ou change de modèle",
  unknown: "la cause n'est pas disponible: relis openboard tail",
}

export function causeHint(kind: CauseKind): string {
  return HINTS[kind]
}

/** One sentence for Needs you, status, board_status and tail. */
export function causeDetail(cause?: Pick<Cause, "kind" | "action" | "resource" | "message">): string {
  const kind = cause?.kind ?? "unknown"
  const resource = cause?.resource ? sanitizeProviderText(cause.resource, 80) : cause?.message ? sanitizeProviderText(cause.message, 80) : ""
  const action = cause?.action ? sanitizeProviderText(cause.action, 40) : ""
  return action ? `${kind}: ${action}${resource ? ` «${resource}»` : ""}` : kind
}

export function breakerLine(role: string, count: number, cause?: Pick<Cause, "kind" | "action" | "resource" | "message">): string {
  return `runner breaker: ${count} failures today (${causeDetail(cause)}). Resume with openboard runner resume ${role}.`
}

export function suspensionLine(role: string, failures: number, until: string, cause?: Pick<Cause, "kind" | "action" | "resource" | "message">): string {
  const clock = /T(\d{2}:\d{2})/.exec(until)
  const when = clock ? `${clock[1]} UTC` : until
  return `runner suspended: role ${role} after ${failures} failures (${causeDetail(cause)}), resume at ${when} or with openboard runner resume (board_runner_resume). Fix: ${causeHint(cause?.kind ?? "unknown")}`
}
export type Cause = {
  kind: CauseKind; message: string; status?: number; code?: string; configured?: string; actual?: string
  tool?: string; action?: string; resource?: string
}

const QUOTA_CODES = new Set([
  "insufficient_quota", "rate_limit_exceeded", "billing_hard_limit_reached",
  "subscription_sharing_usage_limit_exceeded", "quota_exceeded",
])
const AUTH_CODES = new Set(["invalid_api_key", "invalid_authentication", "authentication_error", "unauthorized"])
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

export function sanitizeProviderText(raw: string, max = 300): string {
  const clean = raw.replace(/[\u0000-\u001F\u007F]/g, "")
  const redacted = clean
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_\-]{4,}\b/g, "[redacted]")
    .replace(/\b[a-fA-F0-9]{32,}\b/g, "[redacted]")
    .replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "[redacted]")
  return redacted.length > max ? redacted.slice(0, max) : redacted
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

type Found = { status?: number; code?: string; message?: string }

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
    return
  }
  const o = value as Record<string, unknown>
  const status = [o.status, o.statusCode].find((n) => typeof n === "number" && n >= 100 && n <= 599) as number | undefined
  if (found.status === undefined && status !== undefined) found.status = status
  if (found.code === undefined && typeof o.code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(o.code)) found.code = o.code
  if (found.message === undefined && typeof o.message === "string") found.message = o.message
  for (const key of ["error", "data", "info", "body", "response", "waited", "failed", "extra", "messages", "parts", "context", "get", "retry"]) {
    if (key in o) take(found, o[key], depth + 1)
  }
  if (Array.isArray(value)) for (const item of value.slice(0, 30)) take(found, item, depth + 1)
}

/** A cause only when a status or a structured code is present. A free string alone is not a cause. */
export function extractCause(value: unknown): Cause | undefined {
  const found: Found = {}
  take(found, value, 0)
  if (found.status === undefined && found.code === undefined) return undefined
  const kind = classifyCause(found.status, found.code)
  return makeCause(kind, found.message ?? kind, found.status, found.code)
}

export function unknownCause(): Cause {
  return { ...UNKNOWN }
}
