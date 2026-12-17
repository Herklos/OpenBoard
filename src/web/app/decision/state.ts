import type { InboxItem } from "../data.ts"
import type { RefusedFile } from "../rejected/model.ts"

export type DecisionAction = "approve" | "reject"
export type DecisionKind = "idle" | "queued" | "slow" | "offline" | "refused"
export type Decision = { kind: DecisionKind; action: DecisionAction; reason?: string }

const CHANGED = new Set(["stale_approval", "card_changed", "not_awaiting_approval"])
const DECISIONS = new Set<DecisionAction>(["approve", "reject"])

function isDecision(action: string | undefined): action is DecisionAction {
  return action === "approve" || action === "reject"
}

function reasonOf(row: RefusedFile): string {
  if (CHANGED.has(row.code)) return "The card changed before your decision arrived."
  if (row.message) return row.message
  return "The board refused it."
}

export function decisionOf(input: {
  id: string
  items: InboxItem[]
  refused: RefusedFile[]
  writerAlive: boolean
  sentAt?: number
  now: number
}): Decision {
  const queued = input.items
    .filter((row) => row.state === "queued" && row.targetId === input.id && isDecision(row.action))
    .sort((a, b) => (a.ageMs ?? 0) - (b.ageMs ?? 0))[0]
  if (queued && isDecision(queued.action)) {
    const age = typeof queued.ageMs === "number" ? queued.ageMs : input.sentAt == null ? 0 : Math.max(0, input.now - input.sentAt)
    if (!input.writerAlive) return { kind: "offline", action: queued.action }
    if (age >= 10000) return { kind: "slow", action: queued.action }
    return { kind: "queued", action: queued.action }
  }
  const hit = input.refused
    .filter((row) => row.target === input.id && DECISIONS.has(row.action as DecisionAction) && row.ageMs <= 600000)
    .sort((a, b) => a.ageMs - b.ageMs)[0]
  if (hit && isDecision(hit.action)) return { kind: "refused", action: hit.action, reason: reasonOf(hit) }
  return { kind: "idle", action: "approve" }
}
