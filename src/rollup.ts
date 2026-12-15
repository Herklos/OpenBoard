import { dependencies, published } from "./guards.ts"
import { childrenOf, descendantsOf, type HierarchyRecord } from "./relations.ts"
import type { BoardRecord } from "./store.ts"
import { formatCost, oneLine } from "./text.ts"

export type Rollup = {
  byStatus: Record<string, number>
  byColumn: Record<string, number>
  done: number
  total: number
  percent: number
  cost_usd: number | null
  tokens: number
  missing_cost: number
  open_blockers: number
  failed: number
  truncated?: true
}

type Usage = { tokens?: number; cost_usd?: number; sessions: number }

export function rollup(
  root: string,
  records: readonly BoardRecord[],
  get: (id: string) => BoardRecord | undefined,
  usage: Map<string, Usage>,
  column: (record: BoardRecord) => string,
  max: number,
): Rollup {
  const walked = descendantsOf(root, records, get, max)
  const leaves = walked.records.filter((record) => childrenOf(record.id, records, get).length === 0)
  const byStatus: Record<string, number> = {}
  const byColumn: Record<string, number> = {}
  let done = 0
  let failed = 0
  for (const record of leaves) {
    byStatus[record.status] = (byStatus[record.status] ?? 0) + 1
    const name = column(record)
    byColumn[name] = (byColumn[name] ?? 0) + 1
    if (record.status === "done") done++
    if (record.status === "failed") failed++
  }
  let tokens = 0
  let cost = 0
  let knownCost = false
  let missing_cost = 0
  let open_blockers = 0
  for (const record of walked.records) {
    const row = usage.get(record.id)
    if (row?.tokens !== undefined) tokens += row.tokens
    if (row && row.sessions > 0 && row.cost_usd === undefined) missing_cost++
    if (row?.cost_usd !== undefined) { cost += row.cost_usd; knownCost = true }
    if (dependencies(record).some((id) => !published(get(id)))) open_blockers++
  }
  const total = leaves.length
  const percent = total <= 0 ? 0 : Math.round((done / total) * 100)
  return {
    byStatus, byColumn, done, total, percent,
    cost_usd: knownCost ? cost : missing_cost ? null : 0,
    tokens, missing_cost, open_blockers, failed,
    ...(walked.truncated ? { truncated: true as const } : {}),
  }
}

export function rollupCost(row: Pick<Rollup, "cost_usd" | "missing_cost">): string {
  const parts: string[] = []
  if (row.cost_usd !== null) parts.push(formatCost(row.cost_usd))
  if (row.missing_cost) parts.push(`+${row.missing_cost} unknown`)
  return parts.join(" ")
}

export function formatTree(root: string, records: readonly BoardRecord[], get: (id: string) => BoardRecord | undefined, usage: Map<string, Usage>, max = 200): string {
  const lines: string[] = []
  const seen = new Set<string>()
  const walk = (id: string, depth: number) => {
    if (seen.has(id) || lines.length >= max) return
    seen.add(id)
    const record = get(id)
    if (!record) return
    const kids = childrenOf(id, records, get)
    let extra = ""
    if (kids.length) {
      const row = rollup(id, records, get, usage, () => "queued", max)
      const seen = new Set<string>()
      const used = (start: string): boolean => {
        if (seen.has(start)) return false
        seen.add(start)
        return childrenOf(start, records, get).some((child) => (usage.get(child.id)?.sessions ?? 0) > 0 || used(child.id))
      }
      const cost = used(id) ? rollupCost(row) : ""
      extra = ` ${row.done}/${row.total} (${row.percent}%)${cost ? ` ${cost}` : ""}`
    }
    const title = oneLine(record.title ?? "")
    lines.push(`${"  ".repeat(depth)}${record.id}${title ? ` ${title}` : ""} ${record.kind} ${record.status}${extra}`)
    for (const child of kids) walk(child.id, depth + 1)
  }
  walk(root, 0)
  return lines.join("\n")
}

