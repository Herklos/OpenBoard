export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_FILES = 10
export const MAX_RECORD_BYTES = 25 * 1024 * 1024
export const ATT_ERR_TOO_MANY = "That record would hold too many attachments."
export const ATT_ERR_OVER_RECORD = "Those attachments are over the 25 MB record limit."
const WAIT_UP = "Waiting for uploads to finish…"

export type PendingFile = { id: string; name: string; state: "up" | "done" | "bad"; sha256?: string; note?: string; bytes?: number }

let fileSeq = 0
export const nextPendingId = () => `f${++fileSeq}`

export function finishPendingUpload(rows: PendingFile[], id: string, patch: Pick<PendingFile, "state"> & Partial<PendingFile>): PendingFile[] {
  return rows.map((row) => row.id === id && row.state === "up" ? { ...row, ...patch } : row)
}

export function rejectComposerFile(rows: PendingFile[], file: { name: string; size: number }, note: string): PendingFile[] {
  return rows.concat([{ id: nextPendingId(), name: file.name, state: "bad", note, bytes: file.size }])
}

export function attachmentCountOk(rows: PendingFile[]): boolean {
  return rows.filter((row) => row.state !== "bad").length < MAX_FILES
}

export function attachmentBytesOk(rows: PendingFile[], extra = 0): boolean {
  const total = rows.filter((row) => row.state === "done" || row.state === "up").reduce((sum, row) => sum + (row.bytes ?? 0), 0) + extra
  return total <= MAX_RECORD_BYTES
}

export function attachmentSetBlocked(rows: PendingFile[]): string | null {
  if (rows.some((row) => row.state === "up")) return WAIT_UP
  const done = rows.filter((row) => row.state === "done")
  if (done.length > MAX_FILES) return ATT_ERR_TOO_MANY
  const total = done.reduce((sum, row) => sum + (row.bytes ?? 0), 0)
  if (total > MAX_RECORD_BYTES) return ATT_ERR_OVER_RECORD
  return null
}

export function attachmentHint(rows: PendingFile[]): string {
  if (rows.some((row) => row.state === "up")) return WAIT_UP
  if (rows.some((row) => row.state === "bad" && row.note === "Over 10 MB")) return "That file is over 10 MB and won't be attached."
  if (rows.some((row) => row.state === "bad" && row.note === "Over 25 MB total")) return ATT_ERR_OVER_RECORD
  if (rows.some((row) => row.state === "bad" && row.note === "Too many files")) return ATT_ERR_TOO_MANY
  if (rows.some((row) => row.state === "bad")) return "That file could not be attached."
  return attachmentSetBlocked(rows) ?? ""
}

export function payloadFiles(rows: PendingFile[]): { sha256: string; name: string }[] {
  return rows.filter((row) => row.state === "done" && row.sha256).map((row) => ({ sha256: row.sha256!, name: row.name }))
}
