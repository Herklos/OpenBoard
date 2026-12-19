import { h, type ComponentChildren } from "preact"

export const el = (tag: unknown, props: Record<string, unknown> | null, ...kids: ComponentChildren[]) => h(tag as string, props, ...kids)

export function questionFormKey(id: string, ref: unknown): string {
  return `${id}:${typeof ref === "number" ? ref : ""}`
}

export const settledRowKey = (seq: number, ref?: number) => questionFormKey(String(seq), ref)

export function overruleImpact(row: { id: string; canSendBack?: boolean; cardPhase?: string }): string {
  if (row.canSendBack) return `${row.id} has moved on. Send it back to Ready.`
  return `${row.id} is ${row.cardPhase || "unknown"}. The board cannot show whether the answer was used.`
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

export function questionReplacesCard(item: { question?: unknown; seen?: unknown; gate?: unknown; requeueable?: unknown; blocked?: unknown }): boolean {
  if (!item.question || typeof item.question !== "object") return false
  return item.seen == null && item.gate !== true && item.requeueable !== true && typeof item.blocked !== "string"
}

export function postDisposition(status: number, requestId: string | undefined, thrown = false): "queued" | "failed" {
  if (thrown || status !== 202 || !requestId) return "failed"
  return "queued"
}

export function inboxDisposition(state: string | undefined, refused: boolean): "pending" | "applied" | "refused" {
  if (refused) return "refused"
  if (state === "done" || state === "applied") return "applied"
  return "pending"
}
