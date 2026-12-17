import { kindById, resolveDomain, taskTypeFor, taskWorkflow } from "./kinds.ts"

const SECTIONS: Record<string, { id: string; heading: string; lines?: boolean }[]> = {
  spec: [{ id: "why", heading: "Why" }],
  task: [{ id: "doneWhen", heading: "Done when" }],
  bug: [{ id: "steps", heading: "Repro" }, { id: "expected", heading: "Expected" }, { id: "actual", heading: "Actual" }],
  decision: [{ id: "context", heading: "Context" }, { id: "options", heading: "Options", lines: true }],
  epic: [{ id: "whyNow", heading: "Why now" }],
  idea: [{ id: "problem", heading: "Problem" }],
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
  for (const section of SECTIONS[row.id] ?? []) {
    const text = section.lines
      ? (lines[section.id] ?? []).map((line) => line.trim()).filter(Boolean).map((line) => `- ${line}`).join("\n")
      : (values[section.id] ?? "").trim()
    if (text) parts.push(`## ${section.heading}\n\n${text}`)
  }
  const acceptance = (row.id === "spec" || row.id === "epic")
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
