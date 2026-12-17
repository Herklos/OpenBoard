export type FieldDef = {
  id: string
  label: string
  type: "line" | "text" | "lines" | "segment"
  placeholder?: string
  rows?: number
  optional?: boolean
  pair?: boolean
  short?: string
  max?: number
  len?: number
  countFrom?: number
  options?: string[]
  def?: string
}

export type KindRow = {
  id: string
  label: string
  kind: string
  workflow?: string
  domain: string
  fallback?: string
  parents: string[]
  hint: string
  fields: FieldDef[]
}

const LINES = { max: 12, len: 140, countFrom: 121 }

export const KIND_ROWS: KindRow[] = [
  { id: "spec", label: "Spec", kind: "spec_row", domain: "engineering", parents: ["epic"], hint: "The planner drafts goal, acceptance and scope. You approve it.", fields: [
    { id: "title", type: "line", label: "What should change?", placeholder: "Bound worker retries" },
    { id: "why", type: "text", label: "Why", placeholder: "What hurts today, who it is for, anything out of scope", rows: 3 },
    { id: "done", type: "lines", label: "Must be true when done", placeholder: "Retries stop after 5 attempts", ...LINES },
  ] },
  { id: "task", label: "Task", kind: "task", domain: "engineering", parents: ["spec"], hint: "The builder plans the steps. The reviewer checks Done when.", fields: [
    { id: "type", type: "segment", label: "Type", options: ["Chore", "Feature", "Spike"], def: "Chore" },
    { id: "title", type: "line", label: "What to do", placeholder: "Rotate the staging API keys" },
    { id: "doneWhen", type: "text", label: "Done when", placeholder: "One sentence the reviewer can check", rows: 2 },
  ] },
  { id: "bug", label: "Bug", kind: "task", workflow: "bug-fix", domain: "engineering", parents: ["spec"], hint: "The builder writes the failing test first.", fields: [
    { id: "title", type: "line", label: "What's broken", placeholder: "Login fails on Safari 17" },
    { id: "steps", type: "text", label: "Steps to reproduce", short: "Steps", placeholder: "1. Open /login in Safari 17\n2. Sign in with a valid account", rows: 3 },
    { id: "expected", type: "line", label: "Expected", placeholder: "Lands on the board", pair: true },
    { id: "actual", type: "line", label: "Actual", placeholder: "Spinner, then a 401", pair: true },
  ] },
  { id: "decision", label: "Decision", kind: "decision", domain: "engineering", parents: [], hint: "The planner lays out trade-offs and a recommendation. You decide.", fields: [
    { id: "title", type: "line", label: "Decision to make", placeholder: "Retry budget: per worker or per board?" },
    { id: "context", type: "text", label: "Context", placeholder: "What forces the choice now, constraints, deadline", rows: 3 },
    { id: "options", type: "lines", label: "Options you're considering", short: "Options", placeholder: "Per worker, reset on deploy", max: 3, len: 140, countFrom: 121 },
  ] },
  { id: "epic", label: "Epic", kind: "epic", domain: "projects", parents: [], hint: "The roadmapper breaks it into specs.", fields: [
    { id: "title", type: "line", label: "Outcome", placeholder: "Workers recover from crashes on their own" },
    { id: "whyNow", type: "text", label: "Why now", placeholder: "What it unblocks, and what waiting costs", rows: 3 },
    { id: "done", type: "lines", label: "Done when", placeholder: "No manual restarts for 30 days", ...LINES },
  ] },
  { id: "idea", label: "Idea", kind: "idea", domain: "product", fallback: "projects", parents: [], hint: "The strategist sizes it and suggests a next step.", fields: [
    { id: "title", type: "line", label: "Idea", placeholder: "Weekly digest of pending approvals" },
    { id: "problem", type: "text", label: "Problem · who has it", short: "Problem", placeholder: "Who feels it, and when", rows: 2, optional: true },
  ] },
]

const DOMAIN_ORDER = ["engineering", "projects", "product"]

export function kindById(id: string): KindRow {
  return KIND_ROWS.find((row) => row.id === id) ?? KIND_ROWS[0]!
}

export function resolveDomain(row: KindRow, installed: string[]): string | undefined {
  if (installed.includes(row.domain)) return row.domain
  if (row.fallback && installed.includes(row.fallback)) return row.fallback
}

export function kindGroups(installed: { name: string; title: string }[], current: string): { title: string; rows: KindRow[] }[] {
  const names = new Set(installed.map((row) => row.name))
  const title = new Map(installed.map((row) => [row.name, row.title]))
  const order = [current, ...DOMAIN_ORDER.filter((name) => name !== current)].filter((name) => names.has(name))
  return order.flatMap((name) => {
    const rows = KIND_ROWS.filter((row) => resolveDomain(row, [...names]) === name)
    return rows.length ? [{ title: title.get(name) || name, rows }] : []
  })
}

export function taskWorkflow(type: string): string {
  if (type === "Feature") return "coding-task"
  if (type === "Spike") return "spike"
  return "chore"
}

export function taskTypeFor(type: string, parent?: string): string {
  if (parent?.startsWith("S-") && type === "Chore") return "Feature"
  return type || "Chore"
}

const article = (word: string) => /^[aeiou]/i.test(word) ? "an" : "a"

export function keptNote(labels: string[]): string {
  const list = labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`
  return `${list} ${labels.length > 1 ? "are" : "is"} kept if you switch back.`
}

export function removedNote(id: string, kind: string, parent: string): string {
  return `Removed ${id}: ${article(kind)} ${kind} can't be under ${article(parent)} ${parent}.`
}

export function parentWord(kind: string): string {
  if (kind === "spec_row" || kind === "spec") return "spec"
  if (kind === "epic") return "epic"
  return kind
}
