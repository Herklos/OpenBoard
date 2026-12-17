import { choosePayload, decidePayload, type Seen } from "./model.ts"
import { ageText } from "./present.ts"

export type CardCost = { usd: number; partial?: boolean; budgetUsd?: number } | null | undefined
export type CardProgress =
  | { mode: "steps"; steps: string[]; current: number; stepName: string; loop?: { n: number; max: number }; subtasks?: { done: number; total: number } }
  | { mode: "children"; done: number; total: number; checks?: { done: number; total: number } }

export function cardCost(cost: CardCost): { text: string; name?: string; title?: string; warn: boolean; show: boolean } {
  if (!cost || !Number.isFinite(cost.usd)) return { text: "—", name: "No cost yet", title: "No cost yet", warn: false, show: false }
  const body = compactUsd(cost.usd)
  const budget = typeof cost.budgetUsd === "number" ? compactUsd(cost.budgetUsd) : ""
  const text = cost.partial ? `≥ ${body}` : budget ? `${body} / ${budget}` : body
  const warn = typeof cost.budgetUsd === "number" && cost.budgetUsd > 0 && cost.usd / cost.budgetUsd >= 0.8
  return { text, warn, show: cost.usd > 0 }
}

export function cardReason(id: string, text: string): string {
  const token = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const lead = new RegExp(`^${token}(?=$|[\\s:])`, "i")
  if (!lead.test(text)) return text
  let body = text.replace(lead, "").replace(/^\s*:?\s*/, "")
  body = body.replace(/^(can't start:\s*)(?=can't start:)/i, "")
  if (!body) return text
  return body.charAt(0).toUpperCase() + body.slice(1)
}

function compactUsd(n: number): string {
  const sign = n < 0 ? "-" : ""
  const abs = Math.abs(n)
  if (abs >= 1000) {
    const scaled = abs / 1000
    const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
    const shown = Math.round(scaled * 10 ** digits) / 10 ** digits
    const body = Number.isInteger(shown) ? String(shown) : String(shown)
    return `${sign}$${body}k`
  }
  const cents = Math.round(abs * 100) / 100
  const body = Number.isInteger(cents) ? String(cents) : cents.toFixed(2).replace(/0$/, "")
  return `${sign}$${body}`
}

export function progressLabel(progress: CardProgress | undefined): string {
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

export function cardFooter(card: {
  stage: string
  ctx?: { parent?: { id: string } }
  whoLine?: { role?: string; verb: string; since: string; live: boolean }
}, now = Date.now()): string {
  if (card.stage === "draft" && card.ctx?.parent?.id) return `starts when you approve ${card.ctx.parent.id}`
  const who = card.whoLine
  if (!who) return ""
  const elapsed = Date.parse(who.since)
  const age = Number.isFinite(elapsed) ? ageText(Math.max(0, Math.round((now - elapsed) / 1000))) : ""
  const verb = [who.verb, age].filter(Boolean).join(" ")
  return [who.role, verb].filter(Boolean).join(" · ")
}

export function oneTapPayload(id: string, action: { verb: string; label: string; option?: string; hash?: string; seen?: Seen; note?: string }): Record<string, unknown> {
  if (action.verb === "choose" && action.option && action.hash) return choosePayload(id, action.option, action.hash, action.note)
  if ((action.verb === "approve" || action.verb === "reject" || action.verb === "requeue") && action.seen) {
    const note = action.note ?? (action.verb === "reject" ? action.label : undefined)
    return decidePayload(action.verb, id, action.seen, note)
  }
  if (action.verb === "cancel" && action.seen) return { action: "cancel", id, seen: action.seen, note: action.note || action.label }
  return { action: action.verb, id }
}

export function cardTap(action: { verb: string; oneTap: boolean } | undefined): "open" | "act" {
  if (!action || action.verb === "open" || !action.oneTap) return "open"
  return "act"
}
