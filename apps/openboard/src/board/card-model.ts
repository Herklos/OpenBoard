import type { ActionResult, BoardSeen, CardEvent } from "@openboard/api"

export function actionErrorMessage(result: Pick<ActionResult, "status" | "sentence" | "outcome">): string | null {
  if (result.status === 200 || result.status === 202) return null
  return result.sentence || result.outcome || "Action failed"
}

type PollItem = { requestId?: string; state?: string; message?: string; code?: string; error?: { message?: string; code?: string } | string }

export async function waitForAction(
  getInbox: () => Promise<{ items?: PollItem[] }>,
  requestId: string,
  opts?: { attempts?: number; delayMs?: number },
): Promise<{ ok: boolean; reason: string; code?: string }> {
  const attempts = opts?.attempts ?? 150
  const delayMs = opts?.delayMs ?? 80
  let pending = false
  for (let i = 0; i < attempts; i++) {
    await new Promise((d) => setTimeout(d, delayMs))
    let item: PollItem | undefined
    try { item = ((await getInbox()).items ?? []).find((row) => row.requestId === requestId) } catch { continue }
    if (!item || item.state === "queued") { if (item) pending = true; continue }
    if (item.state === "done" || item.state === "applied") return { ok: true, reason: "" }
    if (item.state !== "refused") { pending = true; continue }
    const err = item.error
    const code = item.code || (typeof err === "object" ? err?.code : undefined)
    return { ok: false, reason: item.message || (typeof err === "string" ? err : err?.message) || "rejected", ...(code ? { code } : {}) }
  }
  return pending
    ? { ok: false, code: "pending", reason: "still queued" }
    : { ok: false, code: "timeout", reason: "timed out waiting for the board writer" }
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

export function mergeCardEvents(prev: CardEvent[], incoming: CardEvent[]): CardEvent[] {
  const bySeq = new Map(prev.map((event) => [event.seq, event]))
  for (const event of incoming) bySeq.set(event.seq, event)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

export function timelineAfterEventsPage(
  prev: { events: CardEvent[]; truncated: boolean; error: string | null },
  page: { events: CardEvent[]; truncated?: boolean },
  initial: boolean,
): { events: CardEvent[]; truncated: boolean } {
  const replace = initial || prev.events.length === 0
  const recover = replace || prev.error !== null
  return {
    events: replace ? page.events : mergeCardEvents(prev.events, page.events),
    truncated: recover ? page.truncated === true : prev.truncated,
  }
}

export function createActionGuard(initial: string | null = null) {
  let locked = false
  let card: string | null = initial
  return {
    align(next: string | null): boolean {
      if (card === next) return false
      card = next
      locked = false
      return true
    },
    start(current: string | null): string | null {
      if (!current || locked) return null
      locked = true
      card = current
      return current
    },
    finish(startedFor: string | null, current: string | null) {
      if (startedFor !== null && current === startedFor) locked = false
    },
    locked(): boolean {
      return locked
    },
  }
}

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
    if (!row || typeof row !== "object") continue
    const seq = typeof row.seq === "number" ? row.seq : Number.NaN
    if (!Number.isFinite(seq)) continue
    const event = typeof row.event === "string" ? row.event : ""
    const by = row.by && typeof row.by === "object" ? row.by as Record<string, unknown> : null
    const actor = by && typeof by.role === "string" ? by.role : ""
    const at = typeof row.ts === "string" ? row.ts : ""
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

export function formatTimelineAt(at: string): string {
  const ms = Date.parse(at)
  if (!Number.isFinite(ms)) return ""
  const date = new Date(ms)
  return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`
}

function readSeen(value: unknown): BoardSeen | undefined {
  if (!value || typeof value !== "object") return undefined
  const row = value as Record<string, unknown>
  if (typeof row.phase !== "string" || typeof row.step !== "string" || typeof row.pendingHash !== "string") return undefined
  return { phase: row.phase, step: row.step, pendingHash: row.pendingHash }
}

export type CardAction = {
  verb: "approve" | "reject" | "requeue" | "cancel" | "choose"
  label: string
  tone: "primary" | "danger" | "secondary"
  needsNote: boolean
  seen?: BoardSeen
  option?: string
  hash?: string
}

function text(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === "string" ? record[key] : ""
}

function reasonOptions(record: Record<string, unknown>): { id: string; label: string; recommended?: boolean; needs_note?: boolean }[] {
  const pending = record.pending && typeof record.pending === "object" ? record.pending as Record<string, unknown> : null
  const run = record.run && typeof record.run === "object" ? record.run as Record<string, unknown> : null
  const runPending = run?.pending && typeof run.pending === "object" ? run.pending as Record<string, unknown> : null
  const reason = pending?.reason && typeof pending.reason === "object"
    ? pending.reason as Record<string, unknown>
    : runPending?.reason && typeof runPending.reason === "object"
      ? runPending.reason as Record<string, unknown>
      : null
  const list = Array.isArray(record.options) ? record.options : reason && Array.isArray(reason.options) ? reason.options : []
  return list.flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const row = item as Record<string, unknown>
    const id = typeof row.id === "string" ? row.id : ""
    if (!id) return []
    const label = typeof row.label === "string" && row.label ? row.label : id
    return [{ id, label, ...(row.recommended === true ? { recommended: true } : {}), ...(row.needs_note === true ? { needs_note: true } : {}) }]
  }).slice(0, 3)
}

function loopParked(record: Record<string, unknown>): boolean {
  const parked = record.parked
  return Boolean(parked && typeof parked === "object" && (parked as { reason?: unknown }).reason === "loop_guard")
}

export function resolveCardActions(record: Record<string, unknown>): CardAction[] {
  const phase = text(record, "phase")
  const column = text(record, "column")
  const status = text(record, "status")
  const seen = readSeen(record.seen)
  const options = reasonOptions(record)
  if (options.length && seen) {
    const filled = Math.max(0, options.findIndex((row) => row.recommended === true))
    return options.map((row, index) => ({
      verb: "choose",
      label: row.id === "reject" && (!row.label || row.label === "Reject") ? "Reject…" : row.label,
      tone: index === filled ? "primary" : "secondary",
      needsNote: row.needs_note === true || row.id === "reject",
      option: row.id,
      hash: seen.pendingHash,
      seen,
    }))
  }
  if (record.gate === true && seen) {
    return [
      { verb: "approve", label: "Approve", tone: "primary", needsNote: false, seen },
      { verb: "reject", label: "Reject…", tone: "secondary", needsNote: true, seen },
    ]
  }
  const requeue = record.requeueable === true || phase === "held" || phase === "failed" || status === "failed" || status === "blocked" || column === "held" || column === "failed"
  const expired = /lease expired/i.test(phase)
  const parked = loopParked(record)
  const out: CardAction[] = []
  if (requeue) out.push({ verb: "requeue", label: "Requeue", tone: "secondary", needsNote: true, ...(seen ? { seen } : {}) })
  if (expired || parked) out.push({ verb: "cancel", label: "Cancel", tone: "secondary", needsNote: false, ...(seen ? { seen } : {}) })
  return out
}
