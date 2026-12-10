// One readable line per journal event. Colors are applied by the CLI only when stdout is a terminal.
import { suspensionLine } from "./cause.ts"
import type { BoardEvent } from "./events.ts"

const timeOf = (ts: string) => /^(\d{4}-\d{2}-\d{2}T)?(\d{2}:\d{2}:\d{2})/.exec(ts)?.[2] ?? ts

export function formatEvent(event: BoardEvent): string {
  const t = timeOf(event.ts)
  const d = event.data as Record<string, any>
  switch (event.type) {
    case "filed":
      return `${t} ${d.by?.role ?? "owner"} filed ${d.id}`
    case "claimed":
      return `${t} ${d.lease?.role ?? "?"} claimed ${d.id}`
    case "released":
      return `${t} released ${d.id}`
    case "advanced":
      return `${t} ${d.id} advanced`
    case "held":
      return `${t} ${d.id} held`
    case "requeued":
      return `${t} ${d.id} requeued by owner`
    case "runner_started":
      return `${t} runner ${d.role} started (${d.session})`
    case "runner_stopped": {
      const cause = d.cause
      if (d.outcome === "failed")
        return `${t} runner ${d.role} failed: ${cause?.kind ?? "unknown"}${cause?.status ? ` (${cause.status})` : ""} ${cause?.message ?? ""}`.trim()
      return `${t} runner ${d.role} stopped: ${d.reason} (${d.outcome})`
    }
    case "runner_suspended":
      return `${t} ${suspensionLine(String(d.role ?? ""), Number(d.failures ?? 0), String(d.until ?? ""), d.cause)}`
    case "runner_resumed":
      return `${t} runner ${d.role} resumed (${d.via ?? "owner"})`
    case "runner_model":
      return `${t} runner ${d.role} model ${d.kind ?? "unknown"}: ${d.message ?? ""}`.trim()
    case "runner_refused":
      return `${t} runner refused: ${d.cause?.kind ?? "unknown"} ${d.reason ?? ""}`.trim()
    case "server_started":
      return `${t} server started pid ${d.pid} runner ${d.runner} (${d.why})`
    default:
      return `${t} ${event.type}`
  }
}
