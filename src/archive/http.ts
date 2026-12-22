import type { IncomingMessage, ServerResponse } from "node:http"
import { archiveFile, deleteArchivedFile, deleteWorkspaceFile, listProjectFiles, restoreFile } from "./files.ts"
import { FileArchiveError } from "./paths.ts"

export type FilesRouteCtx = {
  root: string
  write: boolean
  readBody: (req: IncomingMessage) => Promise<Buffer | null>
  writeChecks: (req: IncomingMessage, res: ServerResponse) => boolean
  json: (res: ServerResponse, status: number, body: unknown) => void
  onChanged?: () => void
}

export function handleFilesRead(res: ServerResponse, root: string, write: boolean, json: (res: ServerResponse, status: number, body: unknown) => void): void {
  json(res, 200, { write, ...listProjectFiles(root) })
}

export async function handleFilesWrite(path: string, req: IncomingMessage, res: ServerResponse, ctx: FilesRouteCtx): Promise<void> {
  if (!ctx.writeChecks(req, res)) return
  let parsed: unknown
  try {
    const raw = await ctx.readBody(req)
    if (raw === null) { ctx.json(res, 413, { error: "too_large", message: "Request body too large." }); return }
    const text = raw.toString("utf8")
    parsed = text ? JSON.parse(text) : {}
  } catch {
    ctx.json(res, 400, { error: "invalid", message: "Invalid JSON body." })
    return
  }
  const body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  try {
    if (path === "/api/files/archive") {
      if (typeof body.path !== "string") return ctx.json(res, 400, { error: "invalid_path", message: "path is required." })
      const archived = archiveFile(ctx.root, body.path)
      ctx.onChanged?.()
      return ctx.json(res, 200, { archived })
    }
    if (path === "/api/files/restore") {
      if (typeof body.id !== "string") return ctx.json(res, 400, { error: "invalid_id", message: "id is required." })
      const restored = restoreFile(ctx.root, body.id)
      ctx.onChanged?.()
      return ctx.json(res, 200, { restored })
    }
    if (path === "/api/files/delete") {
      if (body.confirm !== true) return ctx.json(res, 400, { error: "confirm_required", message: "Permanent deletion requires explicit confirmation." })
      if (typeof body.id === "string") {
        const deleted = deleteArchivedFile(ctx.root, body.id)
        ctx.onChanged?.()
        return ctx.json(res, 200, { deleted })
      }
      if (typeof body.path === "string") {
        const deleted = deleteWorkspaceFile(ctx.root, body.path)
        ctx.onChanged?.()
        return ctx.json(res, 200, { deleted })
      }
      return ctx.json(res, 400, { error: "invalid_path", message: "path or id is required." })
    }
    ctx.json(res, 404, { error: "not_found" })
  } catch (error) {
    if (error instanceof FileArchiveError) {
      ctx.json(res, error.status, { error: error.code, message: error.message })
      return
    }
    ctx.json(res, 500, { error: "internal", message: "File operation failed." })
  }
}
