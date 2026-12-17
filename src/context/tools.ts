import { boardDirFromLog } from "../context.ts"
import { suggestContext } from "../context-suggestions.ts"
import { BoardError, type Actor, type Board } from "../store.ts"
import { draftContext } from "./draft.ts"

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false })
const str = (description: string) => ({ type: "string", description })

function agentRole(board: Board, who: Actor, message: string, next: string): string {
  const name = who.agent
  const role = name ? board.config.roles[name] : undefined
  if (!name || name === "owner" || !role || role.mode === "interactive")
    throw new BoardError("note_role", message, next)
  return name
}

export const contextTools = [
  {
    name: "board_context_suggest",
    description: "Suggest a change to .board/context.yaml. Agent roles only. The owner approves or dismisses it. This does not write the file.",
    input: obj({
      field: { type: "string", enum: ["pitch", "stage", "focus", "guidance"] },
      value: str("The new value. Empty clears the field."),
      reason: str("Why, 1 to 300 characters"),
    }, ["field", "value", "reason"]),
    run: (b: Board, who: Actor, i: { field?: unknown; value?: unknown; reason?: unknown }) => {
      const name = agentRole(b, who, "Only an agent role can suggest context.", "The owner approves or dismisses a suggestion.")
      return suggestContext(b, boardDirFromLog(b.logPath), name, i, who)
    },
  },
  {
    name: "board_context_draft",
    description: "Propose .board/context.yaml fields from inside a context-scan task. Agent roles only. Does not write the file. Send only fields that should change.",
    input: obj({
      fields: { type: "object", description: "pitch, stage, focus or guidance, each {value, evidence:[{label, ref}]}" },
    }, ["fields"]),
    run: (b: Board, who: Actor, i: { fields?: unknown }) => {
      agentRole(b, who, "Only an agent role can draft context.", "The owner saves or discards a draft.")
      return draftContext(b, boardDirFromLog(b.logPath), i, who)
    },
  },
]
