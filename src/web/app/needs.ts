function needTypeOf(item: Record<string, unknown>): "approval" | "question" | "blocked" {
  if (item.gate === true) return "approval"
  if (item.seen && (item.seen as { phase?: unknown }).phase !== "held" && item.requeueable === true) return "question"
  if (item.requeueable === true || (typeof item.blocked === "string" && item.blocked)) return "blocked"
  if (item.seen) return "approval"
  return "question"
}

export function needPillKind(item: Record<string, unknown>): "approval" | "decision" | "question" | "blocked" {
  const type = needTypeOf(item)
  if (type === "blocked") return "blocked"
  if (item.kind === "decision") return "decision"
  return type
}
