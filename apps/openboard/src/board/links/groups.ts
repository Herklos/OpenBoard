export type LinkBrief = { id?: string; title?: string; kind?: string; status?: string; column?: string; phase?: string; state?: string }
export type LinkPill = { text: string; tone: "ok" | "warn" | "danger" | "neutral" }
export type LinkRow = { id: string; title: string; done: boolean; pill: LinkPill }
export type LinkGroup = { key: string; label: string; suffix: string; collapsed: boolean; rows: LinkRow[] }

type RelationKey = "blocked_by" | "blocks" | "parent" | "children" | "superseded_by" | "supersedes" | "duplicates" | "duplicated_by" | "spec" | "derived_from" | "ships_in" | "related"

const PRECEDENCE = "blocked_by blocks parent children superseded_by supersedes duplicates duplicated_by spec derived_from ships_in related".split(" ") as RelationKey[]
const DISPLAY = "blocked_by blocks parent superseded_by duplicates spec derived_from ships_in supersedes duplicated_by related children".split(" ") as RelationKey[]
const LABELS: Record<string, string> = {
  blocked_by: "Blocked by",
  blocks: "Blocks",
  parent: "Part of",
  superseded_by: "Replaced by",
  duplicates: "Duplicate of",
  spec: "Spec",
  derived_from: "Based on",
  ships_in: "Ships in",
  supersedes: "Replaces",
  duplicated_by: "Duplicated by",
  related: "Related",
  children: "Children",
}

function byId(a: LinkBrief, b: LinkBrief): number {
  return String(a.id).localeCompare(String(b.id), undefined, { numeric: true })
}

function rowsOf(value: unknown): LinkBrief[] {
  if (!Array.isArray(value)) return []
  return value.filter((row) => row && typeof row === "object" && typeof (row as LinkBrief).id === "string" && (row as LinkBrief).id) as LinkBrief[]
}

function faceBadge(brief: LinkBrief): string {
  const phase = String(brief.phase ?? "")
  const column = String(brief.column ?? "")
  const status = String(brief.status ?? brief.state ?? "")
  if (status === "blocked") return "Blocked"
  if (phase.startsWith("leased") || column === "in_progress" || column === "in_review" || status === "running") return "Running"
  if (phase === "awaiting_approval" || column === "needs_you" || status === "review") return "Needs review"
  if (phase === "done" || column === "done" || status === "done") return "Done"
  if (phase === "held" || column === "held" || column === "failed") return "Blocked"
  if (status === "ready" || brief.state === "ready" || (column === "queued" && status !== "open")) return "Ready"
  return "Draft"
}

export function briefPill(brief: LinkBrief): LinkPill {
  const column = String(brief.column ?? "")
  if (column === "in_review" || column === "review") return { text: "Review", tone: "neutral" }
  if (column === "needs_you" || column === "held") return { text: "Needs you", tone: "warn" }
  const badge = faceBadge(brief)
  const text = badge === "Needs review" ? "Needs you" : badge
  const tone: LinkPill["tone"] = text === "Done" ? "ok" : text === "Needs you" ? "warn" : text === "Blocked" ? "danger" : "neutral"
  return { text, tone }
}

function suffixFor(key: string, open: number, done: number, total: number, selfDone: boolean): string {
  if (key === "blocks" && !selfDone && open > 0) return open === 1 ? "1 card waits on this" : `${open} cards wait on this`
  if (key === "blocked_by" && open > 0) return `Waiting on ${open}`
  if (key === "children") return `${done} of ${total} done`
  return ""
}

export function linkGroups(relations: Record<string, unknown> | null | undefined, selfDone: boolean): LinkGroup[] {
  const source = relations ?? {}
  const seen = new Set<string>()
  const picked = new Map<string, LinkBrief[]>()
  for (const key of PRECEDENCE) {
    const rows: LinkBrief[] = []
    for (const brief of rowsOf(source[key])) {
      const id = String(brief.id)
      if (seen.has(id)) continue
      seen.add(id)
      rows.push(brief)
    }
    if (rows.length) picked.set(key, rows)
  }
  const groups: LinkGroup[] = []
  for (const key of DISPLAY) {
    const rows = picked.get(key)
    if (!rows?.length) continue
    const open = rows.filter((row) => String(row.column ?? "") !== "done").sort(byId)
    const done = rows.filter((row) => String(row.column ?? "") === "done").sort(byId)
    const ordered = [...open, ...done]
    groups.push({
      key,
      label: LABELS[key] ?? key,
      suffix: suffixFor(key, open.length, done.length, ordered.length, selfDone),
      collapsed: ordered.length > 4,
      rows: ordered.map((row) => ({
        id: String(row.id),
        title: typeof row.title === "string" ? row.title : "",
        done: String(row.column ?? "") === "done",
        pill: briefPill(row),
      })),
    })
  }
  return groups
}
