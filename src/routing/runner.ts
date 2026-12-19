import type { Board } from "../store.ts"
import { sessionContext } from "../context.ts"
import { loadRoutingConfig } from "./config.ts"
import { plannerOpenQuestions, questionAudience } from "./questions.ts"
import { autoEscalateRule } from "./rules.ts"

export type PendingQuestion = { id: string; title: string; ref: number; question: string; askedBy: string; at: string; topic?: string }

const done = (record: { status?: string; run?: { phase?: string } }) =>
  record.status === "done" || record.status === "cancelled" || record.run?.phase === "done" || record.run?.phase === "cancelled"

export function syncRoutingQuestions(board: Board, boardDir: string, now: Date): { enabled: boolean; pending: PendingQuestion[] } {
  const cfg = loadRoutingConfig(boardDir)
  const planner = (q: { audience?: string }) => questionAudience(q, cfg.questions) === "planner"
  for (const record of board.records()) {
    if (done(record)) continue
    for (const q of plannerOpenQuestions(board.events, record.id)) {
      if (!planner(q)) continue
      const hit = autoEscalateRule(board, boardDir, record, q)
      if (hit) board.escalate(record.id, q.ref, hit.why, hit.rule)
      else if (Number.isFinite(Date.parse(q.at)) && now.getTime() - Date.parse(q.at) >= cfg.timeout_minutes * 60_000)
        board.escalate(record.id, q.ref, `Timed out after ${cfg.timeout_minutes} minutes waiting for the planner.`, "timeout")
    }
  }
  const pending: PendingQuestion[] = []
  for (const record of board.records()) {
    if (done(record)) continue
    for (const q of plannerOpenQuestions(board.events, record.id)) {
      if (!planner(q)) continue
      pending.push({ id: record.id, title: record.title, ref: q.ref, question: q.question, askedBy: q.askedBy, at: q.at, ...(q.topic ? { topic: q.topic } : {}) })
    }
  }
  return { enabled: cfg.questions === "planner_first" || pending.length > 0, pending }
}

export function buildQuestionPrompt(boardDir: string, pending: readonly Pick<PendingQuestion, "id" | "title" | "ref" | "question" | "askedBy" | "topic">[]): string {
  const lines = pending.map((q) => `- ${q.id} ${q.title} ref ${q.ref} asked by ${q.askedBy || "agent"}${q.topic ? ` topic ${q.topic}` : ""}: ${q.question}`)
  const standing = sessionContext(boardDir)
  return [
    "OpenBoard runner. You are the planner role. You claim nothing. Do NOT call board_claim.",
    "Do not edit frozen acceptance, scope, or spec rows.",
    "If answering the question would change frozen acceptance criteria, product scope, or a spec row, escalate with board_escalate instead of answering.",
    "You may call board_get for context.",
    "For each listed question call board_answer {id, ref, answer} or board_escalate {id, ref, why}, then stop.",
    ...lines,
    ...(standing ? ["", standing] : []),
  ].join("\n")
}

export function escalateFailedQuestions(board: Board, refs: readonly { id: string; ref: number }[], boardDir?: string): void {
  const mode = boardDir ? loadRoutingConfig(boardDir).questions : "planner_first"
  for (const { id, ref } of refs) {
    const open = plannerOpenQuestions(board.events, id).find((item) => item.ref === ref && item.state === "open")
    if (open && questionAudience(open, mode) === "planner") board.escalate(id, ref, "Planner session failed before answering.", "planner_failed")
  }
}
