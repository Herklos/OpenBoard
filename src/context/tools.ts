import { boardDirFromLog } from "../context.ts"
import { BoardError, type Actor, type Board } from "../store.ts"
import { CONTEXT_TOOL_DESCRIPTION, RULE_TOOL_DESCRIPTION } from "../suggestions/prompt.ts"
import { suggestContextChecked, suggestRule } from "../suggestions/tools.ts"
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
    description: CONTEXT_TOOL_DESCRIPTION,
    input: obj({
      field: { type: "string", enum: ["pitch", "stage", "focus", "guidance"] },
      value: str("The new value. Empty clears the field."),
      reason: str("Why, 1 to 300 characters"),
      evidence: { type: "array", items: { type: "string" }, description: "At most 3 card ids or repo paths" },
      revises: str("Suggestion id when this call revises one"),
      title: str("Optional note title"),
    }, ["field", "value", "reason"]),
    run: (b: Board, who: Actor, i: { field?: unknown; value?: unknown; reason?: unknown; evidence?: unknown; revises?: unknown; title?: unknown }) => {
      const name = agentRole(b, who, "Only an agent role can suggest context.", "The owner approves or dismisses a suggestion.")
      return suggestContextChecked(b, boardDirFromLog(b.logPath), name, i, who)
    },
  },
  {
    name: "board_rule_suggest",
    description: RULE_TOOL_DESCRIPTION,
    input: obj({
      kind: { type: "string", enum: ["add", "change", "decline"] },
      id: str("Rule id for change or decline"),
      text: str("One line, 1 to 200 characters, for add or change"),
      reason: str("Why, 1 to 300 characters"),
      evidence: { type: "array", items: { type: "string" }, description: "At most 3 card ids or repo paths" },
      revises: str("Suggestion id when this call revises one"),
    }, ["kind", "reason"]),
    run: (b: Board, who: Actor, i: { kind?: unknown; id?: unknown; text?: unknown; reason?: unknown; evidence?: unknown; revises?: unknown }) => {
      agentRole(b, who, "Only an agent role can suggest a rule.", "The owner approves or refuses a suggestion.")
      return suggestRule(b, boardDirFromLog(b.logPath), who, i)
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
