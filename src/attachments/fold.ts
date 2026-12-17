export type Attachment = { sha256: string; name: string; type: string; bytes: number; at: string; purpose?: string; role?: string; session?: string; model?: string; note?: string }

type EventLike = { type: string; ts?: string; data: Record<string, unknown> }

export function attachmentsOf(events: readonly EventLike[], id: string): Attachment[] {
  const list: Attachment[] = []
  for (const event of events) {
    if (event.data.id !== id) continue
    const sha256 = event.data.sha256
    if (typeof sha256 !== "string") continue
    if (event.type === "attachment_added") {
      if (list.some((row) => row.sha256 === sha256)) continue
      const text = (key: string) => typeof event.data[key] === "string" && event.data[key] ? event.data[key] as string : undefined
      const purpose = text("purpose")
      const role = text("role")
      const session = text("session")
      const model = text("model")
      const note = text("note")
      list.push({
        sha256,
        name: typeof event.data.name === "string" ? event.data.name : "file",
        type: typeof event.data.type === "string" ? event.data.type : "application/octet-stream",
        bytes: typeof event.data.bytes === "number" ? event.data.bytes : 0,
        at: event.ts ?? "",
        ...(purpose ? { purpose } : {}),
        ...(role ? { role } : {}),
        ...(session ? { session } : {}),
        ...(model ? { model } : {}),
        ...(note ? { note } : {}),
      })
    } else if (event.type === "attachment_removed") {
      const index = list.findIndex((row) => row.sha256 === sha256)
      if (index >= 0) list.splice(index, 1)
    }
  }
  return list
}

export function attachmentCounts(events: readonly EventLike[]): Map<string, number> {
  const lists = new Map<string, string[]>()
  for (const event of events) {
    if (event.type !== "attachment_added" && event.type !== "attachment_removed") continue
    const id = event.data.id
    const sha256 = event.data.sha256
    if (typeof id !== "string" || typeof sha256 !== "string") continue
    const list = lists.get(id) ?? []
    if (!lists.has(id)) lists.set(id, list)
    if (event.type === "attachment_added") {
      if (!list.includes(sha256)) list.push(sha256)
    } else {
      const index = list.indexOf(sha256)
      if (index >= 0) list.splice(index, 1)
    }
  }
  const counts = new Map<string, number>()
  for (const [id, list] of lists) if (list.length) counts.set(id, list.length)
  return counts
}
