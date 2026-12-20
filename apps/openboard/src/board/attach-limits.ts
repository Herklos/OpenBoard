export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_FILES = 10
export const MAX_RECORD_BYTES = 25 * 1024 * 1024

export type PendingFile = { name: string; state: "up" | "done" | "bad"; sha256?: string; note?: string; bytes?: number }

export function attachmentCountOk(rows: PendingFile[]): boolean {
  return rows.filter((row) => row.state !== "bad").length < MAX_FILES
}

export function attachmentBytesOk(rows: PendingFile[], extra = 0): boolean {
  const total = rows.filter((row) => row.state === "done" || row.state === "up").reduce((sum, row) => sum + (row.bytes ?? 0), 0) + extra
  return total <= MAX_RECORD_BYTES
}

export function attachmentSetBlocked(rows: PendingFile[]): string | null {
  if (rows.some((row) => row.state === "up")) return "Waiting for uploads to finish…"
  const done = rows.filter((row) => row.state === "done")
  if (done.length > MAX_FILES) return "That record would hold too many attachments."
  const total = done.reduce((sum, row) => sum + (row.bytes ?? 0), 0)
  if (total > MAX_RECORD_BYTES) return "Those attachments are over the 25 MB record limit."
  return null
}

export function attachmentHint(rows: PendingFile[]): string {
  if (rows.some((row) => row.state === "up")) return "Waiting for uploads to finish…"
  if (rows.some((row) => row.state === "bad" && row.note === "Over 10 MB")) return "That file is over 10 MB and won't be attached."
  if (rows.some((row) => row.state === "bad" && row.note === "Over 25 MB total")) return "Those attachments are over the 25 MB record limit."
  if (rows.some((row) => row.state === "bad" && row.note === "Too many files")) return "That record would hold too many attachments."
  if (rows.some((row) => row.state === "bad")) return "That file could not be attached."
  return attachmentSetBlocked(rows) ?? ""
}

export function payloadFiles(rows: PendingFile[]): { sha256: string; name: string }[] {
  return rows.filter((row) => row.state === "done" && row.sha256).map((row) => ({ sha256: row.sha256!, name: row.name }))
}
