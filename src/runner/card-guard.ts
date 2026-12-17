import type { Cause } from "../cause.ts"

const PROVIDER = new Set(["auth", "quota", "model_unavailable", "start_failed"])

export function isCardScopedFailure(cause: Cause | undefined, reason: string): boolean {
  if (reason === "start_failed" || (cause?.kind && PROVIDER.has(cause.kind))) return false
  return true
}

export function cardFailureSignature(cause: Cause | undefined, reason: string): string {
  if (cause?.kind === "permission_denied") return `permission_denied:${cause.action ?? ""}:${cause.resource ?? ""}`
  const kind = cause?.kind ?? reason
  const message = (cause?.message ?? "").replace(/\s+/g, " ").trim().toLowerCase()
  return `${kind}:${message}`
}

type EventLike = { type: string; data: Record<string, unknown> }

export function consecutiveCardFailures(events: readonly EventLike[], cardId: string, signature: string): number {
  let count = 0
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    const data = event.data
    const id = typeof data.record === "string" ? data.record : typeof data.id === "string" ? data.id : ""
    if (id !== cardId) continue
    if (event.type === "requeued" || event.type === "advanced" || event.type === "held" || event.type === "cancelled") break
    if (event.type === "runner_stopped" && data.outcome === "advanced") break
    if (event.type !== "runner_stopped" || data.outcome !== "failed" || data.retrying === true) continue
    const cause = data.cause as Cause | undefined
    const reason = typeof data.reason === "string" ? data.reason : ""
    if (cardFailureSignature(cause, reason) !== signature) break
    count++
  }
  return count
}
