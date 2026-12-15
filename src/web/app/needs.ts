import { needTypeOf } from "../render.ts"

export function needPillKind(item: Record<string, unknown>): "approval" | "decision" | "question" | "blocked" {
  const type = needTypeOf(item)
  if (type === "blocked") return "blocked"
  if (item.kind === "decision") return "decision"
  return type
}
