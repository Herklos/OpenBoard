import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, isAbsolute, resolve, sep } from "node:path"

export function gitBin(): string {
  return process.env.OPENBOARD_GIT ?? "git"
}

export function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  return env
}

/** Main checkout that holds the single `.board`. Outside git, the directory itself. */
export function boardRoot(dir: string): string {
  const cwd = resolve(dir)
  const run = spawnSync(gitBin(), ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd, encoding: "utf8", timeout: 2000, env: gitEnv(),
  })
  if (run.status !== 0) return cwd
  const common = run.stdout.trim()
  if (!isAbsolute(common)) return cwd
  let realCommon = common
  try { realCommon = realpathSync(common) } catch { return cwd }
  const gitPath = resolve(cwd, ".git")
  if (existsSync(gitPath)) {
    try {
      if (statSync(gitPath).isFile()) {
        const text = readFileSync(gitPath, "utf8")
        const match = /^gitdir:\s*(.+)\s*$/m.exec(text)
        if (!match) return cwd
        const pointed = realpathSync(resolve(cwd, match[1]!.trim()))
        if (pointed !== realCommon && !pointed.startsWith(realCommon + sep)) return cwd
      }
    } catch { return cwd }
  }
  return dirname(realCommon)
}

/** True when `dir` is inside a linked git worktree, not the main checkout. */
export function isLinkedWorktree(dir: string): boolean {
  const cwd = resolve(dir)
  if (!existsSync(cwd)) return false
  const run = (flag: string) => spawnSync(gitBin(), ["rev-parse", "--path-format=absolute", flag], {
    cwd, encoding: "utf8", timeout: 2000, env: gitEnv(),
  })
  const gitDir = run("--git-dir")
  const common = run("--git-common-dir")
  if (gitDir.status !== 0 || common.status !== 0) return false
  try {
    const realGit = realpathSync(gitDir.stdout.trim())
    const realCommon = realpathSync(common.stdout.trim())
    const worktrees = realCommon + sep + "worktrees"
    return realGit !== realCommon && (realGit === worktrees || realGit.startsWith(worktrees + sep))
  } catch { return false }
}

export function gitCommonDir(dir: string): string | undefined {
  const run = spawnSync(gitBin(), ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: resolve(dir), encoding: "utf8", timeout: 2000, env: gitEnv(),
  })
  if (run.status !== 0) return
  const common = run.stdout.trim()
  if (!isAbsolute(common)) return
  try { return realpathSync(common) } catch { return common }
}
