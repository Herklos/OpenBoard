import { stripVTControlCharacters } from "../cause.ts"
import { boardLayout } from "../setup.ts"
import { BoardError, limits } from "../store/types.ts"
import { clip } from "../text.ts"
import { loadRoutingConfig } from "./config.ts"
import { foldQuestions, openQuestions, questionStepPos, type QuestionEvent, type QuestionThread } from "./questions.ts"
import { autoEscalateRule, type EscalationRule } from "./rules.ts"
import { ownerSeesQuestion } from "./views.ts"

export const QUESTION_TOPICS = ["product", "technical"] as const

export type AnswerOpts = {
  ref?: number
  answeredBy?: string
  role?: string
  session?: string
  routed?: string
  model?: string
  supersedes?: number
  sendBack?: boolean
}

export function checkedTopic(kind: unknown, topic: unknown): string | undefined {
  if (topic === undefined) return
  if (kind !== "question" || typeof topic !== "string" || !(QUESTION_TOPICS as readonly string[]).includes(topic))
    throw new BoardError("schema_invalid", "topic is product or technical, and only on a question.", "Omit topic, or pass product or technical with kind question.")
  return topic
}

type AnswerRoute = {
  logPath: string
  config?: { approvals?: { keep?: { kind: string; field: string; equals: string }[] } }
  get(id: string): { id: string; kind: string; fields: Record<string, unknown>; cites: string[]; links: { target: string }[] }
}

function ownerPool(events: readonly QuestionEvent[], id: string, route?: AnswerRoute): QuestionThread[] {
  const open = openQuestions(events, id)
  if (!route) return open
  const boardDir = boardLayout(route.logPath).boardDir
  if (loadRoutingConfig(boardDir).questions !== "planner_first") return open
  const record = route.get(id)
  const face = { config: route.config, events, get: (asked: string) => route.get(asked) }
  return open.filter((thread) => ownerSeesQuestion("planner_first", face, boardDir, record, thread))
}

export function answerQuestion(
  commit: (type: string, data: Record<string, unknown>) => unknown,
  events: readonly QuestionEvent[],
  record: { id: string },
  text: unknown,
  opts?: AnswerOpts,
  route?: AnswerRoute,
): void {
  if (typeof text !== "string")
    throw new BoardError("schema_invalid", "An answer needs text.", "Pass a non-empty answer.")
  if (text.length > limits.SUMMARY_MAX)
    throw new BoardError("too_large", `An answer is at most ${limits.SUMMARY_MAX} characters.`, `Shorten the answer to ${limits.SUMMARY_MAX} characters or fewer.`)
  if (!text.trim())
    throw new BoardError("schema_invalid", "An answer needs text.", "Pass a non-empty answer.")
  const note = sanitizeAnswerNote(text, limits.DECISION_NOTE_MAX)
  if (!note.trim())
    throw new BoardError("schema_invalid", "An answer needs readable text.", "Pass an answer that still has text after control characters are removed.")
  const open = ownerPool(events, record.id, route)
  let ref = opts?.ref
  if (ref === undefined) {
    if (open.length > 1 && route && loadRoutingConfig(boardLayout(route.logPath).boardDir).questions === "planner_first")
      throw new BoardError("question_ambiguous", `${record.id} has more than one question for the owner.`, "Pass --question with the question seq.")
    const oldest = open[0]
    if (!oldest) throw new BoardError("no_open_question", `${record.id} has no open question.`, "Ask with board_block kind question first.")
    ref = oldest.ref
  } else {
    const hit = foldQuestions(events, record.id).find((item) => item.ref === ref)
    if (!hit) throw new BoardError("question_not_found", `No question ${ref} on ${record.id}.`, "Pass the seq of an open question.")
    if (hit.state === "answered" && hit.answerSeq !== opts?.supersedes)
      throw new BoardError("question_already_answered", `Question ${ref} on ${record.id} is already answered.`, "Pass an open question seq.")
  }
  commit("unblock", {
    id: record.id, ref, note, answeredBy: opts?.answeredBy ?? "owner",
    ...(opts?.role ? { role: opts.role } : {}),
    ...(opts?.session ? { session: opts.session } : {}),
    ...(opts?.routed ? { routed: opts.routed } : {}),
    ...(opts?.model ? { model: opts.model } : {}),
    ...(typeof opts?.supersedes === "number" ? { supersedes: opts.supersedes } : {}),
    ...(opts?.sendBack === true ? { sendBack: true } : {}),
  })
}

export function escalateQuestion(
  commit: (type: string, data: Record<string, unknown>) => unknown,
  events: readonly QuestionEvent[],
  record: { id: string },
  ref: number,
  why: unknown,
  rule: EscalationRule,
  opts?: { role?: string; session?: string },
): void {
  if (typeof why !== "string") throw new BoardError("schema_invalid", "An escalation needs why.", "Say why the owner has to answer.")
  if (why.length > limits.SUMMARY_MAX) throw new BoardError("too_large", `An escalation is at most ${limits.SUMMARY_MAX} characters.`, "Shorten why.")
  if (!why.trim()) throw new BoardError("schema_invalid", "An escalation needs why.", "Say why the owner has to answer.")
  const hit = foldQuestions(events, record.id).find((item) => item.ref === ref)
  if (!hit) throw new BoardError("question_not_found", `No question ${ref} on ${record.id}.`, "Pass the seq of an open question.")
  if (hit.state === "answered") throw new BoardError("question_already_answered", `Question ${ref} on ${record.id} is already answered.`, "Pass an open question seq.")
  if (hit.state === "escalated") throw new BoardError("question_escalated", `Question ${ref} on ${record.id} is already escalated.`, "The owner answers an escalated question.")
  commit("escalated", {
    id: record.id, ref, why: why.trim(), rule,
    ...(opts?.role ? { role: opts.role } : {}),
    ...(opts?.session ? { session: opts.session } : {}),
  })
}

type PlannerWho = { agent?: string; session?: string; model?: string }
type PlannerBoard = {
  events: readonly QuestionEvent[]
  config: { approvals?: { keep?: { kind: string; field: string; equals: string }[] } }
  get(id: string): { id: string; kind: string; fields: Record<string, unknown>; cites: string[]; links: { target: string }[] }
  answer(id: string, text: string, opts?: AnswerOpts): unknown
}

export function plannerAnswerQuestion(board: PlannerBoard, boardDir: string, id: string, ref: number, answer: string, who: PlannerWho): unknown {
  if (who.agent !== "planner") throw new BoardError("planner_only", "Only the planner can answer a routed question.", "Use board_escalate or leave the question for the owner.")
  const record = board.get(id)
  const hit = foldQuestions(board.events, id).find((item) => item.ref === ref)
  if (!hit) throw new BoardError("question_not_found", `No question ${ref} on ${id}.`, "Pass the seq of an open question.")
  if (hit.state === "escalated") throw new BoardError("question_escalated", `Question ${ref} on ${id} is escalated to the owner.`, "The owner answers an escalated question.")
  if (hit.state === "answered") throw new BoardError("question_already_answered", `Question ${ref} on ${id} is already answered.`, "Pass an open question seq.")
  const rule = autoEscalateRule(board, boardDir, record, hit)
  if (rule) throw new BoardError("escalation_required", `Question ${ref} on ${id} must be escalated (${rule.rule}).`, rule.why)
  return board.answer(id, answer, {
    ref, answeredBy: "planner", routed: "planner", role: "planner",
    ...(who.session ? { session: who.session } : {}),
    ...(who.model ? { model: who.model } : {}),
  })
}

type OverruleRecord = { id: string; status?: string; run: { phase: string; pos?: number; pending?: { gate?: boolean } } }
type OverruleBoard = {
  events: readonly QuestionEvent[]
  records(): { id: string }[]
  answer(id: string, text: string, opts?: AnswerOpts): unknown
  requeue(id: string, note?: string, pos?: number): unknown
  note(type: string, data: Record<string, unknown>): unknown
  get(id: string): OverruleRecord
}

function requeueable(record: { run: { phase: string; pending?: { gate?: boolean } } }): boolean {
  const gate = record.run.phase === "awaiting_approval" && record.run.pending?.gate === true
  return record.run.phase === "held" || (record.run.phase === "awaiting_approval" && !gate)
}

function canSendBack(record: OverruleRecord, qPos: number | undefined): boolean {
  if (record.status === "done" || record.status === "cancelled" || record.run.phase === "done" || record.run.phase === "cancelled") return false
  return (typeof qPos === "number" && (record.run.pos ?? 0) > qPos) || requeueable(record)
}

function sendBackNote(text: string | undefined): string | undefined {
  const raw = text && text.length > 0 ? text : undefined
  return raw ? sanitizeAnswerNote(raw, limits.NOTE_MAX) : undefined
}

function noteRequeued(board: OverruleBoard, id: string, note: string | undefined): void {
  board.note("requeued", { id, ...(note ? { note, resume: { session: "owner", steps: 0, summary: `the owner sent this back: ${note}` } } : {}) })
}

export function sendBackOverrule(board: OverruleBoard, id: string, ref: number, text: string | undefined): boolean {
  const record = board.get(id)
  const qPos = questionStepPos(board.events, id, ref)
  if (!canSendBack(record, qPos)) return false
  const moved = typeof qPos === "number" && (record.run.pos ?? 0) > qPos
  const note = sendBackNote(text)
  if (moved && typeof qPos === "number") {
    // `rewind` is not an approval. 0.12.6 still honors phase and pos on `advanced`.
    board.note("advanced", { id, phase: "queued", pos: qPos, rewind: true })
    noteRequeued(board, id, note)
    return true
  }
  board.requeue(id, note)
  return true
}

export function finishSendBackRequeue(board: OverruleBoard, id: string, text: string | undefined): void {
  noteRequeued(board, id, sendBackNote(text))
}

export function overruleQuestion(board: OverruleBoard, args: { seq?: number; id?: string; ref?: number; text: unknown; sendBack?: boolean }): { sentBack: boolean } {
  const threads = board.records().flatMap((record) => foldQuestions(board.events, record.id).map((thread) => ({ id: record.id, thread })))
  const sharing = args.seq !== undefined ? threads.filter((item) => item.thread.answerSeq === args.seq) : []
  const bySeq = sharing.length > 1
    ? (args.ref !== undefined ? sharing.find((item) => item.thread.ref === args.ref) : undefined)
    : sharing[0]
  if (args.seq !== undefined && (args.id !== undefined || args.ref !== undefined)) {
    const sameId = args.id === undefined || bySeq?.id === args.id
    const sameRef = args.ref === undefined || bySeq?.thread.ref === args.ref
    if (!bySeq || !sameId || !sameRef) throw new BoardError("selector_conflict", "Those question selectors name different cards.", "Pass the planner answer seq, or the card id and question ref.")
  }
  const hit = bySeq ?? threads.find((item) => item.id === args.id && item.thread.ref === args.ref)
  if (!hit || hit.thread.answerSeq === undefined) throw new BoardError("question_not_found", "No planner answer matches that question.", "Pass the planner answer seq, or the card id and question ref.")
  const planner = hit.thread.answeredBy === "planner" || hit.thread.routed === "planner"
  if (!planner) throw new BoardError("not_planner_answer", `Question ${hit.thread.ref} on ${hit.id} is not a planner answer.`, "Overrule a planner answer.")
  if (hit.thread.supersededBy !== undefined) throw new BoardError("already_overruled", `The planner answer on ${hit.id} is already overruled.`, "Leave the owner answer in place.")
  const record = board.get(hit.id)
  const qPos = questionStepPos(board.events, hit.id, hit.thread.ref)
  const send = args.sendBack === true && canSendBack(record, qPos)
  const text = typeof args.text === "string" ? args.text : undefined
  board.answer(hit.id, args.text as string, { ref: hit.thread.ref, answeredBy: "owner", supersedes: hit.thread.answerSeq, ...(send ? { sendBack: true } : {}) })
  if (send) sendBackOverrule(board, hit.id, hit.thread.ref, text)
  return { sentBack: send }
}

const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, " ").replace(/ +/g, " ").trim()

export function sanitizeAnswerNote(text: string, max: number): string {
  const stripped = stripVTControlCharacters(text)
  const kept = stripped.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => ch === "\n" || ch === "\r" || ch === "\t" || ch === "\u0085" || ch === "\u2028" || ch === "\u2029" || ch === "\u200C" || ch === "\u200D" ? ch : "")
  return clip(kept, max)
}

export function ownerAnswerText(event: QuestionEvent, threads: readonly QuestionThread[]): string | undefined {
  if (event.type !== "unblock") return
  const answeredBy = typeof event.data.answeredBy === "string" ? event.data.answeredBy : ""
  const routed = typeof event.data.routed === "string" ? event.data.routed : ""
  if (answeredBy !== "owner" && answeredBy !== "planner" && routed !== "planner") return
  const plannerEvent = answeredBy === "planner" || routed === "planner"
  if (plannerEvent && threads.some((item) => item.answerSeq === event.seq && item.supersededBy !== undefined)) return
  const raw = typeof event.data.answer === "string" ? event.data.answer : typeof event.data.note === "string" ? event.data.note : ""
  const answer = sanitizeAnswerNote(raw, limits.DECISION_NOTE_MAX)
  if (!answer.trim()) return
  const matched = typeof event.data.ref === "number"
    ? threads.filter((item) => item.ref === event.data.ref)
    : threads.filter((item) => item.answerSeq === event.seq)
  const question = matched.map((item) => item.question).filter(Boolean).join("; ") || "question"
  const planner = answeredBy === "planner" || routed === "planner"
  const label = planner ? "[planner answer, not owner] " : "[owner answer] "
  const suffix = `\n[question] ${JSON.stringify(oneLine(sanitizeAnswerNote(question, limits.SUMMARY_MAX)))}`
  const head = label + clip(answer, limits.DECISION_NOTE_MAX - label.length)
  return head.length + suffix.length <= limits.DECISION_NOTE_MAX ? head + suffix : head
}
