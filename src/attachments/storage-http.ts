import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { join } from "node:path"
import { commitFlags } from "../install.ts"
import { SettingsError } from "../settings.ts"
import { GitignoreError, setAttachmentsCommit } from "./commit.ts"
import { MAX_STORE_BYTES } from "./limits.ts"
import { storeUsage } from "./store.ts"

type Json = (res: ServerResponse, status: number, body: unknown) => void
type Empty = (res: ServerResponse, status: number, extra?: Record<string, string>) => void

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex")

export function lfsTracked(root: string): boolean {
  let text = ""
  try { text = readFileSync(join(root, ".gitattributes"), "utf8") } catch { return false }
  return text.split("\n").some((line) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) return false
    const token = trimmed.split(/\s+/)[0]
    return (token === ".board/attachments/**" || token === "/.board/attachments/**") && trimmed.includes("filter=lfs")
  })
}

export function storagePayload(root: string, boardDir: string, write: boolean) {
  const usage = storeUsage(boardDir)
  let version = sha("")
  try { version = sha(readFileSync(join(root, ".board", "config.yaml"))) } catch { /* empty */ }
  return { commit: commitFlags(root).attachments, bytes: usage.bytes, files: usage.files, limit: MAX_STORE_BYTES, lfs: lfsTracked(root), version, write }
}

export async function postAttachmentCommit(req: IncomingMessage, res: ServerResponse, deps: {
  root: string
  boardDir: string
  write: boolean
  json: Json
  empty: Empty
  writeChecks: (req: IncomingMessage, res: ServerResponse) => boolean
  acceptWrite: (res: ServerResponse) => boolean
  writeAllowed?: () => boolean
  readLimited: (req: IncomingMessage, limit: number) => Promise<Buffer | null>
}): Promise<void> {
  if (!deps.writeChecks(req, res)) return
  if (!deps.write) { deps.empty(res, 405, { Allow: "GET, HEAD" }); return }
  if (!deps.acceptWrite(res)) return
  const raw = await deps.readLimited(req, 262144)
  if (raw === null) { deps.empty(res, 413); return }
  let payload: Record<string, unknown>
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { deps.json(res, 400, { error: "invalid" }); return }
    payload = parsed as Record<string, unknown>
  } catch { deps.json(res, 400, { error: "invalid" }); return }
  if (typeof payload.commit !== "boolean" || typeof payload.version !== "string" || Object.keys(payload).length !== 2) {
    deps.json(res, 400, { error: "invalid" })
    return
  }
  if (deps.writeAllowed && !deps.writeAllowed()) { if (!res.headersSent) deps.empty(res, 403); return }
  try {
    const saved = setAttachmentsCommit(deps.root, payload.commit, payload.version)
    deps.json(res, 200, { ...storagePayload(deps.root, deps.boardDir, deps.write), ...saved })
  } catch (error) {
    if (error instanceof SettingsError) {
      const status = error.code === "settings_stale" || error.code === "settings_unreadable" ? 409 : 400
      deps.json(res, status, { error: error.code, message: error.message, ...(error.version ? { version: error.version } : {}) })
      return
    }
    if (error instanceof GitignoreError) { deps.json(res, 500, { error: error.code, message: error.message }); return }
    throw error
  }
}
