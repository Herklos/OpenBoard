import { readRules } from "../rules.ts"
import type { Board } from "../store.ts"
import { nearDuplicate, type DedupeCandidate } from "./dedupe.ts"
import { activeSuggestions, projectSuggestions, recentRefusals } from "./store.ts"
import type { SuggestionKind, SuggestionRecord, SuggestionSource, ToolMiss } from "./types.ts"

export type Caller = { source: SuggestionSource; taskId?: string }

export function callerOf(board: Board, who: { session: string; card?: string }): Caller {
  const id = who.card || board.heldBy(who.session)
  if (!id) return { source: "session" }
  try {
    const workflow = board.get(id).workflow
    if (workflow === "rule-scan" || workflow === "context-scan") return { source: "scan", taskId: id }
    if (workflow === "suggestion-revise") return { source: "revise", taskId: id }
  } catch { /* an unknown card is a normal session */ }
  return { source: "session", taskId: id }
}

function miss(code: ToolMiss["code"], detail: string, match?: ToolMiss["match"]): ToolMiss {
  return { ok: false, code, detail, ...(match ? { match } : {}) }
}

export function ruleGuard(board: Board, boardDir: string, who: { session: string; card?: string }, input: { kind: SuggestionKind; id?: string; text: string; revises?: string }, now = Date.now()): ToolMiss | { caller: Caller; supersede?: SuggestionRecord } {
  const caller = callerOf(board, who)
  if (input.kind === "decline" && caller.source !== "scan") return miss("not_allowed", "A worker session cannot decline a rule.", { kind: "rule", ref: input.id ?? "", text: input.text })
  if (caller.source === "revise" && !input.revises) return miss("not_allowed", "A revise task must pass revises.")
  if (input.revises && caller.source !== "revise") return miss("not_allowed", "revises is only for a revise task.")
  const rows = projectSuggestions(board.events, board)
  const revising = input.revises ? rows.find((row) => row.id === input.revises) : undefined
  if (input.revises && (!revising || revising.status !== "revising")) return miss("not_allowed", "revises must name a suggestion that is being revised.")
  if (caller.source === "revise" && rows.some((row) => row.source === "revise" && row.session === who.session && row.task === caller.taskId))
    return miss("limit", "A revise task can suggest once.")
  if (input.kind !== "add") {
    const known = readRules(boardDir).rules.some((rule) => rule.id === input.id)
    if (!known) return miss("unknown_rule", `${input.id} is not a rule.`)
  }
  const ref = input.kind === "add" ? null : input.id ?? null
  const same = ref ? rows.find((row) => row.target === "rule" && row.ref === ref && (row.status === "pending" || row.status === "revising")) : undefined
  const revisingSelf = caller.source === "revise" && same?.id === input.revises
  if (same?.status === "revising" && !revisingSelf) return miss("busy", "That rule already has a suggestion being revised.", { kind: "suggestion", ref: same.id, text: same.to })
  if (caller.source === "session" && rows.some((row) => row.target === "rule" && row.source === "session" && row.session === who.session))
    return miss("limit", "A session can suggest one rule.")
  if (caller.source === "scan" && rows.filter((row) => row.target === "rule" && row.source === "scan" && row.batch === caller.taskId).length >= 5)
    return miss("limit", "A scan can suggest five rules.")
  const corpus: DedupeCandidate[] = [
    ...readRules(boardDir).rules.filter((rule) => rule.text && rule.id !== ref).map((rule) => ({ kind: "rule" as const, ref: rule.id, text: rule.text, ...(rule.note ? { reason: rule.note } : {}) })),
    ...rows.filter((row) => (row.status === "pending" || row.status === "revising") && row.id !== same?.id && row.id !== input.revises).map((row) => ({ kind: "suggestion" as const, ref: row.id, text: row.to, reason: row.reason })),
    ...recentRefusals(board.events, now).map((row) => ({ kind: "refused" as const, ref: row.id, text: row.to, ...(row.decided?.note ? { reason: row.decided.note } : {}) })),
  ]
  const found = input.kind === "decline" ? undefined : nearDuplicate(input.text, corpus)
  if (found) {
    const code = found.kind === "refused" ? "refused_before" : "duplicate"
    const detail = found.kind === "refused" ? `Refused before${found.reason ? `: ${found.reason}` : "."}` : "That is already covered."
    return miss(code, detail, found)
  }
  const pendingRules = rows.filter((row) => row.target === "rule" && (row.status === "pending" || row.status === "revising"))
  const revisingOwn = caller.source === "revise" && !!input.revises && revising?.status === "revising"
  if (!same && !revisingOwn && pendingRules.length >= 10) return miss("full", "There are already 10 rule suggestions.")
  return { caller, ...(same ? { supersede: same } : {}) }
}
