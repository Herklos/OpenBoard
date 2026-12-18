import { BoardError } from "../store.ts"
import type { Board } from "../store.ts"
import { limits } from "../store/types.ts"

export function routingActionFrom(raw: Record<string, unknown>): { action: string; args: Record<string, unknown> } | { error: string; message?: string; field?: string } {
  const id = typeof raw.id === "string" ? raw.id.trim() : ""
  if (!id) return { error: "invalid", field: "id" }
  const source = raw.text !== undefined ? raw.text : raw.answer
  if (typeof source !== "string") return { error: "invalid", field: "text" }
  if (source.length > limits.SUMMARY_MAX) return { error: "too_large", field: "text", message: `An answer is at most ${limits.SUMMARY_MAX} characters.` }
  if (!source.trim()) return { error: "invalid", field: "text" }
  const text = source
  const args: Record<string, unknown> = { id, text }
  const refRaw = raw.ref !== undefined ? raw.ref : raw.question
  if (refRaw !== undefined) {
    if (typeof refRaw !== "number" || !Number.isInteger(refRaw) || refRaw <= 0) return { error: "invalid", field: "ref" }
    args.ref = refRaw
  }
  return { action: "answer", args }
}

export function applyRoutingAction(board: Board, action: string, args: Record<string, unknown>): unknown {
  if (action !== "answer") throw new BoardError("unknown_action", `Unknown action ${action}.`)
  const id = args.id
  const text = args.text
  if (typeof id !== "string" || typeof text !== "string") throw new BoardError("schema_invalid", "answer needs id and text.", "Pass the record id and the answer.")
  const ref = args.ref
  if (ref !== undefined && (typeof ref !== "number" || !Number.isInteger(ref) || ref <= 0)) {
    throw new BoardError("schema_invalid", "ref must be a positive integer.", "Pass a question seq or omit ref.")
  }
  return structuredClone(board.answer(id, text, { answeredBy: "owner", ...(typeof ref === "number" ? { ref } : {}) }))
}
