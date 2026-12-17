export type Attachment = { sha256: string; name: string; type: string; bytes: number; at: string }

type EventLike = { type: string; ts?: string; data: Record<string, unknown> }

export function attachmentsOf(events: readonly EventLike[], id: string): Attachment[] {
  const list: Attachment[] = []
  for (const event of events) {
    if (event.data.id !== id) continue
    const sha256 = event.data.sha256
    if (typeof sha256 !== "string") continue
    if (event.type === "attachment_added") {
      if (list.some((row) => row.sha256 === sha256)) continue
      list.push({
        sha256,
        name: typeof event.data.name === "string" ? event.data.name : "file",
        type: typeof event.data.type === "string" ? event.data.type : "application/octet-stream",
        bytes: typeof event.data.bytes === "number" ? event.data.bytes : 0,
        at: event.ts ?? "",
      })
    } else if (event.type === "attachment_removed") {
      const index = list.findIndex((row) => row.sha256 === sha256)
      if (index >= 0) list.splice(index, 1)
    }
  }
  return list
}
