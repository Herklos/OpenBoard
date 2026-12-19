import { boardDirFromLog } from "../context.ts"
import { BoardError, type Actor, type Board } from "../store.ts"
import type { ToolDef } from "../tools.ts"
import { plannerAnswerQuestion } from "./answer.ts"
import { loadRoutingConfig } from "./config.ts"
import { foldQuestions, questionAudience } from "./questions.ts"

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false })
const str = (description: string) => ({ type: "string", description })

function planner(who: Actor): void {
  if (who.agent !== "planner") throw new BoardError("planner_only", "Only the planner can answer or escalate a routed question.", "Leave the question for the planner role.")
}

function requirePlannerQuestion(board: Board, id: string, ref: number): void {
  const mode = loadRoutingConfig(boardDirFromLog(board.logPath)).questions
  const hit = foldQuestions(board.events, id).find((item) => item.ref === ref && item.state === "open")
  if (!hit || questionAudience(hit, mode) === "planner") return
  if (mode === "owner") throw new BoardError("routing_disabled", "Planner question routing is disabled when routing.questions is owner.", "The owner answers questions directly while routing.questions is owner.")
  throw new BoardError("routing_disabled", "Question is routed to the owner, not the planner.", "Leave this question for the owner.")
}

function refOf(name: string, input: unknown, fields: readonly string[]): { id: string; ref: number; body: Record<string, unknown> } {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new BoardError("schema_invalid", `${name} needs an object.`, `Pass ${fields.join(", ")}.`)
  const body = input as Record<string, unknown>
  for (const key of Object.keys(body)) {
    if (!fields.includes(key)) throw new BoardError("schema_invalid", `${name} has unknown field ${key}.`, `Use only ${fields.join(", ")}.`)
  }
  if (typeof body.id !== "string" || !body.id.trim()) throw new BoardError("schema_invalid", `${name} needs id.`, "Pass the record id.")
  if (typeof body.ref !== "number" || !Number.isInteger(body.ref) || body.ref <= 0) throw new BoardError("schema_invalid", `${name} needs an integer ref.`, "Pass the question seq.")
  return { id: body.id.trim(), ref: body.ref, body }
}

export const routingTools: ToolDef[] = [
  {
    name: "board_answer",
    description: "Planner only: answer one open question. Refused when an escalation rule applies. Writes an unblock for that question ref.",
    input: obj({ id: str("Record id"), ref: { type: "integer", minimum: 1, description: "Question seq" }, answer: str("The answer") }, ["id", "ref", "answer"]),
    run: (board: Board, who: Actor, input: unknown) => {
      planner(who)
      const { id, ref, body } = refOf("board_answer", input, ["id", "ref", "answer"])
      requirePlannerQuestion(board, id, ref)
      if (typeof body.answer !== "string") throw new BoardError("schema_invalid", "board_answer needs answer.", "Pass the answer text.")
      return plannerAnswerQuestion(board, boardDirFromLog(board.logPath), id, ref, body.answer, { agent: who.agent, session: who.session, model: who.model })
    },
  },
  {
    name: "board_escalate",
    description: "Planner only: escalate one open question to the owner. Writes an escalated event with rule planner.",
    input: obj({ id: str("Record id"), ref: { type: "integer", minimum: 1, description: "Question seq" }, why: str("Why the owner must answer") }, ["id", "ref", "why"]),
    run: (board: Board, who: Actor, input: unknown) => {
      planner(who)
      const { id, ref, body } = refOf("board_escalate", input, ["id", "ref", "why"])
      requirePlannerQuestion(board, id, ref)
      if (typeof body.why !== "string") throw new BoardError("schema_invalid", "board_escalate needs why.", "Say why the owner has to answer.")
      return board.escalate(id, ref, body.why, "planner", { role: "planner", ...(who.session ? { session: who.session } : {}) })
    },
  },
]
