import { existsSync, lstatSync, realpathSync } from "node:fs"
import { join, sep } from "node:path"

export class FileArchiveError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = "FileArchiveError"
    this.code = code
    this.status = status
  }
}

export function normalizeRelPath(raw: string): string {
  if (typeof raw !== "string") throw new FileArchiveError("invalid_path", "A file path is required.", 400)
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes("\0") || /[\x00-\x1f\x7f]/.test(trimmed))
    throw new FileArchiveError("invalid_path", "Invalid file path.", 400)
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:/.test(trimmed))
    throw new FileArchiveError("invalid_path", "Path must be relative to the project root.", 400)
  const parts = trimmed.replace(/\\/g, "/").split("/")
  if (parts.some((p) => !p || p === "." || p === ".."))
    throw new FileArchiveError("invalid_path", "Path cannot contain empty or traversal segments.", 400)
  return parts.join("/")
}

export function isProtectedRelPath(rel: string): boolean {
  if (rel === ".git" || rel.startsWith(".git/")) return true
  if (rel === "node_modules" || rel.startsWith("node_modules/")) return true
  if (rel === ".board" || rel.startsWith(".board/")) {
    if (rel.startsWith(".board/notes/") && rel.endsWith(".md") && rel.split("/").length === 3) return false
    return true
  }
  return false
}

export function areaOfRelPath(rel: string): "board" | "workspace" {
  return rel.startsWith(".board/") ? "board" : "workspace"
}

export function resolveContainedFile(root: string, raw: string, opts: { mustExist?: boolean } = {}): { rel: string; abs: string; realRoot: string } {
  const rel = normalizeRelPath(raw)
  if (isProtectedRelPath(rel))
    throw new FileArchiveError("protected_path", `${rel} is protected and cannot be archived or deleted.`, 403)
  const realRoot = realpathSync(root)
  const parts = rel.split("/")
  let cur = realRoot
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]!)
    if (!(cur === realRoot || cur.startsWith(realRoot + sep)))
      throw new FileArchiveError("invalid_path", "Path escapes the project root.", 400)
    if (existsSync(cur)) {
      const st = lstatSync(cur)
      if (st.isSymbolicLink())
        throw new FileArchiveError("symlink_forbidden", `Refusing symlink at ${rel}.`, 403)
      if (i < parts.length - 1 && !st.isDirectory())
        throw new FileArchiveError("invalid_path", "Parent path is not a directory.", 400)
      if (i === parts.length - 1 && opts.mustExist && !st.isFile())
        throw new FileArchiveError("not_a_file", `${rel} is not a regular file.`, 400)
    } else if (i === parts.length - 1) {
      let brokenLink = false
      try { brokenLink = lstatSync(cur).isSymbolicLink() } catch { brokenLink = false }
      if (brokenLink) throw new FileArchiveError("symlink_forbidden", `Refusing symlink at ${rel}.`, 403)
      if (opts.mustExist) throw new FileArchiveError("not_found", `File not found: ${rel}.`, 404)
    }
  }
  return { rel, abs: cur, realRoot }
}
