import { closeSync, openSync, readSync, statSync } from "node:fs"
import { basename, dirname } from "node:path"
import { Board, BoardError } from "../store.ts"
import { attachmentsOf } from "./fold.ts"
import { MAX_FILES, MAX_RECORD_BYTES } from "./limits.ts"
import { sniff } from "./sniff.ts"
import { blobPath } from "./store.ts"

const SHA = /^[a-f0-9]{64}$/

export type AttachmentRef = { sha256: string; name: string }

export function sanitiseName(input: string): string {
  const base = basename(input.replaceAll("\\", "/")).replace(/\p{Cc}/gu, "").trim()
  const name = base || "file"
  if (name.length <= 120) return name
  const dot = name.lastIndexOf(".")
  if (dot > 0 && name.length - dot <= 16 && 120 - (name.length - dot) > 0) return name.slice(0, 120 - (name.length - dot)) + name.slice(dot)
  return name.slice(0, 120)
}

export function parseFiles(value: unknown): AttachmentRef[] {
  if (!Array.isArray(value) || value.length > MAX_FILES) throw new BoardError("invalid_attachment", "A record takes at most 10 attachments.")
  return value.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new BoardError("invalid_attachment", "An attachment needs a sha256 and a name.")
    const sha256 = (row as { sha256?: unknown }).sha256
    const name = (row as { name?: unknown }).name
    if (typeof sha256 !== "string" || !SHA.test(sha256) || typeof name !== "string")
      throw new BoardError("invalid_attachment", "An attachment needs a sha256 and a name.")
    return { sha256, name: sanitiseName(name) }
  })
}

function blobMeta(boardDir: string, sha256: string): { type: string; bytes: number } {
  const path = blobPath(boardDir, sha256)
  if (!path) throw new BoardError("attachment_missing", `Attachment ${sha256} is not in the store.`)
  const bytes = statSync(path).size
  const head = Buffer.alloc(Math.min(bytes, 8192))
  const fd = openSync(path, "r")
  try { readSync(fd, head, 0, head.length, 0) } finally { closeSync(fd) }
  return { type: sniff(head), bytes }
}

function unique(files: AttachmentRef[]): AttachmentRef[] {
  const seen = new Set<string>()
  const out: AttachmentRef[] = []
  for (const file of files) {
    if (seen.has(file.sha256)) continue
    seen.add(file.sha256)
    out.push(file)
  }
  return out
}

export function stageAttachments(boardDir: string, value: unknown): AttachmentRef[] | undefined {
  if (value === undefined) return
  const files = unique(parseFiles(value))
  let bytes = 0
  for (const file of files) bytes += blobMeta(boardDir, file.sha256).bytes
  if (files.length > MAX_FILES || bytes > MAX_RECORD_BYTES) throw new BoardError("attachment_limit", "That record would hold too many attachments.")
  return files
}

export function applyAttach(board: Board, boardDir: string, id: string, files: AttachmentRef[], extra?: Record<string, unknown>): { id: string } {
  try { board.get(id) } catch (error) {
    if (error instanceof BoardError && error.code === "not_found") throw error
    throw error
  }
  const current = attachmentsOf(board.events, id)
  const metas = unique(files).map((file) => ({ ...file, ...blobMeta(boardDir, file.sha256) }))
  const adding = metas.filter((file) => !current.some((row) => row.sha256 === file.sha256))
  const bytes = current.reduce((sum, row) => sum + row.bytes, 0) + adding.reduce((sum, row) => sum + row.bytes, 0)
  if (current.length + adding.length > MAX_FILES || bytes > MAX_RECORD_BYTES)
    throw new BoardError("attachment_limit", "That record would hold too many attachments.")
  for (const file of adding) board.note("attachment_added", { id, sha256: file.sha256, name: file.name, type: file.type, bytes: file.bytes, ...extra })
  return { id }
}

export function applyOwnedAttachment(board: Board, action: string, args: Record<string, unknown>): { id: string } {
  const id = typeof args.id === "string" ? args.id : ""
  if (id && board.get(id).archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before changing attachments.")
  if (action === "detach") return applyDetach(board, id, typeof args.sha256 === "string" ? args.sha256 : "")
  return applyAttach(board, dirname(dirname(board.logPath)), id, parseFiles(args.files))
}

export function applyDetach(board: Board, id: string, sha256: string): { id: string; sha256: string } {
  if (!SHA.test(sha256)) throw new BoardError("invalid_attachment", "sha256 must be 64 hex characters.")
  try { board.get(id) } catch (error) {
    if (error instanceof BoardError && error.code === "not_found") throw error
    throw error
  }
  if (!attachmentsOf(board.events, id).some((row) => row.sha256 === sha256))
    throw new BoardError("not_found", `Attachment ${sha256} is not on ${id}.`)
  board.note("attachment_removed", { id, sha256 })
  return { id, sha256 }
}
