import { stepLabel, type Board, type HistoryEntry } from "./store.ts"

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)

export function touchedIds(data: Record<string, unknown>): string[] {
  const ids = new Set<string>()
  for (const key of ["id", "record", "card"] as const) {
    const value = data[key]
    if (typeof value === "string" && value) ids.add(value)
  }
  if (isObject(data.result) && typeof data.result.id === "string" && data.result.id) ids.add(data.result.id)
  return [...ids]
}

export function cardVersions(events: readonly { data: Record<string, unknown> }[]): Map<string, number> {
  const versions = new Map<string, number>()
  for (const event of events) {
    for (const id of touchedIds(event.data)) versions.set(id, (versions.get(id) ?? 0) + 1)
  }
  return versions
}

export function cardVersion(events: readonly { data: Record<string, unknown> }[], id: string): number {
  return cardVersions(events).get(id) ?? 0
}

function safeRole(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9._-]{0,31}$/.test(value) ? value : undefined
}

function roleOf(data: Record<string, unknown> | undefined): string | undefined {
  if (!data) return
  if (safeRole(data.role)) return data.role as string
  if (isObject(data.by) && safeRole(data.by.role)) return data.by.role as string
  if (isObject(data.lease) && safeRole(data.lease.role)) return data.lease.role as string
  if (isObject(data.last) && safeRole(data.last.role)) return data.last.role as string
  return
}

function relative(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s ago`
  const minutes = Math.max(1, Math.round(seconds / 60))
  if (minutes < 60) return `${minutes} min ago`
  return `${Math.round(minutes / 60)} h ago`
}

function destination(board: Board, id: string, data: Record<string, unknown> | undefined): string {
  const record = board.records().find((item) => item.id === id)
  const pos = data?.pos
  if (record && typeof pos === "number" && Number.isInteger(pos)) {
    const label = stepLabel(record.flow[pos])
    if (label) return label
  }
  if (data?.phase === "held") return "Held"
  if (data?.phase === "failed") return "Failed"
  if (data?.phase === "done" || data?.status === "done" || data?.status === "approved") return "Done"
  if (record) {
    const label = stepLabel(record.flow[record.run.pos])
    if (label) return label
  }
  return "the board"
}

function movement(entry: HistoryEntry | undefined, type: string | undefined): string {
  const reason = typeof entry?.reason === "string" ? entry.reason : ""
  if (entry?.event === "rejected" || entry?.event === "requeued" || type === "requeued" || reason.startsWith("rejected:") || reason.startsWith("loop_exhausted:"))
    return "sent it back to"
  if (entry?.event === "approved" || entry?.event === "accepted") return "approved it"
  if (entry?.event === "submitted" || entry?.event === "approval_requested") return "answered"
  return "changed it"
}

export function actionWord(action: string): string {
  if (action === "approve") return "approved"
  if (action === "reject" || action === "requeue" || action === "cancel") return "sent back"
  return "answered"
}

export function conflictSentence(board: Board, id: string, action: string, now: Date): string {
  let entry: HistoryEntry | undefined
  try { entry = board.history(id).entries.at(-1) } catch { /* the card has no history */ }
  const last = [...board.events].reverse().find((event) => event.type !== "inbox_applied" && event.type !== "inbox_refused" && touchedIds(event.data).includes(id))
  const who = safeRole(entry?.by?.role) ?? roleOf(last?.data) ?? "someone"
  const what = movement(entry, last?.type)
  const change = what === "sent it back to" ? `${what} ${destination(board, id, last?.data)}` : what
  const ago = relative(now.getTime() - Date.parse(last?.ts ?? now.toISOString()))
  return `Nothing was ${actionWord(action)}. ${id} changed ${ago}: ${who} ${change}`
}
