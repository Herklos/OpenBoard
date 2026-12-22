// The one value behind a repo's agent avatars. Saved as `avatar_seed` in .board/config.yaml, so git carries it to every clone.
import { createHash, randomBytes } from "node:crypto"
import { spawnSync } from "node:child_process"
import { lstatSync, realpathSync } from "node:fs"
import { basename, isAbsolute, join, relative } from "node:path"
import { gitBin, gitEnv } from "../root.ts"
import { readSettings, writeSettings } from "../settings.ts"

export const AVATAR_SEED = /^v1-[0-9a-f]{16}$/
export const parseAvatarSeed = (value: unknown): string | undefined => typeof value === "string" && AVATAR_SEED.test(value) ? value : undefined
export const randomAvatarSeed = (): string => `v1-${randomBytes(8).toString("hex")}`

const digest = (source: string) => `v1-${createHash("sha256").update(`openboard-avatar:${source}`).digest("hex").slice(0, 16)}`
const git = (root: string, ...args: string[]) => {
  const run = spawnSync(gitBin(), args, { cwd: root, encoding: "utf8", timeout: 2000, env: gitEnv() })
  return run.status === 0 ? run.stdout.trim() : ""
}

/** The first commit, which every full clone shares. A shallow clone cannot see it, so it returns nothing there. */
function firstCommit(root: string): string {
  if (git(root, "rev-parse", "--is-shallow-repository") !== "false") return ""
  return git(root, "rev-list", "--max-parents=0", "HEAD").split("\n").filter(Boolean).sort()[0] ?? ""
}

/** What to show while nothing is saved, for example on a read-only page. Stable, never random. */
export const fallbackAvatarSeed = (root: string): string => digest(firstCommit(root) || git(root, "config", "--get", "remote.origin.url") || basename(root))

/** Called when a writable web server (`openboard web`, `openboard up`) starts. Never replaces a saved value and never blocks startup. */
export function ensureAvatarSeed(root: string): string {
  try {
    const settings = readSettings(root), saved = settings.values.avatar_seed
    if (saved !== undefined && saved !== null || settings.readonly) return parseAvatarSeed(saved) ?? fallbackAvatarSeed(root)
    const boardDir = join(root, ".board")
    try {
      const boardStat = lstatSync(boardDir)
      if (boardStat.isSymbolicLink()) return fallbackAvatarSeed(root)
      const rel = relative(realpathSync(root), realpathSync(boardDir))
      if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\")) return fallbackAvatarSeed(root)
    } catch { /* missing */ }
    try { if (lstatSync(join(boardDir, "config.yaml")).isSymbolicLink()) return fallbackAvatarSeed(root) } catch { return fallbackAvatarSeed(root) }
    const commit = firstCommit(root), seed = commit ? digest(commit) : randomAvatarSeed()
    writeSettings(root, { files: { [settings.path]: settings.version }, changes: [{ key: "avatar_seed", value: seed }] })
    return seed
  } catch { return fallbackAvatarSeed(root) }
}
