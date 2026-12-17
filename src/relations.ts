// One hierarchy read model. Stored part_of is the parent. A task with no part_of and one cite of a spec row uses that spec as a derived parent.

import { oneLine } from "./text.ts"

export type HierarchyRecord = {
  id: string
  kind: string
  title?: string
  status?: string
  links: readonly { type: string; target: string }[]
  cites?: readonly string[]
  refs?: readonly string[]
}

export type StoredLink = { id: string; type: string; target: string }

const RELATIONS: Record<string, { type: string; swap?: boolean }> = {
  parent: { type: "part_of" },
  child_of: { type: "part_of" },
  child: { type: "part_of", swap: true },
  "blocked-by": { type: "depends_on" },
  blocked_by: { type: "depends_on" },
  blocks: { type: "depends_on", swap: true },
  relates: { type: "related_to" },
  depends_on: { type: "depends_on" },
  related_to: { type: "related_to" },
  part_of: { type: "part_of" },
  duplicates: { type: "duplicates" },
  ships_in: { type: "ships_in" },
  targets: { type: "targets" },
  supersedes: { type: "supersedes" },
}

export function specCite(kind: unknown, cites: unknown, links: unknown, parentKind: (id: string) => string): { cites?: string[]; links?: { type: string; target: string }[] } {
  const cited = (Array.isArray(cites) ? cites.filter((id): id is string => typeof id === "string") : []).filter(Boolean)
  const list = Array.isArray(links) ? links as { type: string; target: string }[] : undefined
  if (kind !== "task" || cited.length || !list) return { cites: cited.length ? cited : undefined, links: list }
  const part = list.find((link) => link.type === "part_of")
  if (!part) return { cites: undefined, links: list }
  let kindOf = ""
  try { kindOf = parentKind(part.target) } catch { kindOf = "" }
  if (kindOf !== "spec_row") return { cites: undefined, links: list }
  return { cites: [part.target], links: list.filter((link) => link !== part) }
}

export function resolveRelation(relation: string, source: string, target: string): StoredLink {
  const key = relation.trim().toLowerCase()
  const mapped = RELATIONS[key]
  if (!mapped) {
    const error = new Error(`Unknown link type ${key}.`) as Error & { code: string; next: string }
    error.code = "invalid_link_type"
    error.next = `Use ${Object.keys(RELATIONS).join(", ")}.`
    throw error
  }
  if (mapped.swap) return { id: target, type: mapped.type, target: source }
  return { id: source, type: mapped.type, target }
}

export function parentId(record: HierarchyRecord, get: (id: string) => HierarchyRecord | undefined): string | undefined {
  const stored = record.links.find((link) => link.type === "part_of")?.target
  if (stored) return stored
  if (record.kind === "task" && record.cites?.length === 1) {
    const cited = get(record.cites[0]!)
    if (cited?.kind === "spec_row") return cited.id
  }
}

export function childrenOf<T extends HierarchyRecord>(id: string, records: readonly T[], get: (id: string) => HierarchyRecord | undefined): T[] {
  const out: T[] = []
  const seen = new Set<string>()
  for (const record of records) {
    if (seen.has(record.id)) continue
    if (parentId(record, get) !== id) continue
    seen.add(record.id)
    out.push(record)
  }
  return out
}

export function ancestorsOf(id: string, get: (id: string) => HierarchyRecord | undefined): HierarchyRecord[] {
  const chain: HierarchyRecord[] = []
  const seen = new Set<string>([id])
  let current = get(id)
  while (current) {
    const parent = parentId(current, get)
    if (!parent || seen.has(parent)) break
    seen.add(parent)
    const record = get(parent)
    if (!record) break
    chain.push(record)
    current = record
  }
  return chain.reverse()
}

export function sharesHierarchy(a: string, b: string, get: (id: string) => HierarchyRecord | undefined): boolean {
  const under = (start: string, goal: string) => {
    const seen = new Set<string>()
    let current = get(start)
    while (current) {
      const parent = current.links.find((link) => link.type === "part_of")?.target
      if (!parent || seen.has(parent)) return false
      if (parent === goal) return true
      seen.add(parent)
      current = get(parent)
    }
    return false
  }
  return under(a, b) || under(b, a)
}

export function descendantsOf<T extends HierarchyRecord>(root: string, records: readonly T[], get: (id: string) => HierarchyRecord | undefined, max: number): { records: T[]; truncated: boolean } {
  const byParent = new Map<string, T[]>()
  for (const record of records) {
    const parent = parentId(record, get)
    if (!parent) continue
    const list = byParent.get(parent) ?? []
    list.push(record)
    byParent.set(parent, list)
  }
  const out: T[] = []
  const seen = new Set<string>([root])
  const queue = [root]
  let truncated = false
  while (queue.length) {
    const id = queue.shift()!
    for (const child of byParent.get(id) ?? []) {
      if (seen.has(child.id)) continue
      if (out.length >= max) { truncated = true; break }
      seen.add(child.id)
      out.push(child)
      queue.push(child.id)
    }
    if (truncated) break
  }
  return { records: out, truncated }
}

type RelationBrief = { id: string; title?: string }

/** Plain lines for the relations a record view already groups. */
export function relationLines(record: {
  relations?: {
    parent?: RelationBrief[]
    children?: RelationBrief[]
    blocked_by?: RelationBrief[]
    blocks?: RelationBrief[]
    related?: RelationBrief[]
    duplicates?: RelationBrief[]
    duplicated_by?: RelationBrief[]
  }
  rollup?: { done: number; total: number }
}): string[] {
  const rel = record.relations
  if (!rel) return []
  const names = (rows: RelationBrief[] | undefined) => (rows ?? []).map((row) => {
    const title = row.title ? oneLine(row.title).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "") : ""
    return title ? `${row.id} ${title}` : row.id
  }).join(", ")
  const lines: string[] = []
  const parent = names(rel.parent)
  if (parent) lines.push(`parent: ${parent}`)
  if ((rel.children?.length ?? 0) > 0) {
    const done = record.rollup?.done ?? 0
    const total = record.rollup?.total ?? rel.children!.length
    lines.push(`children: ${done}/${total}`)
  }
  for (const [label, key] of [
    ["blocked by", "blocked_by"],
    ["blocks", "blocks"],
    ["related", "related"],
    ["duplicates", "duplicates"],
    ["duplicated by", "duplicated_by"],
  ] as const) {
    const text = names(rel[key])
    if (text) lines.push(`${label}: ${text}`)
  }
  if (!lines.length) return []
  return ["Relations", ...lines.map((line) => `  ${line}`)]
}

/** Names records an old journal left with several parents or a part_of cycle. Read-only. */
export function hierarchyWarnings(records: readonly HierarchyRecord[]): string[] {
  const lines: string[] = []
  for (const record of records) {
    const parents = record.links.filter((link) => link.type === "part_of").map((link) => link.target)
    if (parents.length > 1) lines.push(`${record.id} has more than one parent (${parents.join(", ")})`)
  }
  const byId = new Map(records.map((record) => [record.id, record]))
  const seen = new Set<string>()
  for (const record of records) {
    if (seen.has(record.id)) continue
    const stack: string[] = []
    const inStack = new Set<string>()
    let current: string | undefined = record.id
    const local = new Set<string>()
    while (current && !seen.has(current)) {
      if (inStack.has(current)) {
        lines.push(`cycle ${stack.slice(stack.indexOf(current)).join(", ")}`)
        break
      }
      inStack.add(current)
      stack.push(current)
      local.add(current)
      current = byId.get(current)?.links.find((link) => link.type === "part_of")?.target
    }
    for (const id of local) seen.add(id)
  }
  return lines
}
