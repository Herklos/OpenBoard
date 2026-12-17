import { MAX_STORE_BYTES } from "../../../attachments/limits.ts"

export const LFS_TRACK = 'git lfs track ".board/attachments/**"'
export const LFS_UNTRACK = "git rm -r --cached .board/attachments"
const MB = 1024 * 1024

export function usageSize(bytes: number): string {
  if (bytes < MB) return `${bytes === 0 ? 0 : Math.max(1, Math.round(bytes / 1024))} KB`
  return `${Math.round(bytes / MB)} MB`
}

export function usageText(bytes: number, files: number): string {
  const noun = files === 1 ? "file" : "files"
  return `${usageSize(bytes)} of 1 GB · ${files} ${noun}`
}

export function usageBand(bytes: number, limit = MAX_STORE_BYTES): "ok" | "warn" | "full" {
  if (bytes >= limit) return "full"
  if (bytes * 10 >= limit * 9) return "warn"
  return "ok"
}

export function usageWarning(band: "ok" | "warn" | "full"): string | undefined {
  if (band === "warn") return "Almost full. Uploads stop at 1 GB."
  if (band === "full") return "Store full. New uploads are blocked."
}

const GITIGNORE_LIVE = "Couldn't update .gitignore. Run openboard doctor --fix."
const STALE_LIVE = "Settings changed on disk. Reloaded — try again."
const GENERIC_LIVE = "Couldn't update attachment storage."

export function commitLive(status: number, error?: string, message?: string): { text: string; reload: boolean } {
  if (status === 500 && error === "gitignore_failed") return { text: GITIGNORE_LIVE, reload: false }
  if (status === 409 && error === "settings_stale") return { text: STALE_LIVE, reload: true }
  const text = message?.trim()
  return { text: text ? text : GENERIC_LIVE, reload: false }
}

export function pendingLine(files: number, bytes: number): string | undefined {
  if (!files) return
  const noun = files === 1 ? "file" : "files"
  return `The ${files} ${noun} already here (${usageSize(bytes)}) will show up as new files in git status.`
}
