import type { Config } from "../config.ts"
import { BoardError } from "../store.ts"
import { Board } from "../store.ts"
import { limits } from "../store/types.ts"
import { boardLayout } from "../setup.ts"
import { finishSendBackRequeue, overruleQuestion, sendBackOverrule } from "./answer.ts"
import { foldQuestions } from "./questions.ts"
import { ackSettled, plannerAnswerSeqs } from "./settled.ts"

function answerText(raw: Record<string, unknown>): { text: string } | { error: string; message?: string; field?: string } {
  const source = raw.text !== undefined ? raw.text : raw.answer
  if (typeof source !== "string") return { error: "invalid", field: "text" }
  if (source.length > limits.SUMMARY_MAX) return { error: "too_large", field: "text", message: `An answer is at most ${limits.SUMMARY_MAX} characters.` }
  if (!source.trim()) return { error: "invalid", field: "text" }
  return { text: source }
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
}

export function routingActionFrom(raw: Record<string, unknown>): { action: string; args: Record<string, unknown> } | { error: string; message?: string; field?: string } {
  if (raw.action === "settled_ack") {
    if (!positive(raw.seq)) return { error: "invalid", field: "seq" }
    return { action: "settled_ack", args: { seq: raw.seq } }
  }
  if (raw.action === "overrule") {
    const text = answerText(raw)
    if ("error" in text) return text
    const args: Record<string, unknown> = { text: text.text }
    if (raw.seq !== undefined) {
      if (!positive(raw.seq)) return { error: "invalid", field: "seq" }
      args.seq = raw.seq
    }
    if (raw.id !== undefined) {
      if (typeof raw.id !== "string" || !raw.id.trim()) return { error: "invalid", field: "id" }
      args.id = raw.id.trim()
    }
    if (raw.ref !== undefined) {
      if (!positive(raw.ref)) return { error: "invalid", field: "ref" }
      args.ref = raw.ref
    }
    if (args.seq === undefined && (typeof args.id !== "string" || !positive(args.ref))) return { error: "invalid", field: "seq" }
    if (raw.sendBack !== undefined) {
      if (typeof raw.sendBack !== "boolean") return { error: "invalid", field: "sendBack" }
      args.sendBack = raw.sendBack
    }
    return { action: "overrule", args }
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : ""
  if (!id) return { error: "invalid", field: "id" }
  const text = answerText(raw)
  if ("error" in text) return text
  const args: Record<string, unknown> = { id, text: text.text }
  const refRaw = raw.ref !== undefined ? raw.ref : raw.question
  if (refRaw !== undefined) {
    if (!positive(refRaw)) return { error: "invalid", field: "ref" }
    args.ref = refRaw
  }
  return { action: "answer", args }
}

export function overruleTarget(board: Board, args: Record<string, unknown>): string | false | undefined {
  const seq = positive(args.seq) ? args.seq : undefined
  const id = typeof args.id === "string" ? args.id : undefined
  const ref = positive(args.ref) ? args.ref : undefined
  if (seq === undefined) return id
  const sharing = board.records().flatMap((record) => foldQuestions(board.events, record.id).map((thread) => ({ id: record.id, thread }))).filter((item) => item.thread.answerSeq === seq)
  const hit = sharing.length > 1 ? (ref !== undefined ? sharing.find((item) => item.thread.ref === ref) : undefined) : sharing[0]
  if ((id !== undefined || ref !== undefined) && (!hit || (id !== undefined && hit.id !== id) || (ref !== undefined && hit.thread.ref !== ref))) return false
  return hit?.id ?? id
}

export function actionCardId(logPath: string, config: Config, action: string, args: Record<string, unknown>): string | false | undefined {
  if (action !== "overrule" || !positive(args.seq)) return typeof args.id === "string" ? args.id : undefined
  const board = Board.openReadOnly(logPath, config)
  try { return overruleTarget(board, args) } finally { board.close() }
}

export function recoverOverruleSendBack(board: Board, item: { action: string; id: string; args: Record<string, unknown> }, stamp: Record<string, unknown>): boolean {
  if (item.action !== "overrule" || item.args.sendBack !== true) return true
  if (board.events.some((event) => event.type === "inbox_applied" && event.data.item === item.id)) return true
  const mine = () => board.events.filter((event) => event.data.item === item.id)
  const answered = mine().find((event) => event.type === "unblock")
  if (!answered) return true
  if (answered.data.sendBack !== true) {
    board.runStamped(stamp, () => { board.note("inbox_applied", { item: item.id, action: item.action, result: { sentBack: false } }) })
    return true
  }
  const cardId = typeof answered.data.id === "string" ? answered.data.id : undefined
  if (mine().some((event) => event.type === "requeued" && (cardId === undefined || event.data.id === cardId))) {
    board.runStamped(stamp, () => { board.note("inbox_applied", { item: item.id, action: item.action, result: { sentBack: true } }) })
    return true
  }
  const id = answered.data.id
  const ref = answered.data.ref
  if (typeof id !== "string" || typeof ref !== "number") return true
  const text = typeof item.args.text === "string" ? item.args.text : undefined
  const rewound = mine().some((event) => event.type === "advanced")
  try {
    board.runStamped(stamp, () => { rewound ? finishSendBackRequeue(board, id, text) : sendBackOverrule(board, id, ref, text) })
  } catch { return false }
  return true
}

export function applyRoutingAction(board: Board, action: string, args: Record<string, unknown>): unknown {
  if (!board.writable) throw new BoardError("read_only", "This board was opened read-only.", "Run the command from the server, or use openboard list/show/verify/doctor.")
  if (action === "overrule") {
    return overruleQuestion(board, {
      ...(positive(args.seq) ? { seq: args.seq } : {}),
      ...(typeof args.id === "string" ? { id: args.id } : {}),
      ...(positive(args.ref) ? { ref: args.ref } : {}),
      text: args.text,
      ...(args.sendBack === true ? { sendBack: true } : {}),
    })
  }
  if (action === "settled_ack") {
    if (!positive(args.seq)) throw new BoardError("schema_invalid", "settled_ack needs a seq.", "Pass the planner answer seq.")
    if (!plannerAnswerSeqs(board).has(args.seq)) throw new BoardError("not_planner_answer", `No planner answer has seq ${args.seq}.`, "Ack a planner answer seq from settled.")
    return ackSettled(boardLayout(board.logPath).boardDir, args.seq)
  }
  if (action !== "answer") throw new BoardError("unknown_action", `Unknown action ${action}.`)
  const id = args.id
  const text = args.text
  if (typeof id !== "string" || typeof text !== "string") throw new BoardError("schema_invalid", "answer needs id and text.", "Pass the record id and the answer.")
  const ref = args.ref
  if (ref !== undefined && !positive(ref)) throw new BoardError("schema_invalid", "ref must be a positive integer.", "Pass a question seq or omit ref.")
  return structuredClone(board.answer(id, text, { answeredBy: "owner", ...(typeof ref === "number" ? { ref } : {}) }))
}
