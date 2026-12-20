export function decisionBadge(record: Record<string, unknown>): string {
  const phase = String(record.phase ?? "")
  const column = String(record.column ?? "")
  const status = String(record.status ?? record.state ?? "")
  if (status === "blocked") return "Blocked"
  if (phase.startsWith("leased") || column === "in_progress" || column === "in_review" || status === "running") return "Running"
  if (phase === "awaiting_approval" || column === "needs_you" || status === "review") return "Needs review"
  if (phase === "done" || column === "done" || status === "done" || record.step === "done") return "Done"
  if (phase === "held" || column === "held" || column === "failed") return "Blocked"
  if (status === "ready" || record.state === "ready" || (column === "queued" && status !== "open")) return "Ready"
  return "Draft"
}
