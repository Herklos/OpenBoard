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
}

export const KIND_ROWS: KindRow[] = [
  { id: "task", kind: "task", domain: "engineering", fields: ["doneWhen"], taskTypes: ["Chore", "Feature", "Spike"] },
  { id: "bug", kind: "task", workflow: "bug-fix", domain: "engineering", fields: ["steps", "expected", "actual"] },
  { id: "spec", kind: "spec_row", domain: "engineering", fields: ["why"], accept: true },
  { id: "epic", kind: "epic", domain: "projects", fields: ["whyNow"], accept: true },
  { id: "decision", kind: "decision", domain: "engineering", fields: ["context", "options"] },
  { id: "idea", kind: "idea", domain: "product", fallback: "projects", fields: ["problem"] },
]

const HEADINGS: Record<string, string> = {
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

const LINE_FIELDS = new Set(["options"])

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
    ...(input.parent ? { parent: input.parent } : {}),
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
  }
}
