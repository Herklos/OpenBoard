import { MAX_FILE_BYTES, MAX_FILES } from "../../../attachments/limits.ts"

export type AttachItem = {
  key: string
  name: string
  size: number
  type: string
  s: "up" | "done" | "err"
  p: number
  err?: string
  retry?: boolean
  sha256?: string
  preview?: string
}

export type IncomingFile = { key: string; name: string; size: number; type: string; preview?: string }

const MB = 1024 * 1024

export function formatBytes(bytes: number): string {
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / MB).toFixed(1)} MB`
}

export function addIncoming(items: AttachItem[], incoming: IncomingFile[]): { items: AttachItem[]; skipped: number; added: number; notes: string[] } {
  let room = MAX_FILES - items.filter((item) => item.s !== "err").length
  const next = items.slice()
  let skipped = 0
  let added = 0
  const notes: string[] = []
  for (const file of incoming) {
    if (file.size > MAX_FILE_BYTES) {
      next.push({ ...file, s: "err", p: 0, err: "Over 10 MB" })
      notes.push(`${file.name} is too large: ${formatBytes(file.size)}, max 10 MB`)
      continue
    }
    if (room <= 0) { skipped++; continue }
    room--
    added++
    next.push({ ...file, s: "up", p: 0 })
  }
  if (skipped) notes.push(`${skipped} not added: 10 files per record.`)
  if (added) notes.push(`${added} file${added > 1 ? "s" : ""} added`)
  return { items: next, skipped, added, notes }
}

export function markProgress(items: AttachItem[], key: string, p: number): AttachItem[] {
  return items.map((item) => item.key === key && item.s === "up" ? { ...item, p } : item)
}

export function markDone(items: AttachItem[], key: string, sha256: string, type?: string): AttachItem[] {
  return items.map((item) => item.key === key ? { ...item, s: "done", p: 100, sha256, type: type || item.type, err: undefined, retry: undefined } : item)
}

export function markError(items: AttachItem[], key: string): AttachItem[] {
  return items.map((item) => item.key === key ? { ...item, s: "err", err: "Upload failed", retry: true } : item)
}

export function markRetry(items: AttachItem[], key: string): AttachItem[] {
  return items.map((item) => item.key === key ? { ...item, s: "up", p: 0, err: undefined, retry: undefined } : item)
}

export function removeItem(items: AttachItem[], key: string): AttachItem[] {
  return items.filter((item) => item.key !== key)
}

export function liveCount(items: AttachItem[]): number {
  return items.filter((item) => item.s !== "err").length
}

export function attachLabel(items: AttachItem[], word = "Attach"): { text: string; disabled: boolean } {
  const n = liveCount(items)
  return { text: n >= 8 ? `${word} ${n}/10` : word, disabled: n >= MAX_FILES }
}

export function fileBlocked(items: AttachItem[]): boolean {
  return items.some((item) => item.s === "up")
}

export function attachHint(items: AttachItem[]): string {
  const n = items.filter((item) => item.s === "up").length
  if (n) return `Waiting for ${n} upload${n > 1 ? "s" : ""} to finish…`
  const bad = items.filter((item) => item.s === "err").length
  if (bad) return `${bad} file${bad > 1 ? "s" : ""} won't be attached.`
  return ""
}

export function payloadAttachments(items: AttachItem[]): { sha256: string; name: string }[] {
  return items.filter((item) => item.s === "done" && item.sha256).map((item) => ({ sha256: item.sha256!, name: item.name }))
}
