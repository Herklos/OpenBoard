import type { ActionResult, BoardSeen, CardEvent } from "@openboard/api"

export function actionErrorMessage(result: Pick<ActionResult, "status" | "sentence" | "outcome">): string | null {
  if (result.status === 200 || result.status === 202) return null
  return result.sentence || result.outcome || "Action failed"
}

export function extractCardSummary(record: Record<string, unknown>): string {
  if (typeof record.goal === "string" && record.goal.trim()) return record.goal.trim()
  if (typeof record.body !== "string") return ""
  return record.body.trim()
}

export function extractAcceptance(record: Record<string, unknown>): { text: string; met: boolean }[] {
  if (!Array.isArray(record.acceptance)) return []
  return record.acceptance.flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const row = item as Record<string, unknown>
    const text = typeof row.text === "string" ? row.text : typeof row.criterion === "string" ? row.criterion : ""
    if (!text.trim()) return []
    return [{ text: text.trim(), met: row.met === true || row.state === "pass" }]
  })
}

export function extractEvidenceFiles(record: Record<string, unknown>): string[] {
  const evidence = record.evidence
  if (!evidence || typeof evidence !== "object") return []
  const files = (evidence as { files?: unknown }).files
  if (!Array.isArray(files)) return []
  return files.flatMap((item) => {
    if (typeof item === "string" && item.trim()) return [item.trim()]
    if (item && typeof item === "object" && typeof (item as { path?: unknown }).path === "string") {
      const path = (item as { path: string }).path.trim()
      return path ? [path] : []
    }
    return []
  })
}

function money(n: number): string {
  if (n !== 0 && Math.abs(n) < 0.01) return `${n < 0 ? "-" : ""}<$0.01`
  return `$${n.toFixed(2)}`
}

function formatTokens(n: number): string {
  const sign = n < 0 ? "-" : ""
  const value = Math.abs(Math.trunc(n))
  if (value < 1000) return `${sign}${value}`
  const tier = value >= 1_000_000 ? 1_000_000 : 1000
  const suffix = tier === 1_000_000 ? "M" : "k"
  const scaled = value / tier
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
  const factor = 10 ** digits
  const shown = Math.round(scaled * factor) / factor
  const body = Number.isInteger(shown) ? String(shown) : shown.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "")
  return `${sign}${body}${suffix}`
}

export function formatUsage(record: Record<string, unknown>): string {
  const usage = record.usage
  if (!usage || typeof usage !== "object") return ""
  const tokens = (usage as { tokens?: unknown }).tokens
  const cost = (usage as { cost_usd?: unknown }).cost_usd
  const parts: string[] = []
  if (typeof tokens === "number" && Number.isFinite(tokens)) parts.push(`${formatTokens(tokens)} tokens`)
  if (typeof cost === "number" && Number.isFinite(cost)) parts.push(money(cost))
  return parts.join(" · ")
}

type CardEventPage = { events: CardEvent[]; next?: number }

export async function fetchOlderCardEvents(
  getPage: (after: number) => Promise<CardEventPage>,
  minSeq: number,
  maxPages = 20,
  startAfter = 0,
): Promise<{ events: CardEvent[]; hasMore: boolean; nextAfter?: number }> {
  const events: CardEvent[] = []
  let after = startAfter
  for (let page = 0; page < maxPages; page++) {
    const nextPage = await getPage(after)
    for (const event of nextPage.events) {
      if (event.seq < minSeq) events.push(event)
    }
    if (nextPage.next !== undefined && nextPage.events.some((event) => event.seq < minSeq)) {
      if (page + 1 >= maxPages) return { events, hasMore: true, nextAfter: nextPage.next }
      after = nextPage.next
      continue
    }
    return { events, hasMore: false }
  }
  return { events, hasMore: false }
}

export function mergeTimelineEvents(events: CardEvent[], history: Record<string, unknown>[]): { seq: number; at: string; label: string }[] {
  const bySeq = new Map<number, { seq: number; at: string; label: string }>()
  for (const row of history) {
    const seq = typeof row.seq === "number" ? row.seq : Number.NaN
    if (!Number.isFinite(seq)) continue
    const event = typeof row.event === "string" ? row.event : ""
    const actor = typeof row.actor === "string" ? row.actor : ""
    const at = typeof row.at === "string" ? row.at : typeof row.t === "string" ? row.t : ""
    bySeq.set(seq, { seq, at, label: [event, actor].filter(Boolean).join(" · ") })
  }
  for (const event of events) {
    bySeq.set(event.seq, {
      seq: event.seq,
      at: event.t ?? "",
      label: [event.verb, event.target].filter(Boolean).join(" · "),
    })
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

function readSeen(value: unknown): BoardSeen | undefined {
  if (!value || typeof value !== "object") return undefined
  const row = value as Record<string, unknown>
  if (typeof row.phase !== "string" || typeof row.step !== "string" || typeof row.pendingHash !== "string") return undefined
  return { phase: row.phase, step: row.step, pendingHash: row.pendingHash }
}

export type CardAction = { verb: "approve" | "reject" | "requeue" | "cancel"; label: string; tone: "primary" | "danger" | "secondary"; seen?: BoardSeen }

function text(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === "string" ? record[key] : ""
}

export function resolveCardActions(record: Record<string, unknown>): CardAction[] {
  const phase = text(record, "phase")
  const column = text(record, "column")
  const status = text(record, "status")
  const seen = readSeen(record.seen)
  if (seen && (phase === "awaiting_approval" || column === "needs_you" || column === "review")) {
    return [
      { verb: "approve", label: "Approve", tone: "primary", seen },
      { verb: "reject", label: "Reject", tone: "danger", seen },
    ]
  }
  if (phase.startsWith("leased") || status === "running" || column === "in_progress" || column === "in_review") {
    return [{ verb: "cancel", label: "Cancel", tone: "secondary", ...(seen ? { seen } : {}) }]
  }
  const requeue = record.requeueable === true || phase === "held" || phase === "failed" || status === "failed" || status === "blocked" || column === "held" || column === "failed"
  if (requeue) return [{ verb: "requeue", label: "Requeue", tone: "secondary", ...(seen ? { seen } : {}) }]
  return []
}
