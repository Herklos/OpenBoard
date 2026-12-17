import { dirname } from "node:path"
import type { Board } from "../store.ts"
import { attachmentsOf } from "./fold.ts"
import { blobPath } from "./store.ts"

export function attachmentPayload(board: Board, id: string): { name: string; type: string; bytes: number; path: string }[] | undefined {
  const boardDir = dirname(dirname(board.logPath))
  const rows = []
  for (const row of attachmentsOf(board.events, id)) {
    const path = blobPath(boardDir, row.sha256)
    if (!path) continue
    rows.push({ name: row.name, type: row.type, bytes: row.bytes, path })
  }
  return rows.length ? rows : undefined
}

export function withAttachments<T extends object>(board: Board, id: string, body: T): T {
  const attachments = attachmentPayload(board, id)
  return attachments ? { ...body, attachments } : body
}

export function showAttachmentLines(events: Parameters<typeof attachmentsOf>[0], id: string): string[] {
  const rows = attachmentsOf(events, id)
  if (!rows.length) return []
  return ["Attachments:", ...rows.map((row) => `  ${row.name}  ${row.type}  ${row.bytes}  ${row.sha256.slice(0, 12)}`)]
}
