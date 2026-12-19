import { readRules } from "../rules.ts"
import { foldQuestions, type QuestionEvent, type QuestionThread } from "./questions.ts"

export type EscalationRule = "tagged_product" | "keep_rule" | "rule_cited" | "loop_guard" | "planner" | "timeout" | "planner_failed"

type KeepRule = { kind: string; field: string; equals: string }
type RuledRecord = { id: string; kind: string; fields: Record<string, unknown>; cites: string[]; links: { target: string }[] }
type RuledBoard = {
  config?: { approvals?: { keep?: KeepRule[] } }
  events: readonly QuestionEvent[]
  get(id: string): RuledRecord
}

function matchesKeep(record: { kind: string; fields: Record<string, unknown> }, rules: readonly KeepRule[]): boolean {
  return rules.some((rule) => rule.kind === record.kind && record.fields[rule.field] === rule.equals)
}

function citedKeep(board: RuledBoard, record: RuledRecord, rules: readonly KeepRule[]): boolean {
  const ids = [...record.cites, ...record.links.map((link) => link.target)]
  for (const id of ids) {
    if (id === record.id) continue
    let cited: RuledRecord | undefined
    try { cited = board.get(id) } catch { cited = undefined }
    if (cited && matchesKeep(cited, rules)) return true
  }
  return false
}

function citesRule(boardDir: string, text: string): string | undefined {
  for (const rule of readRules(boardDir).rules) {
    if (rule.status === "declined" || !rule.id) continue
    const escaped = rule.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    if (new RegExp(`\\b${escaped}\\b`, "i").test(text)) return rule.id
  }
  return undefined
}

export function autoEscalateRule(
  board: RuledBoard,
  boardDir: string,
  record: RuledRecord,
  question: Pick<QuestionThread, "topic" | "question">,
): { rule: "tagged_product" | "keep_rule" | "rule_cited" | "loop_guard"; why: string } | undefined {
  if (question.topic === "product") return { rule: "tagged_product", why: "The question is tagged product." }
  const keep = board.config?.approvals?.keep ?? []
  if (keep.length && (matchesKeep(record, keep) || citedKeep(board, record, keep)))
    return { rule: "keep_rule", why: "The card or a record it cites matches an approvals.keep rule." }
  const cited = citesRule(boardDir, question.question)
  if (cited) return { rule: "rule_cited", why: `The question cites rule ${cited}.` }
  const plannerSeqs = new Set(foldQuestions(board.events, record.id).flatMap((item) => item.answeredBy === "planner" || item.routed === "planner" ? typeof item.answerSeq === "number" ? [item.answerSeq] : [] : []))
  if (plannerSeqs.size >= 2) return { rule: "loop_guard", why: "The card already has 2 planner answers." }
  return undefined
}
