// Groups and formats the records returned by the board RPC.
export type ViewRecord = {
  id: string
  title: string
  kind: string
  status: string
  phase: string
  step?: string
  body: string
  links?: readonly { type: string; direction?: string; target: string }[]
  tags?: readonly string[]
}

export function groupBoard(all: readonly ViewRecord[], needsYou: readonly ViewRecord[]) {
  const groups = new Map(
    ["Needs you", "open", "approved", "done", "held", "failed"].map((title) => [title, { title, records: [] as ViewRecord[] }]),
  )
  const seen = new Set<string>()
  for (const [records, category] of [[needsYou, "Needs you"], [all, undefined]] as const) {
    for (const record of records) {
      if (seen.has(record.id)) continue
      seen.add(record.id)
      const title = category ?? record.status
      const group = groups.get(title) ?? { title, records: [] }
      group.records.push(record)
      groups.set(title, group)
    }
  }
  return [...groups.values()].filter((group) => group.records.length)
}

export function recordLine(record: ViewRecord) {
  return `${record.id} ${record.title} (${record.phase})`
}

export function approvalHowTo(record: ViewRecord) {
  return `Answer the OpenBoard approval form, or run /approve ${record.id} approve (or /approve ${record.id} reject) from the owner agent.`
}

export function recordDetail(record: ViewRecord) {
  return [
    `${record.id} ${record.title}`,
    `Kind: ${record.kind}`,
    `Status: ${record.status}`,
    `Phase: ${record.phase}`,
    record.step && `Step: ${record.step}`,
    record.body,
    ...record.links?.map(({ type, direction, target }) => [type, direction, target].filter(Boolean).join(" ")) ?? [],
    record.tags?.length && `Tags: ${record.tags.join(", ")}`,
    record.phase === "awaiting_approval" && approvalHowTo(record),
  ].filter(Boolean).join("\n")
}
