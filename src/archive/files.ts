import { randomBytes } from "node:crypto"
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { areaOfRelPath, FileArchiveError, isProtectedRelPath, normalizeRelPath, resolveContainedFile } from "./paths.ts"

export type WorkspaceFile = { path: string; area: "board" | "workspace"; bytes: number; updatedAt: string }
export type ArchivedFile = { id: string; originalPath: string; area: "board" | "workspace"; bytes: number; archivedAt: string }
export type FilesListing = { files: WorkspaceFile[]; archived: ArchivedFile[] }

const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".expo", ".next", "coverage", ".cache"])
const MAX_LIST = 500
const ARCHIVE_ID = /^af-[0-9a-f]{12}$/

function archiveRoot(root: string): string { return join(root, ".board", "archive") }
function archiveFilesDir(root: string): string { return join(archiveRoot(root), "files") }
function manifestPath(root: string): string { return join(archiveRoot(root), "manifest.json") }

function readManifest(root: string): ArchivedFile[] {
  const path = manifestPath(root)
  if (!existsSync(path)) return []
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"))
    if (!Array.isArray(parsed)) return []
    return parsed.filter((row): row is ArchivedFile =>
      Boolean(row && typeof row === "object" && typeof row.id === "string" && ARCHIVE_ID.test(row.id) && typeof row.originalPath === "string" && existsSync(join(archiveFilesDir(root), row.id))),
    )
  } catch { return [] }
}

function writeManifest(root: string, entries: ArchivedFile[]): void {
  mkdirSync(archiveFilesDir(root), { recursive: true })
  const target = manifestPath(root)
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  writeFileSync(tmp, JSON.stringify(entries, null, 2) + "\n")
  renameSync(tmp, target)
}

function moveFile(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true })
  try {
    renameSync(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
    copyFileSync(from, to)
    unlinkSync(from)
  }
}

export function listProjectFiles(root: string): FilesListing {
  const files: WorkspaceFile[] = []
  const walk = (dir: string, prefix: string) => {
    if (files.length >= MAX_LIST) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      if (files.length >= MAX_LIST) return
      if (ent.isSymbolicLink()) continue
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue
        if (rel === ".board") {
          const notesDir = join(dir, ".board", "notes")
          if (existsSync(notesDir) && !lstatSync(notesDir).isSymbolicLink()) walk(notesDir, ".board/notes")
          continue
        }
        walk(join(dir, ent.name), rel)
        continue
      }
      if (!ent.isFile() || isProtectedRelPath(rel)) continue
      try {
        const st = statSync(join(dir, ent.name))
        files.push({ path: rel, area: areaOfRelPath(rel), bytes: st.size, updatedAt: st.mtime.toISOString() })
      } catch { /* disappeared during scan */ }
    }
  }
  walk(root, "")
  files.sort((a, b) => a.area === b.area ? a.path.localeCompare(b.path) : a.area === "board" ? -1 : 1)
  const archived = readManifest(root).sort((a, b) => b.archivedAt.localeCompare(a.archivedAt))
  return { files, archived }
}

export function archiveFile(root: string, relPath: string): ArchivedFile {
  const { rel, abs } = resolveContainedFile(root, relPath, { mustExist: true })
  const st = lstatSync(abs)
  const id = `af-${randomBytes(6).toString("hex")}`
  const dest = join(archiveFilesDir(root), id)
  moveFile(abs, dest)
  const entry: ArchivedFile = { id, originalPath: rel, area: areaOfRelPath(rel), bytes: st.size, archivedAt: new Date().toISOString() }
  const entries = readManifest(root)
  entries.push(entry)
  try {
    writeManifest(root, entries)
  } catch (error) {
    try { moveFile(dest, abs) } catch { /* best-effort rollback */ }
    throw error
  }
  return entry
}

export function restoreFile(root: string, id: string): { path: string; id: string } {
  if (typeof id !== "string" || !ARCHIVE_ID.test(id))
    throw new FileArchiveError("invalid_id", "Invalid archived file id.", 400)
  const entries = readManifest(root)
  const index = entries.findIndex((row) => row.id === id)
  if (index < 0) throw new FileArchiveError("not_found", `Archived file not found: ${id}.`, 404)
  const entry = entries[index]!
  const rel = normalizeRelPath(entry.originalPath)
  const { abs } = resolveContainedFile(root, rel, { mustExist: false })
  if (existsSync(abs)) throw new FileArchiveError("already_exists", `A file already exists at ${rel}.`, 409)
  const src = join(archiveFilesDir(root), id)
  if (!existsSync(src)) throw new FileArchiveError("not_found", `Archived blob missing for ${id}.`, 404)
  moveFile(src, abs)
  entries.splice(index, 1)
  try {
    writeManifest(root, entries)
  } catch (error) {
    try { moveFile(abs, src) } catch { /* best-effort rollback */ }
    throw error
  }
  return { path: rel, id }
}

export function deleteWorkspaceFile(root: string, relPath: string): { path: string } {
  const { rel, abs } = resolveContainedFile(root, relPath, { mustExist: true })
  unlinkSync(abs)
  return { path: rel }
}

export function deleteArchivedFile(root: string, id: string): { id: string } {
  if (typeof id !== "string" || !ARCHIVE_ID.test(id))
    throw new FileArchiveError("invalid_id", "Invalid archived file id.", 400)
  const entries = readManifest(root)
  const index = entries.findIndex((row) => row.id === id)
  if (index < 0) throw new FileArchiveError("not_found", `Archived file not found: ${id}.`, 404)
  const blob = join(archiveFilesDir(root), id)
  entries.splice(index, 1)
  writeManifest(root, entries)
  if (existsSync(blob)) unlinkSync(blob)
  return { id }
}
