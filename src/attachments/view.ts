import { dirname } from "node:path"
import type { Config } from "../config.ts"
import { Board } from "../store.ts"
import { attachmentCounts, attachmentsOf } from "./fold.ts"
import { blobPath } from "./store.ts"

export function recordAttachments(logPath: string, config: Config, id: string): { attachments?: { sha256: string; name: string; type: string; bytes: number; at?: string; purpose?: string; role?: string; session?: string; model?: string; note?: string }[] } {
  const board = Board.openReadOnly(logPath, config)
  try {
    const rows = attachmentsOf(board.events, id).map(({ sha256, name, type, bytes, at, purpose, role, session, model, note }) => ({
      sha256, name, type, bytes,
      ...(at ? { at } : {}),
      ...(purpose ? { purpose } : {}),
      ...(role ? { role } : {}),
      ...(session ? { session } : {}),
      ...(model ? { model } : {}),
      ...(note ? { note } : {}),
    }))
    return rows.length ? { attachments: rows } : {}
  } finally { board.close() }
}

export function stampBoard<T>(board: Board, body: T): T {
  const counts = attachmentCounts(board.events)
  const walk = (columns: { cards?: { id?: string; attachments?: number }[] }[] | undefined) => {
    for (const column of columns ?? []) for (const card of column.cards ?? []) {
      const n = card.id ? counts.get(card.id) ?? 0 : 0
      if (n) card.attachments = n
    }
  }
  const bag = body as { columns?: { cards?: { id?: string; attachments?: number }[] }[]; offscreen?: { columns?: { cards?: { id?: string; attachments?: number }[] }[] } }
  walk(bag.columns)
  walk(bag.offscreen?.columns)
  return body
}

export function attachmentPayload(board: Board, id: string): { name: string; type: string; bytes: number; path: string; purpose?: string; by?: string; session?: string }[] | undefined {
  const boardDir = dirname(dirname(board.logPath))
  const rows = []
  for (const row of attachmentsOf(board.events, id)) {
    const path = blobPath(boardDir, row.sha256)
    if (!path) continue
    rows.push({
      name: row.name, type: row.type, bytes: row.bytes, path,
      ...(row.purpose ? { purpose: row.purpose } : {}),
      ...(row.role ? { by: row.role } : {}),
      ...(row.session ? { session: row.session } : {}),
    })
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
  return ["Attachments:", ...rows.map((row) => {
    const mark = [row.purpose, row.role].filter((part) => part).join("  ")
    return `  ${row.name}${mark ? `  ${mark}` : ""}  ${row.type}  ${row.bytes}  ${row.sha256.slice(0, 12)}`
  })]
}
