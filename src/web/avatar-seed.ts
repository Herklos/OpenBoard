import { createHash, randomBytes } from "node:crypto"
import { spawnSync } from "node:child_process"
import { lstatSync, realpathSync } from "node:fs"
import { basename, isAbsolute, join, relative } from "node:path"
import { gitBin, gitEnv } from "../root.ts"
import { withConfigLock } from "../install.ts"
import { readSettings, writeSettings } from "../settings.ts"

export const AVATAR_SEED = /^v1-[0-9a-f]{16}$/
export const parseAvatarSeed = (value: unknown): string | undefined => typeof value === "string" && AVATAR_SEED.test(value) ? value : undefined
export const randomAvatarSeed = (): string => `v1-${randomBytes(8).toString("hex")}`

const digest = (source: string) => `v1-${createHash("sha256").update(`openboard-avatar:${source}`).digest("hex").slice(0, 16)}`
const git = (root: string, ...args: string[]) => {
  const run = spawnSync(gitBin(), args, { cwd: root, encoding: "utf8", timeout: 2000, env: gitEnv() })
  return run.status === 0 ? run.stdout.trim() : ""
}

function firstCommit(root: string): string {
  if (git(root, "rev-parse", "--is-shallow-repository") !== "false") return ""
  return git(root, "rev-list", "--max-parents=0", "HEAD").split("\n").filter(Boolean).sort()[0] ?? ""
}

export const fallbackAvatarSeed = (root: string): string => digest(firstCommit(root) || git(root, "config", "--get", "remote.origin.url") || basename(root))

function safeBoardConfig(root: string): boolean {
  const boardDir = join(root, ".board")
  const boardStat = lstatSync(boardDir)
  if (boardStat.isSymbolicLink()) return false
  const realRoot = realpathSync(root), realBoard = realpathSync(boardDir)
  const rel = relative(realRoot, realBoard)
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\")) return false
  const st = lstatSync(join(realBoard, "config.yaml")); return !st.isSymbolicLink() && st.isFile()
}

export function ensureAvatarSeed(root: string): string {
  try {
    if (!safeBoardConfig(root)) return fallbackAvatarSeed(root)
    return withConfigLock(root, () => {
      if (!safeBoardConfig(root)) return fallbackAvatarSeed(root)
      const settings = readSettings(root), saved = settings.values.avatar_seed
      if (saved !== undefined && saved !== null || settings.readonly) return parseAvatarSeed(saved) ?? fallbackAvatarSeed(root)
      const commit = firstCommit(root), seed = commit ? digest(commit) : randomAvatarSeed()
      writeSettings(root, { files: { [settings.path]: settings.version }, changes: [{ key: "avatar_seed", value: seed }] })
      return seed
    })
  } catch { return fallbackAvatarSeed(root) }
}
