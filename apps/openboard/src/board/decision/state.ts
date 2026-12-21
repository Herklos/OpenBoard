export type DecisionAction = "approve" | "reject"
export type DecisionKind = "idle" | "queued" | "slow" | "offline" | "refused"
export type Decision = { kind: DecisionKind; action: DecisionAction; reason?: string }

export type DecisionInboxItem = {
  requestId?: string
  action?: string
  targetId?: string
  state?: string
  ageMs?: number
}

export type DecisionRefused = {
  action: string
  target: string
  message: string
  code: string
  ageMs: number
}

const CHANGED = new Set(["stale_approval", "card_changed", "not_awaiting_approval"])
const DECISIONS = new Set<DecisionAction>(["approve", "reject"])

function isDecision(action: string | undefined): action is DecisionAction {
  return action === "approve" || action === "reject"
}

function reasonOf(row: DecisionRefused): string {
  if (CHANGED.has(row.code)) return "The card changed before your decision arrived."
  if (row.message) return row.message
  return "The board refused it."
}

function superseded(items: DecisionInboxItem[], id: string, ageMs: number): boolean {
  return items.some((row) =>
    (row.state === "done" || row.state === "queued") &&
    row.targetId === id &&
    isDecision(row.action) &&
    typeof row.ageMs === "number" &&
    row.ageMs < ageMs)
}

export function decisionOf(input: {
  id: string
  items: DecisionInboxItem[]
  refused: DecisionRefused[]
  writerAlive: boolean
  sentAt?: number
  awaiting?: boolean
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
  const sentAge = input.sentAt == null ? null : input.now - input.sentAt
  const hit = input.awaiting === false ? undefined : input.refused
    .filter((row) => row.target === input.id && DECISIONS.has(row.action as DecisionAction) && row.ageMs <= 600000)
    .filter((row) => sentAge == null || row.ageMs <= sentAge)
    .filter((row) => !superseded(input.items, input.id, row.ageMs))
    .sort((a, b) => a.ageMs - b.ageMs)[0]
  if (hit && isDecision(hit.action)) return { kind: "refused", action: hit.action, reason: reasonOf(hit) }
  return { kind: "idle", action: "approve" }
}
