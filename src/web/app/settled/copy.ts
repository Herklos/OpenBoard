import { h, type ComponentChildren } from "preact"

export const el = (tag: unknown, props: Record<string, unknown> | null, ...kids: ComponentChildren[]) => h(tag as string, props, ...kids)
export const ec = (tag: string, cls: string, ...kids: ComponentChildren[]) => h(tag, { class: cls }, ...kids)
export const en = (tag: string, ...kids: ComponentChildren[]) => h(tag, null, ...kids)
export const eb = (cls: string, props: Record<string, unknown>, ...kids: ComponentChildren[]) => h("button", { type: "button", class: cls, ...props }, ...kids)
export function clock(value?: unknown): string {
  if (typeof value !== "string" || !value) return ""
  const date = new Date(value)
  const pad = (n: number) => String(n).padStart(2, "0")
  return Number.isNaN(date.getTime()) ? "" : `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function questionFormKey(id: string | { id?: unknown; question?: unknown }, ref?: unknown): string {
  if (typeof id === "object") {
    const question = id.question
    const next = question && typeof question === "object" ? (question as { ref?: unknown }).ref : undefined
    return questionFormKey(String(id.id ?? ""), next)
  }
  return `${id}:${typeof ref === "number" ? ref : ""}`
}

export const settledRowKey = (seq: number, ref?: number) => questionFormKey(String(seq), ref)

export function overruleImpact(row: { id: string; canSendBack?: boolean; cardPhase?: string }): string {
  if (row.canSendBack) return `${row.id} has moved on. Send it back to Ready.`
  return `${row.id} is ${row.cardPhase || "unknown"}. cannot show whether it was used.`
}

export type FilterOption = { id: string; label: string; count: number }

export function settledFilterOptions(categories: { id: string; label: string; count: number }[], settledCount: number): FilterOption[] {
  const kinds = categories.filter((row) => row.id !== "all" && row.count > 0)
  const allCount = kinds.reduce((sum, row) => sum + row.count, 0)
  const body: FilterOption[] = [...kinds.map((row) => ({ id: row.id, label: `${row.label} ${row.count}`, count: row.count })), ...(settledCount > 0 ? [{ id: "settled", label: `Settled ${settledCount}`, count: settledCount }] : [])]
  if (body.length <= 1) return body
  return [{ id: "all", label: `All ${allCount}`, count: allCount }, ...body]
}

export function activeFilter(selected: string, options: { id: string }[]): string {
  if (options.some((row) => row.id === selected)) return selected
  return options[0]?.id ?? "all"
}

export function showsSettled(filter: string): boolean {
  return filter === "all" || filter === "settled"
}

export function questionReplacesCard(item: { question?: unknown; seen?: unknown; gate?: unknown; requeueable?: unknown; blocked?: unknown; blockers?: unknown }): boolean {
  if (!item.question || typeof item.question !== "object") return false
  if (Array.isArray(item.blockers) && item.blockers.some((row) => !!row && typeof row === "object" && (row as { kind?: unknown }).kind !== "question")) return false
  return item.seen == null && item.gate !== true && item.requeueable !== true && typeof item.blocked !== "string"
}

export function bulkApprovable(item: { seen?: unknown }): boolean {
  const seen = item.seen
  if (!seen || typeof seen !== "object") return false
  return (seen as { phase?: unknown }).phase === "awaiting_approval"
}

export function overruleNotice(sendBack: boolean, sentBack: boolean | undefined, id: string, asker: string): string {
  if (!sendBack) return `Overruled. ${asker} notified.`
  if (sentBack === true) return `Overruled. ${id} sent back to Ready.`
  return `Overruled. Saved, but ${id} could not be sent back.`
}

export function postDisposition(status: number, requestId: string | undefined, thrown = false): "queued" | "failed" {
  if (thrown || status !== 202 || !requestId) return "failed"
  return "queued"
}

export function inboxDisposition(state: string | undefined, refused: boolean, missing = false): "pending" | "applied" | "refused" | "cancelled" {
  if (refused) return "refused"
  if (state === "done" || state === "applied") return "applied"
  if (missing || state === "cancelled") return "cancelled"
  return "pending"
}

export type WatchSnap = { id: string; seen: boolean; polls?: number }

const WATCH_BOUND = 3

export function stepWatches(watches: readonly WatchSnap[], items: readonly { requestId?: string; state?: string }[], refusedIds: readonly string[], _settledIds: readonly string[] = []): { watches: WatchSnap[]; events: { id: string; outcome: "applied" | "refused" | "cancelled" | "unconfirmed" }[] } {
  const events: { id: string; outcome: "applied" | "refused" | "cancelled" | "unconfirmed" }[] = []
  const next: WatchSnap[] = []
  for (const watch of watches) {
    const hit = items.find((row) => row.requestId === watch.id)
    if (refusedIds.includes(watch.id)) { events.push({ id: watch.id, outcome: "refused" }); continue }
    if (hit?.state === "done" || hit?.state === "applied") { events.push({ id: watch.id, outcome: "applied" }); continue }
    if (hit?.state === "cancelled") { events.push({ id: watch.id, outcome: "cancelled" }); continue }
    if (hit) { next.push({ id: watch.id, seen: true, polls: 0 }); continue }
    const polls = (watch.polls ?? 0) + 1
    if (watch.seen || polls >= WATCH_BOUND) { events.push({ id: watch.id, outcome: "unconfirmed" }); continue }
    next.push({ id: watch.id, seen: false, polls })
  }
  return { watches: next, events }
}

export function fineErrorFor(rowKey: string, activeKey: string | null, message: string): string {
  return activeKey === rowKey && message ? message : ""
}
