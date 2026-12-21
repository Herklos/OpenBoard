import { createReadStream } from "node:fs"
import { lstatSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { Board, BoardError } from "../store.ts"
import { loadConfig, type Config } from "../config.ts"
import { MAX_FILE_BYTES } from "./limits.ts"
import { sanitiseName } from "./apply.ts"
import { blobPath, putStream } from "./store.ts"

type Json = (res: ServerResponse, status: number, body: unknown) => void
type Empty = (res: ServerResponse, status: number) => void

const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export async function putAttachment(req: IncomingMessage, res: ServerResponse, deps: {
  boardDir: string
  logPath: string
  config: Config
  write: boolean
  json: Json
  empty: Empty
  writeChecks: (req: IncomingMessage, res: ServerResponse) => boolean
  acceptWrite: (res: ServerResponse) => boolean
  writeAllowed?: () => boolean
}): Promise<void> {
  if (!deps.writeChecks(req, res)) return
  if (!deps.write) { deps.empty(res, 403); return }
  const guard = Board.openReadOnly(deps.logPath, deps.config ?? loadConfig(deps.boardDir))
  try {
    const refusal = guard.formatRefusal()
    if (refusal) { deps.json(res, 409, { error: refusal.code, message: refusal.message, next: refusal.next }); return }
  } finally { guard.close() }
  const chunked = String(req.headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")
  const length = req.headers["content-length"]
  if (chunked || length === undefined) { deps.empty(res, 413); return }
  const declared = Number(length)
  if (!Number.isInteger(declared) || declared < 0 || declared > MAX_FILE_BYTES) { deps.empty(res, 413); return }
  if (declared === 0) { req.resume(); deps.empty(res, 400); return }
  let name = "file"
  const header = req.headers["x-filename"]
  if (header !== undefined) {
    const raw = Array.isArray(header) ? header[0] ?? "" : header
    if (raw.length > 200) { deps.json(res, 400, { error: "invalid" }); return }
    try { name = sanitiseName(decodeURIComponent(raw)) } catch { deps.json(res, 400, { error: "invalid" }); return }
  }
  if (!deps.acceptWrite(res)) return
  try {
    const put = await putStream(deps.boardDir, req, declared, deps.writeAllowed)
    deps.json(res, put.created ? 201 : 200, { sha256: put.sha256, name, type: put.type, bytes: put.bytes })
  } catch (error) {
    if (res.headersSent) return
    if (error instanceof BoardError && error.code === "read_only") { deps.empty(res, 403); return }
    if (error instanceof BoardError && error.code === "store_full") deps.json(res, 507, { error: error.code, message: error.message })
    else if (error instanceof BoardError && error.code === "too_large") deps.empty(res, 413)
    else if (error instanceof BoardError && error.code === "empty") deps.empty(res, 400)
    else deps.empty(res, 400)
  }
}

const miss = (res: ServerResponse) => {
  res.writeHead(404, {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Cache-Control": "private, max-age=31536000, immutable",
  })
  res.end()
}

export function getAttachment(req: IncomingMessage, res: ServerResponse, boardDir: string, sha: string): void {
  if (!/^[a-f0-9]{64}$/.test(sha)) { miss(res); return }
  const path = blobPath(boardDir, sha)
  if (!path) { miss(res); return }
  let size = 0
  try {
    const st = lstatSync(path)
    if (st.isSymbolicLink() || !st.isFile()) { miss(res); return }
    size = st.size
  } catch { miss(res); return }
  const ext = path.slice(path.lastIndexOf(".") + 1)
  const type = ext === "png" ? "image/png" : ext === "jpg" ? "image/jpeg" : ext === "gif" ? "image/gif" : ext === "webp" ? "image/webp" : "application/octet-stream"
  const inline = INLINE.has(type)
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Type": inline ? type : "application/octet-stream",
    "Content-Length": String(size),
  }
  if (!inline) headers["Content-Disposition"] = `attachment; filename="${sha.slice(0, 12)}.${ext}"`
  res.writeHead(200, headers)
  if (req.method === "HEAD") { res.end(); return }
  createReadStream(path).pipe(res)
}


export { recordAttachments, stampBoard } from "./view.ts"
