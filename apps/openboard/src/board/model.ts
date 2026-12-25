import type { BoardCard, BoardCardAttention, BoardCardProgress, BoardDonePeriod, BoardQuery, BoardScope, BoardSeen, RoadmapRow } from "@openboard/api"

export const STAGES = [
  ["needs_you", "Needs me"], ["draft", "Draft"], ["ready", "Ready"], ["running", "Running"], ["review", "Review"], ["done", "Done"],
] as const
export const SCOPES = [
  ["all", "All"], ["features", "Features"], ["bugs", "Bugs"], ["ops", "Ops"],
] as const satisfies readonly [BoardScope, string][]
export const DONE_PERIODS = ["24h", "7d", "30d", "all"] as const satisfies readonly BoardDonePeriod[]
export const ROADMAP_STAGES = ["done", "review", "running", "ready", "needs_you", "draft"] as const

const STAGE_LABEL = new Map<string, string>(STAGES)

export function phoneStage(columns: { stage: string; cards: readonly unknown[] }[], selected: string): string {
  const current = columns.find((c) => c.stage === selected)
  if (current && current.cards.length > 0) return current.stage
  const filled = columns.find((c) => c.cards.length > 0)
  if (filled) return filled.stage
  return current ? current.stage : columns[0]?.stage ?? selected
}
export function selectedPhoneStage(columns: { stage: string; cards: readonly unknown[] }[], picked: string | null): string {
  if (picked && columns.some((c) => c.stage === picked)) return picked
  return phoneStage(columns, picked ?? "needs_you")
}
export function stageLabel(stage: string): string {
  if (stage === "failed") return "Failed"
  if (stage === "cancelled") return "Cancelled"
  return STAGE_LABEL.get(stage) ?? stage
}

const PHASE_STAGE: Record<string, string> = {
  awaiting_approval: "needs_you", leased: "running", held: "needs_you", failed: "failed",
  done: "done", cancelled: "cancelled", queued: "ready",
}
const BOARD_STAGE = new Set(["draft", "ready", "running", "review", "needs_you", "done", "failed", "cancelled"])
const COLUMN_STAGE: Record<string, string> = {
  draft: "draft", queued: "ready", ready: "ready", in_progress: "running", running: "running",
  in_review: "review", review: "review", needs_you: "needs_you", held: "needs_you", failed: "needs_you",
  done: "done", cancelled: "cancelled",
}

export function cardStatusStage(record: Record<string, unknown>): string {
  const stageNow = typeof record.stageNow === "string" ? record.stageNow : ""
  if (BOARD_STAGE.has(stageNow)) return stageNow
  const column = typeof record.column === "string" ? record.column : ""
  if (COLUMN_STAGE[column]) return COLUMN_STAGE[column]
  const phase = typeof record.phase === "string" ? record.phase : ""
  return PHASE_STAGE[phase] ?? phase
}

const first = (v: string | string[] | undefined) => Array.isArray(v) ? v[0] ?? "" : v ?? ""
const scopeOf = (v: string): BoardScope => SCOPES.some(([id]) => id === v) ? v as BoardScope : "all"
const doneOf = (v: string): BoardDonePeriod => (DONE_PERIODS as readonly string[]).includes(v) ? v as BoardDonePeriod : "7d"

export function parseBoardQuery(input?: Record<string, string | string[] | undefined>): Required<BoardQuery> {
  const s = input ?? {}
  return {
    scope: scopeOf(first(s.scope)), q: first(s.q), epic: first(s.epic), agent: first(s.agent), type: first(s.type),
    blocked: first(s.blocked) === "1" || first(s.blocked) === "true", done: doneOf(first(s.done)), archived: first(s.archived) === "1" || first(s.archived) === "true",
  }
}
export function serializeBoardParams(query: Required<BoardQuery>, view: "board" | "roadmap", cardId: string | null, roadmap?: { release: string; released: boolean }): Record<string, string> {
  const out: Record<string, string> = {}
  if (query.scope !== "all") out.scope = query.scope
  if (query.q) out.q = query.q
  if (query.epic) out.epic = query.epic
  if (query.agent) out.agent = query.agent
  if (query.type) out.type = query.type
  if (query.blocked) out.blocked = "1"
  if (query.done !== "7d") out.done = query.done
  if (query.archived) out.archived = "1"
  if (view === "roadmap") out.view = "roadmap"
  if (cardId) out.card = cardId
  if (roadmap?.release) out.release = roadmap.release
  if (roadmap?.released) out.released = "1"
  return out
}

const parts = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean)
export type FilterChip = { key: string; kind: "epic" | "agent" | "type" | "blocked"; value: string; label: string }

export function buildFilterChips(query: Required<BoardQuery>, epicTitles: Map<string, string>): FilterChip[] {
  const chips: FilterChip[] = []
  for (const id of parts(query.epic)) {
    const title = id === "none" ? "" : epicTitles.get(id) ?? ""
    chips.push({
      key: `epic:${id}`, kind: "epic", value: id,
      label: id === "none" ? "Epic: No epic" : `Epic: ${id}${title ? ` ${title}` : ""}`,
    })
  }
  for (const role of parts(query.agent)) chips.push({ key: `agent:${role}`, kind: "agent", value: role, label: `Agent: ${role}` })
  for (const type of parts(query.type)) chips.push({ key: `type:${type}`, kind: "type", value: type, label: `Type: ${type}` })
  if (query.blocked) chips.push({ key: "blocked", kind: "blocked", value: "1", label: "Blocked only" })
  return chips
}

export const extractCardJump = (q: string) => /^#?([A-Za-z]+-\d+)$/.exec(q.trim())?.[1] ?? null

export function resolveExactIdJump(q: string, selectedCardId: string | null, alreadyJumpedQ: string | null): string | null {
  const jump = extractCardJump(q)
  if (!jump || alreadyJumpedQ === q) return null
  if (selectedCardId && selectedCardId.toLowerCase() !== jump.toLowerCase()) return null
  return jump
}

function compactUsd(n: number): string {
  const sign = n < 0 ? "-" : "", abs = Math.abs(n)
  if (abs >= 1000) {
    const scaled = abs / 1000, digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
    return `${sign}$${Math.round(scaled * 10 ** digits) / 10 ** digits}k`
  }
  const cents = Math.round(abs * 100) / 100
  return `${sign}$${Number.isInteger(cents) ? String(cents) : cents.toFixed(2).replace(/0$/, "")}`
}

export function formatCardCost(cost: BoardCard["cost"] | undefined): { text: string; warn: boolean; show: boolean } {
  if (!cost || !Number.isFinite(cost.usd)) return { text: "—", warn: false, show: false }
  const body = compactUsd(cost.usd), budget = typeof cost.budgetUsd === "number" ? compactUsd(cost.budgetUsd) : ""
  return {
    text: cost.partial ? `≥ ${body}` : budget ? `${body} / ${budget}` : body,
    warn: typeof cost.budgetUsd === "number" && cost.budgetUsd > 0 && cost.usd / cost.budgetUsd >= 0.8,
    show: cost.usd > 0,
  }
}
export function formatProgress(progress: BoardCardProgress | undefined): string {
  if (!progress) return ""
  if (progress.mode === "children") {
    const tasks = `${progress.done} of ${progress.total} tasks`
    const checks = progress.checks ? `${progress.checks.done} of ${progress.checks.total} checks` : ""
    return [tasks, checks].filter(Boolean).join(" · ")
  }
  const head = progress.loop
    ? `${progress.stepName} · loop ${progress.loop.n} of ${progress.loop.max}`
    : `${progress.stepName} · step ${progress.current + 1} of ${progress.steps.length}`
  const sub = progress.subtasks ? `${progress.subtasks.done} of ${progress.subtasks.total} subtasks` : ""
  return [head, sub].filter(Boolean).join(" · ")
}
export function formatCardReason(id: string, text: string): string {
  const token = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const lead = new RegExp(`^${token}(?=$|[\\s:])`, "i")
  if (!lead.test(text)) return text
  let body = text.replace(lead, "").replace(/^\s*:?\s*/, "")
  body = body.replace(/^(can't start:\s*)(?=can't start:)/i, "")
  return body ? body.charAt(0).toUpperCase() + body.slice(1) : text
}
const compactAge = (seconds: number) => {
  if (seconds < 60) return `${Math.floor(seconds)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`
  return `${Math.floor(seconds / 86400)}d`
}
export function formatCardFooter(card: Pick<BoardCard, "stage" | "ctx" | "whoLine">, now = Date.now()): string {
  if (card.stage === "draft" && card.ctx?.parent?.id) return `starts when you approve ${card.ctx.parent.id}`
  const who = card.whoLine
  if (!who) return ""
  const elapsed = Date.parse(who.since)
  const age = Number.isFinite(elapsed) ? compactAge(Math.max(0, Math.round((now - elapsed) / 1000))) : ""
  return [who.role, [who.verb, age].filter(Boolean).join(" ")].filter(Boolean).join(" · ")
}
export function applySearchResync(local: string, baseline: string, incoming: string): { text: string; baseline: string } {
  const pending = local !== baseline && local.trim() !== baseline
  if (pending) return incoming === local.trim() ? { text: local, baseline: incoming } : { text: local, baseline }
  return local === incoming ? { text: local, baseline: incoming } : { text: incoming, baseline: incoming }
}
export function boardHasNoCards(columns: { cards: unknown[] }[], offscreen: { failed: number; cancelled: number }): boolean {
  return columns.reduce((sum, column) => sum + column.cards.length, 0) + offscreen.failed + offscreen.cancelled === 0
}
export const cardTapMode = (action: BoardCardAttention["action"]): "open" | "act" =>
  !action || action.verb === "open" || !action.oneTap ? "open" : "act"
export function buildOneTapPayload(id: string, action: { verb: string; label: string; option?: string; hash?: string; seen?: BoardSeen; note?: string }): Record<string, unknown> {
  if (action.verb === "choose" && action.option && action.hash) {
    return { action: "choose", id, option: action.option, hash: action.hash, ...(action.note ? { note: action.note } : {}) }
  }
  const payload: Record<string, unknown> = { action: action.verb, id }
  if (action.seen) payload.seen = action.seen
  if (action.verb === "reject" || action.verb === "cancel") {
    if (action.note) payload.note = action.note
    else if (!action.label.startsWith("Retry ")) payload.note = action.label.replace(/…$/, "")
  } else if (action.note) payload.note = action.note
  return payload
}
export function attentionLabel(tone: BoardCardAttention["tone"]): string {
  if (tone === "needs") return "Needs me"
  if (tone === "blocked") return "Blocked"
  if (tone === "fail") return "Failed"
  return "Warning"
}
export function filterRoadmapRows(rows: RoadmapRow[], showReleased: boolean, releaseId: string): { visible: RoadmapRow[]; shown: RoadmapRow[]; picked: string; releasedCount: number } {
  const releasedCount = rows.filter((row) => row.released).length
  const visible = showReleased ? rows : rows.filter((row) => !row.released)
  const picked = releaseId && visible.some((row) => row.id === releaseId) ? releaseId : ""
  return { visible, shown: picked ? visible.filter((row) => row.id === picked) : visible, picked, releasedCount }
}
export function roadmapStageCounts(row: RoadmapRow): { stage: string; label: string; count: number }[] {
  return ROADMAP_STAGES.flatMap((stage) => {
    const count = row.stages[stage] ?? 0
    return count > 0 ? [{ stage, label: stageLabel(stage), count }] : []
  })
}
