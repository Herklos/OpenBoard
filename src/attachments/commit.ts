import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { commitFlags, gitignoreText, readInstall, withConfigLock, writeAtomic } from "../install.ts"
import { writeSettings } from "../settings.ts"

const CONFIG = ".board/config.yaml"

export class GitignoreError extends Error {
  readonly code = "gitignore_failed"
  constructor() {
    super("Couldn't update .gitignore. Run openboard doctor --fix.")
    this.name = "GitignoreError"
  }
}

function backupTag(root: string): string {
  const version = readInstall(root)?.version
  return version && /^[\w.+-]+$/.test(version) ? version : "unknown"
}

export function setAttachmentsCommit(root: string, commit: boolean, version: string): { commit: boolean; backup?: string } {
  return withConfigLock(root, () => {
  const configPath = join(root, CONFIG)
  const previous = existsSync(configPath) ? readFileSync(configPath, "utf8") : ""
  writeSettings(root, { files: { [CONFIG]: version }, changes: [{ key: "attachments.commit", value: commit }] })
  try {
    const ignorePath = join(root, ".gitignore")
    const stat = lstatSync(ignorePath, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new GitignoreError()
    const old = stat?.isFile() ? readFileSync(ignorePath, "utf8") : ""
    let backup: string | undefined
    if (stat?.isFile()) {
      const name = `.gitignore.bak-${backupTag(root)}`
      if (!lstatSync(join(root, name), { throwIfNoEntry: false })) {
        writeFileSync(join(root, name), old)
        backup = name
      }
    }
    writeAtomic(ignorePath, gitignoreText(old, commitFlags(root)))
    return { commit, ...(backup ? { backup } : {}) }
  } catch (error) {
    try { writeAtomic(configPath, previous) } catch { /* the config restore is the best effort after a gitignore failure */ }
    if (error instanceof GitignoreError) throw error
    throw new GitignoreError()
  }
  })
}
