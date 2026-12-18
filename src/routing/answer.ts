import { stripVTControlCharacters } from "../cause.ts"
import { BoardError, limits } from "../store/types.ts"
import { clip } from "../text.ts"
import { foldQuestions, openQuestions, type QuestionEvent, type QuestionThread } from "./questions.ts"

export const QUESTION_TOPICS = ["product", "technical"] as const

export type AnswerOpts = {
  ref?: number
  answeredBy?: string
  role?: string
  session?: string
  routed?: string
}

export function checkedTopic(kind: unknown, topic: unknown): string | undefined {
  if (topic === undefined) return
  if (kind !== "question" || typeof topic !== "string" || !(QUESTION_TOPICS as readonly string[]).includes(topic))
    throw new BoardError("schema_invalid", "topic is product or technical, and only on a question.", "Omit topic, or pass product or technical with kind question.")
  return topic
}

export function answerQuestion(
  commit: (type: string, data: Record<string, unknown>) => unknown,
  events: readonly QuestionEvent[],
  record: { id: string },
  text: unknown,
  opts?: AnswerOpts,
): void {
  if (typeof text !== "string")
    throw new BoardError("schema_invalid", "An answer needs text.", "Pass a non-empty answer.")
  if (text.length > limits.SUMMARY_MAX)
    throw new BoardError("too_large", `An answer is at most ${limits.SUMMARY_MAX} characters.`, `Shorten the answer to ${limits.SUMMARY_MAX} characters or fewer.`)
  if (!text.trim())
    throw new BoardError("schema_invalid", "An answer needs text.", "Pass a non-empty answer.")
  const note = text
  if (!sanitizeAnswerNote(note, limits.DECISION_NOTE_MAX).trim())
    throw new BoardError("schema_invalid", "An answer needs readable text.", "Pass an answer that still has text after control characters are removed.")
  const open = openQuestions(events, record.id)
  let ref = opts?.ref
  if (ref === undefined) {
    const oldest = open[0]
    if (!oldest) throw new BoardError("no_open_question", `${record.id} has no open question.`, "Ask with board_block kind question first.")
    ref = oldest.ref
  } else {
    const hit = foldQuestions(events, record.id).find((item) => item.ref === ref)
    if (!hit) throw new BoardError("question_not_found", `No question ${ref} on ${record.id}.`, "Pass the seq of an open question.")
    if (hit.state !== "open") throw new BoardError("question_already_answered", `Question ${ref} on ${record.id} is already answered.`, "Pass an open question seq.")
  }
  commit("unblock", {
    id: record.id, ref, note, answeredBy: opts?.answeredBy ?? "owner",
    ...(opts?.role ? { role: opts.role } : {}),
    ...(opts?.session ? { session: opts.session } : {}),
    ...(opts?.routed ? { routed: opts.routed } : {}),
  })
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
