import { suggestContext } from "../context-suggestions.ts"
import { contextFieldValue } from "../context.ts"
import { readRules, rulesVersionNum } from "../rules.ts"
import { BoardError, type Actor, type Board } from "../store.ts"
import { nearDuplicate } from "./dedupe.ts"
import { callerOf, ruleGuard } from "./guardrails.ts"
import { activeSuggestions, nextSuggestionId, projectSuggestions, recentRefusals } from "./store.ts"
import type { ToolMiss } from "./types.ts"

const LINE = /^[^\p{Cc}\n]{1,200}$/u

function oneLine(value: unknown, label: string): string {
  if (typeof value !== "string" || !LINE.test(value.trim()) || value.includes("\n"))
    throw new BoardError("invalid", `${label} is one line of 1 to 200 characters.`, "Shorten it.")
  return value.trim()
}

function reasonOf(value: unknown): string {
  if (typeof value !== "string" || value.trim().length < 1 || value.trim().length > 300)
    throw new BoardError("invalid", "A reason is 1 to 300 characters.", "Shorten the reason.")
  return value.trim()
}

function evidenceOf(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 3 || value.some((item) => typeof item !== "string" || !item.trim() || item.length > 200))
    throw new BoardError("invalid", "evidence is at most 3 card ids or paths.", "Shorten the list.")
  return value.map((item) => item.trim())
}

export function suggestRule(board: Board, boardDir: string, who: Actor, input: { kind?: unknown; id?: unknown; text?: unknown; reason?: unknown; evidence?: unknown; revises?: unknown }): { ok: true; id: string; status: "pending" } | ToolMiss {
  const kind = input.kind
  if (kind !== "add" && kind !== "change" && kind !== "decline") throw new BoardError("invalid", "kind is add, change or decline.", "Pass kind.")
  const id = typeof input.id === "string" ? input.id : undefined
  if ((kind === "change" || kind === "decline") && !id) throw new BoardError("invalid", "change and decline need a rule id.", "Pass id.")
  const text = kind === "decline" ? "" : oneLine(input.text, "text")
  const reason = reasonOf(input.reason)
  const evidence = evidenceOf(input.evidence)
  const revises = typeof input.revises === "string" ? input.revises : undefined
  const guarded = ruleGuard(board, boardDir, who, { kind, id, text, revises })
  if ("ok" in guarded) return guarded
  const rules = readRules(boardDir).rules
  const current = id ? rules.find((rule) => rule.id === id) : undefined
  const suggestion = nextSuggestionId(board.events)
  const prior = revises ? projectSuggestions(board.events).find((row) => row.id === revises) : undefined
  const superseded = guarded.supersede ?? prior
  if (superseded) board.note("suggestion.superseded", { id: superseded.id, by: suggestion })
  if (prior && guarded.supersede && prior.id !== guarded.supersede.id) board.note("suggestion.superseded", { id: prior.id, by: suggestion })
  const thread = prior?.thread ?? guarded.supersede?.thread
  board.note("suggestion.created", {
    id: suggestion, target: "rule", kind, ref: kind === "add" ? null : id, from: kind === "add" ? null : current?.text ?? "",
    to: kind === "decline" ? current?.text ?? "" : text, reason, evidence, role: who.agent ?? "", task: guarded.caller.taskId ?? who.card ?? null,
    session: who.session, model: who.model, source: guarded.caller.source, batch: guarded.caller.source === "scan" ? guarded.caller.taskId ?? null : null,
    baseVersion: rulesVersionNum(boardDir), revises: revises ?? null, ...(thread ? { thread } : {}),
  })
  return { ok: true, id: suggestion, status: "pending" }
}

export function suggestContextChecked(board: Board, boardDir: string, role: string, input: { field?: unknown; value?: unknown; reason?: unknown; evidence?: unknown; revises?: unknown; title?: unknown }, who: Pick<Actor, "session" | "card" | "model">) {
  const evidence = evidenceOf(input.evidence)
  const revises = typeof input.revises === "string" ? input.revises : undefined
  const caller = callerOf(board, who)
  if (caller.source === "revise" && !revises) return { ok: false as const, code: "not_allowed" as const, detail: "A revise task must pass revises." }
  if (revises && caller.source !== "revise") return { ok: false as const, code: "not_allowed" as const, detail: "revises is only for a revise task." }
  const field = input.field
  const known = projectSuggestions(board.events, board)
  const revising = revises ? known.find((row) => row.id === revises) : undefined
  if (revises && (!revising || revising.status !== "revising")) return { ok: false as const, code: "not_allowed" as const, detail: "revises must name a suggestion that is being revised." }
  if (caller.source === "revise" && known.some((row) => row.source === "revise" && row.session === who.session && row.task === caller.taskId))
    return { ok: false as const, code: "limit" as const, detail: "A revise task can suggest once." }
  const rows = activeSuggestions(board.events, board)
  const same = rows.find((row) => row.target === "context" && row.ref === field)
  const revisingSelf = caller.source === "revise" && same?.id === revises
  if (same?.status === "revising" && !revisingSelf) return { ok: false as const, code: "busy" as const, detail: "That field is being revised.", match: { kind: "suggestion" as const, ref: same.id, text: same.to } }
  if (caller.source === "session" && typeof field === "string" && rows.some((row) => row.target === "context" && row.ref === field && row.source === "session" && row.session === who.session && row.id !== same?.id))
    return { ok: false as const, code: "limit" as const, detail: "A session can suggest one change per field." }
  const pendingContext = rows.filter((row) => row.target === "context" || row.target === "note")
  if (!same && pendingContext.length >= 6) return { ok: false as const, code: "full" as const, detail: "There are already 6 context suggestions." }
  if (typeof input.value === "string" && typeof field === "string" && (field === "pitch" || field === "stage" || field === "focus" || field === "guidance") && input.value !== contextFieldValue(boardDir, field)) {
    const found = nearDuplicate(input.value, [
      ...rows.filter((row) => (row.target === "context" || row.target === "note") && row.id !== same?.id && row.id !== revises).map((row) => ({ kind: "suggestion" as const, ref: row.id, text: row.to, reason: row.reason })),
      ...recentRefusals(board.events).filter((row) => row.target !== "rule").map((row) => ({ kind: "refused" as const, ref: row.id, text: row.to, ...(row.decided?.note ? { reason: row.decided.note } : {}) })),
    ])
    if (found) {
      const code = found.kind === "refused" ? "refused_before" as const : "duplicate" as const
      const detail = found.kind === "refused" ? `Refused before${found.reason ? `: ${found.reason}` : "."}` : "That is already covered."
      return { ok: false as const, code, detail, match: found }
    }
  }
  const prior = revising
  const made = suggestContext(board, boardDir, role, { ...input, evidence, revises, source: caller.source, batch: caller.source === "scan" ? caller.taskId ?? null : null, session: who.session, model: who.model, ...(prior ? { thread: prior.thread } : {}) }, who)
  if (prior) board.note("suggestion.superseded", { id: prior.id, by: made.id })
  return made
}
