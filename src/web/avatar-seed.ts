import { createHash, randomBytes } from "node:crypto"
import { spawnSync } from "node:child_process"
import { accessSync, chmodSync, constants, lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import { basename, isAbsolute, join, relative } from "node:path"
import { parse } from "yaml"
import { gitBin, gitEnv } from "../root.ts"
import { withConfigLock, writeAtomic } from "../install.ts"

export const AVATAR_SEED = /^v1-[0-9a-f]{16}$/
export const parseAvatarSeed = (value: unknown): string | undefined => typeof value === "string" && AVATAR_SEED.test(value) ? value : undefined
export const randomAvatarSeed = (): string => `v1-${randomBytes(8).toString("hex")}`

const digest = (source: string) => `v1-${createHash("sha256").update(`openboard-avatar:${source}`).digest("hex").slice(0, 16)}`
const gitRun = (root: string, ...args: string[]) => spawnSync(gitBin(), args, { cwd: root, encoding: "utf8", timeout: 2000, env: gitEnv() })
const git = (root: string, ...args: string[]) => { const run = gitRun(root, ...args); return run.status === 0 ? run.stdout.trim() : "" }

type CommitState = { kind: "commit"; sha: string } | { kind: "unborn" } | { kind: "unavailable" }

function commitState(root: string): CommitState {
  const shallow = gitRun(root, "rev-parse", "--is-shallow-repository")
  if (shallow.status !== 0 || shallow.stdout.trim() !== "false") return { kind: "unavailable" }
  const head = gitRun(root, "rev-parse", "--verify", "HEAD")
  if (head.status !== 0) {
    const sym = gitRun(root, "symbolic-ref", "--quiet", "HEAD")
    return sym.status === 0 ? { kind: "unborn" } : { kind: "unavailable" }
  }
  const sha = git(root, "rev-list", "--max-parents=0", "HEAD").split("\n").filter(Boolean).sort()[0] ?? ""
  return sha ? { kind: "commit", sha } : { kind: "unavailable" }
}

function firstCommit(root: string): string {
  const st = commitState(root)
  return st.kind === "commit" ? st.sha : ""
}

export const fallbackAvatarSeed = (root: string): string => digest(firstCommit(root) || git(root, "config", "--get", "remote.origin.url") || basename(root))

function safeBoardConfig(root: string): string | null {
  const boardDir = join(root, ".board")
  if (lstatSync(boardDir).isSymbolicLink()) return null
  const realRoot = realpathSync(root), realBoard = realpathSync(boardDir)
  const rel = relative(realRoot, realBoard)
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\")) return null
  const cfgPath = join(realBoard, "config.yaml")
  const st = lstatSync(cfgPath)
  return !st.isSymbolicLink() && st.isFile() ? cfgPath : null
}

export function ensureAvatarSeed(root: string): string {
  try {
    if (!safeBoardConfig(root)) return fallbackAvatarSeed(root)
    return withConfigLock(root, () => {
      const cfgPath = safeBoardConfig(root)
      if (!cfgPath) return fallbackAvatarSeed(root)
      const text = readFileSync(cfgPath, "utf8")
      const parsed = parse(text) as Record<string, unknown> | null
      const saved = parsed && typeof parsed === "object" ? parsed.avatar_seed : undefined
      if (saved !== undefined && saved !== null) return parseAvatarSeed(saved) ?? fallbackAvatarSeed(root)
      try { accessSync(cfgPath, constants.W_OK) } catch { return fallbackAvatarSeed(root) }
      const st = commitState(root)
      if (st.kind === "unavailable") return fallbackAvatarSeed(root)
      const seed = st.kind === "commit" ? digest(st.sha) : randomAvatarSeed()
      const mode = statSync(cfgPath).mode & 0o777
      const prefix = text.length === 0 || text.endsWith("\n") ? text : `${text}\n`
      writeAtomic(cfgPath, `${prefix}avatar_seed: ${seed}\n`)
      chmodSync(cfgPath, mode)
      return seed
    })
  } catch { return fallbackAvatarSeed(root) }
}
