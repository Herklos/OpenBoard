import { extractCause, makeCause, sanitizeProviderText, type Cause, type RunnerDiag, type TokenUse } from "../cause.ts"
import type { ActiveSession } from "./types.ts"

const TOKEN_KEYS = ["input", "output", "reasoning"] as const

export function promptErrorText(value: unknown): string | undefined {
  const cause = extractCause(value)
  if (cause?.message && cause.kind !== "unknown") return cause.message
  if (value instanceof Error && value.message) return value.message
  if (!value || typeof value !== "object" || !("error" in value)) return
  const error = (value as { error?: unknown }).error
  if (!error || typeof error !== "object" || !("message" in error)) return
  return typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message : undefined
}

export function quietStartDetail(session: ActiveSession, diag: RunnerDiag, model?: string): string {
  if (diag.claimed || diag.steps !== 0 || diag.duration_ms > 1000) return ""
  const card = session.intended ?? session.card
  const bits = [
    card ? `card ${card}` : "",
    `agent ${session.role}`,
    `model ${model || session.model || "unknown"}`,
    session.promptError ? `prompt error «${sanitizeProviderText(session.promptError, 200)}»` : "",
  ].filter(Boolean)
  return bits.length ? ` · ${bits.join(" · ")}` : ""
}

export function sessionUsage(facts: unknown): { model?: string; tokens?: TokenUse; cost?: number } {
  const info = sessionInfo(facts)
  if (!info) return {}
  const out: { model?: string; tokens?: TokenUse; cost?: number } = {}
  const model = info.model
  if (typeof model === "string" && model) out.model = model
  else if (model && typeof model === "object") {
    const named = model as { providerID?: unknown; id?: unknown }
    if (typeof named.providerID === "string" && typeof named.id === "string") out.model = `${named.providerID}/${named.id}`
  }
  if (typeof info.cost === "number") out.cost = info.cost
  const raw = info.tokens
  if (raw && typeof raw === "object") {
    const source = raw as Record<string, unknown>
    const tokens: TokenUse = {}
    for (const key of TOKEN_KEYS) if (typeof source[key] === "number") tokens[key] = source[key]
    const cache = source.cache
    if (cache && typeof cache === "object") {
      const pair = cache as { read?: unknown; write?: unknown }
      if (typeof pair.read === "number") tokens.cache_read = pair.read
      if (typeof pair.write === "number") tokens.cache_write = pair.write
    }
    if (Object.keys(tokens).length) out.tokens = tokens
  }
  return out
}

export function sessionInfo(facts: unknown): Record<string, unknown> | undefined {
  if (!facts || typeof facts !== "object") return
  const bag = facts as Record<string, unknown>
  const get = bag.get
  if (get && typeof get === "object") {
    const row = get as Record<string, unknown>
    const data = row.data
    if (data && typeof data === "object" && ("tokens" in data || "cost" in data || "model" in data)) return data as Record<string, unknown>
    return row
  }
  if ("tokens" in bag || "cost" in bag || "model" in bag) return bag
}

export const sameProvider = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

export function denialCause(pending: { action: string; resource: string }): Cause {
  const cause = makeCause("permission_denied", pending.resource || pending.action || "permission denied")
  if (pending.action) cause.action = pending.action
  if (pending.resource) cause.resource = pending.resource
  return cause
}
