import type { Board } from "../store.ts"
import { projectSuggestions } from "./store.ts"

export type ScanView = {
  state: "idle" | "queued" | "running" | "finished" | "nothing_new" | "error" | "cancelled"
  role?: string | null
  model?: string | null
  startedAt?: string | null
  taskId?: string
  count?: number
}

function workflowOf(target: "rules" | "context"): string {
  return target === "rules" ? "rule-scan" : "context-scan"
}

export function scanStatus(board: Board, target: "rules" | "context"): ScanView {
  const workflow = workflowOf(target)
  const tasks = board.list().filter((record) => record.workflow === workflow)
  const task = tasks[tasks.length - 1]
  if (!task) return { state: "idle" }
  const phase = task.run.phase
  let role: string | null = null
  let model: string | null = null
  let startedAt: string | null = null
  for (const event of board.events) {
    if (event.type !== "claimed" || event.data.id !== task.id) continue
    if (!startedAt) startedAt = event.ts
    const lease = event.data.lease
    if (lease && typeof lease === "object" && !Array.isArray(lease)) {
      const row = lease as Record<string, unknown>
      if (typeof row.role === "string") role = row.role
      if (typeof row.model === "string") model = row.model
    }
  }
  const count = projectSuggestions(board.events).filter((row) => row.batch === task.id && row.source === "scan").length
  const base = { role, model, startedAt, taskId: task.id, count }
  if (phase === "leased") return { state: "running", ...base }
  if (phase === "queued" || phase === "held" || phase === "awaiting_approval") return { state: "queued", ...base }
  if (phase === "failed") return { state: "error", ...base }
  if (phase === "cancelled") return { state: "cancelled", ...base }
  return { state: count > 0 ? "finished" : "nothing_new", ...base }
}

export function otherScanBusy(board: Board, target: "rules" | "context"): boolean {
  const other = scanStatus(board, target === "rules" ? "context" : "rules")
  return other.state === "queued" || other.state === "running"
}
