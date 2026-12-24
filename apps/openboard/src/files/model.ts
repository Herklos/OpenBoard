import type { ArchivedFile, WorkspaceFile } from "@openboard/api"

export type FilesTab = "active" | "archived"

export function filterActiveFiles(files: WorkspaceFile[], query: string): WorkspaceFile[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return files
  return files.filter((file) => file.path.toLowerCase().includes(needle))
}

export function filterArchivedFiles(files: ArchivedFile[], query: string): ArchivedFile[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return files
  return files.filter((file) => file.originalPath.toLowerCase().includes(needle))
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
export function splitFilePath(path: string): [string, string] {
  const cut = path.lastIndexOf("/") + 1
  return [path.slice(0, cut), path.slice(cut)]
}
