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
  purpose?: string
  role?: string
  session?: string
  model?: string
  note?: string
  at?: string
}

export type IncomingFile = { key: string; name: string; size: number; type: string; preview?: string }

export const IMAGE = /^image\/(png|jpeg|gif|webp)$/

const MB = 1024 * 1024

export function formatBytes(bytes: number): string {
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / MB).toFixed(1)} MB`
}

const plural = (n: number) => n > 1 ? "s" : ""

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
  if (added) notes.push(`${added} file${plural(added)} added`)
  return { items: next, skipped, added, notes }
}

const touch = (items: AttachItem[], key: string, next: (item: AttachItem) => AttachItem, when?: AttachItem["s"]) =>
  items.map((item) => item.key === key && (!when || item.s === when) ? next(item) : item)

export const markProgress = (items: AttachItem[], key: string, p: number) => touch(items, key, (item) => ({ ...item, p }), "up")

export const markDone = (items: AttachItem[], key: string, sha256: string, type?: string) =>
  touch(items, key, (item) => ({ ...item, s: "done", p: 100, sha256, type: type || item.type, err: undefined, retry: undefined }))

export const markError = (items: AttachItem[], key: string) =>
  touch(items, key, (item) => ({ ...item, s: "err", err: "Upload failed", retry: true }))

export const markRetry = (items: AttachItem[], key: string) =>
  touch(items, key, (item) => ({ ...item, s: "up", p: 0, err: undefined, retry: undefined }))

export const removeItem = (items: AttachItem[], key: string) => items.filter((item) => item.key !== key)

export const liveCount = (items: AttachItem[]) => items.filter((item) => item.s !== "err").length

export function attachLabel(items: AttachItem[], word = "Attach"): { text: string; disabled: boolean } {
  const n = liveCount(items)
  return { text: n >= 8 ? `${word} ${n}/10` : word, disabled: n >= MAX_FILES }
}

export const CAP = "Up to 10 files, 10 MB each"

export const fileBlocked = (items: AttachItem[]) => items.some((item) => item.s === "up")

export function attachHint(items: AttachItem[]): string {
  let n = 0
  let bad = 0
  for (const item of items) if (item.s === "up") n++; else if (item.s === "err") bad++
  if (n) return `Waiting for ${n} upload${plural(n)} to finish…`
  return bad ? `${bad} file${plural(bad)} won't be attached.` : ""
}

export const payloadAttachments = (items: AttachItem[]) =>
  items.filter((item) => item.s === "done" && item.sha256).map((item) => ({ sha256: item.sha256!, name: item.name }))
