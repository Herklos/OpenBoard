export type KindId = "task" | "bug" | "spec" | "epic" | "decision" | "idea"
export type TaskType = "Chore" | "Feature" | "Spike"

export type KindRow = {
  id: KindId
  kind: string
  workflow?: string
  domain: string
  fallback?: string
  fields: string[]
  accept?: boolean
  taskTypes?: TaskType[]
  parents: string[]
}

export const KIND_ROWS: KindRow[] = [
  { id: "task", kind: "task", domain: "engineering", fields: ["doneWhen"], taskTypes: ["Chore", "Feature", "Spike"], parents: ["spec"] },
  { id: "bug", kind: "task", workflow: "bug-fix", domain: "engineering", fields: ["steps", "expected", "actual"], parents: ["spec"] },
  { id: "spec", kind: "spec_row", domain: "engineering", fields: ["why"], accept: true, parents: ["epic"] },
  { id: "epic", kind: "epic", domain: "projects", fields: ["whyNow"], accept: true, parents: [] },
  { id: "decision", kind: "decision", domain: "engineering", fields: ["context", "options"], parents: [] },
  { id: "idea", kind: "idea", domain: "product", fallback: "projects", fields: ["problem"], parents: [] },
]

export function removedParentNote(id: string, kind: string, parent: string): string {
  const article = (word: string) => /^[aeiou]/i.test(word) ? "an" : "a"
  return `Removed ${id}: ${article(kind)} ${kind} can't be under ${article(parent)} ${parent}.`
}

export function parentKindOf(id: string): string {
  if (id.startsWith("E-")) return "epic"
  if (id.startsWith("S-")) return "spec"
  return ""
}

export function composerParent(input: { kindId: KindId; parent?: string }): string | undefined {
  const row = kindById(input.kindId)
  const held = parentKindOf(input.parent ?? "")
  if (!input.parent || !held || !row.parents.includes(held)) return undefined
  return input.parent
}

export const HEADINGS: Record<string, string> = {
  why: "Why",
  whyNow: "Why now",
  doneWhen: "Done when",
  steps: "Repro",
  expected: "Expected",
  actual: "Actual",
  context: "Context",
  options: "Options",
  problem: "Problem",
}

export const LINE_FIELDS = new Set(["options"])

export function kindById(id: string): KindRow {
  return KIND_ROWS.find((row) => row.id === id) ?? KIND_ROWS[0]!
}

export function resolveDomain(row: KindRow, installed: string[]): string | undefined {
  if (installed.includes(row.domain)) return row.domain
  if (row.fallback && installed.includes(row.fallback)) return row.fallback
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

export function composerPayload(input: {
  id: string
  installed: string[]
  values?: Record<string, string>
  lines?: Record<string, string[]>
  taskType?: string
  parent?: string
  attachments?: { sha256: string; name: string }[]
}): Record<string, unknown> {
  const row = kindById(input.id)
  const values = input.values ?? {}
  const lines = input.lines ?? {}
  const type = row.id === "task" ? taskTypeFor(input.taskType || "Chore", input.parent) : ""
  const parts: string[] = []
  for (const field of row.fields) {
    const text = LINE_FIELDS.has(field)
      ? (lines[field] ?? []).map((line) => line.trim()).filter(Boolean).map((line) => `- ${line}`).join("\n")
      : (values[field] ?? "").trim()
    if (!text) continue
    const heading = HEADINGS[field]
    parts.push(heading ? `## ${heading}\n\n${text}` : text)
  }
  const acceptance = row.accept
    ? (lines.done ?? []).map((line) => line.trim()).filter(Boolean).slice(0, 12)
    : []
  const workflow = row.workflow ?? (type ? taskWorkflow(type) : undefined)
  return {
    kind: row.kind,
    ...(workflow ? { workflow } : {}),
    domain: resolveDomain(row, input.installed) ?? row.domain,
    title: (values.title ?? "").trim(),
    body: parts.join("\n\n"),
    ...(acceptance.length ? { fields: { acceptance: acceptance.map((text, index) => ({ id: `a${index + 1}`, text })) } } : {}),
    ...(composerParent({ kindId: row.id, parent: input.parent }) ? { parent: input.parent } : {}),
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
  }
}
