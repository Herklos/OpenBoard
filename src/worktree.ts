import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve, sep } from "node:path"
import { gitBin, gitCommonDir, gitEnv } from "./root.ts"

export type TreeRecord = { path: string; branch: string; base: string; head: string }

export function cardSlug(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "")
  return slug || "card"
}

export function branchName(id: string, title: string): string {
  return `board/${id}-${cardSlug(title)}`
}

function insideCheckout(project: string, dir: string): boolean {
  let base = resolve(project)
  try { base = realpathSync(base) } catch { /* the checkout path is missing */ }
  const abs = resolve(dir)
  const parent = existsSync(abs) ? abs : dirname(abs)
  let real = parent
  try { real = realpathSync(parent) } catch { /* keep the unresolved parent */ }
  const target = existsSync(abs) ? real : join(real, basename(abs))
  return target === base || target.startsWith(base + sep)
}

export function worktreesDir(project: string, configured?: string): string | undefined {
  const dir = configured ? resolve(project, configured) : join(dirname(project), `${basename(project)}.worktrees`)
  if (insideCheckout(project, dir)) return undefined
  return dir
}

function git(cwd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const run = spawnSync(gitBin(), args, { cwd, encoding: "utf8", timeout: 8000, env: gitEnv() })
  return { status: run.status ?? 1, stdout: run.stdout ?? "", stderr: run.stderr ?? "" }
}

export function currentBranch(project: string): string | undefined {
  const run = git(project, ["rev-parse", "--abbrev-ref", "HEAD"])
  if (run.status !== 0) return
  const name = run.stdout.trim()
  return name && name !== "HEAD" ? name : undefined
}

export function headOf(dir: string): string | undefined {
  const run = git(dir, ["rev-parse", "HEAD"])
  if (run.status !== 0) return
  const head = run.stdout.trim()
  return head || undefined
}

export type Unmerged = { target: string; branch: string; base: string }

function commitOf(project: string, ref: string): string | undefined {
  const run = git(project, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`])
  if (run.status !== 0) return
  const hash = run.stdout.trim()
  return hash || undefined
}

/** First direct dependency whose recorded head, live branch tip, or submitted commit is not in `base`. No tree counts as merged. An unresolvable base or submitted commit is not judged. */
export function unmergedDependency(project: string, base: string | undefined, targets: { id: string; tree?: TreeRecord; commit?: string }[]): Unmerged | undefined {
  if (!base) return
  const baseCommit = commitOf(project, base)
  if (!baseCommit) return
  for (const target of targets) {
    const tree = target.tree
    if (!tree) continue
    const commits = [tree.head]
    const tip = commitOf(project, `refs/heads/${tree.branch}`)
    if (tip) commits.push(tip)
    const submitted = target.commit ? commitOf(project, target.commit) : undefined
    if (submitted) commits.push(submitted)
    const integrated = commits.every((commit) => git(project, ["merge-base", "--is-ancestor", commit, baseCommit]).status === 0)
    if (!integrated) return { target: target.id, branch: tree.branch, base }
  }
}

export type Ensured =
  | { ok: true; created: boolean; tree: TreeRecord }
  | { ok: false; message: string; remedy: string }

export function ensureWorktree(opts: {
  id: string
  title: string
  project: string
  configuredDir?: string
  baseBranch?: string
  existing?: TreeRecord
}): Ensured {
  const project = opts.project
  const branch = opts.existing?.branch ?? branchName(opts.id, opts.title)
  const base = opts.baseBranch || opts.existing?.base || currentBranch(project)
  if (!base) return { ok: false, message: "git could not read the base branch", remedy: "Run the server from a git checkout with a current branch." }
  const dir = worktreesDir(project, opts.configuredDir)
  if (!dir) return { ok: false, message: "worktrees_dir is inside the checkout", remedy: "Set runner.worktrees_dir to a path outside the repository." }
  const path = opts.existing?.path ?? join(dir, opts.id)
  let present = false
  try { lstatSync(path); present = true } catch { /* missing */ }
  if (present) {
    const held = pathHeld(project, dir, opts.id, path)
    if (held) return held
    if (opts.existing) {
      linkOpencode(project, path)
      linkNodeModules(project, path)
      copyAgentFiles(project, path)
      return { ok: true, created: false, tree: { path, branch, base: opts.existing.base, head: headOf(path) ?? opts.existing.head } }
    }
    return { ok: false, message: `path ${path} already exists`, remedy: "Remove that directory, or set runner.worktrees_dir to a free location." }
  }
  if (opts.existing) {
    mkdirSync(dir, { recursive: true })
    const again = git(project, ["worktree", "add", path, branch])
    if (again.status !== 0) {
      const detail = (again.stderr || again.stdout).trim().slice(0, 200) || "git worktree add failed"
      return { ok: false, message: detail, remedy: "Remove the leftover branch or free the path, then retry." }
    }
    const bad = pathHeld(project, dir, opts.id, path)
    if (bad) return bad
    linkOpencode(project, path)
    linkNodeModules(project, path)
    copyAgentFiles(project, path)
    return { ok: true, created: false, tree: { path, branch, base: opts.existing.base, head: headOf(path) ?? opts.existing.head } }
  }
  const taken = git(project, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])
  if (taken.status === 0 && !opts.existing)
    return { ok: false, message: `branch ${branch} already exists`, remedy: "Choose another card, or remove the branch that belongs to a different card." }
  mkdirSync(dir, { recursive: true })
  const add = git(project, ["worktree", "add", "-b", branch, path, base])
  if (add.status !== 0) {
    const detail = (add.stderr || add.stdout).trim().slice(0, 200) || "git worktree add failed"
    return { ok: false, message: detail, remedy: "Install git, free the path, and check that the base branch exists." }
  }
  const bad = pathHeld(project, dir, opts.id, path)
  if (bad) return bad
  linkOpencode(project, path)
  linkNodeModules(project, path)
  copyAgentFiles(project, path)
  const head = headOf(path) ?? ""
  return { ok: true, created: true, tree: { path, branch, base, head } }
}

function copyAgentFiles(project: string, worktree: string): void {
  const from = join(project, ".opencode", "agents")
  const to = join(worktree, ".opencode", "agents")
  if (!existsSync(from)) return
  mkdirSync(to, { recursive: true })
  let names: string[]
  try { names = readdirSync(from) } catch { return }
  for (const name of names) {
    if (!name.endsWith(".md")) continue
    const src = join(from, name)
    const dest = join(to, name)
    try {
      if (!lstatSync(src).isFile()) continue
      if (existsSync(dest) && realpathSync(src) === realpathSync(dest)) continue
      copyFileSync(src, dest)
    } catch { /* a linked tree already has this file */ }
  }
}

function pathHeld(project: string, dir: string, id: string, path: string): Ensured | undefined {
  let st: ReturnType<typeof lstatSync>
  try { st = lstatSync(path) } catch { return }
  const remedy = "Remove that path. A worktree must be a real directory under the worktrees directory, outside the main checkout."
  if (resolve(path) !== resolve(join(dir, id)))
    return { ok: false, message: "worktree path is outside the worktrees directory", remedy }
  if (st.isSymbolicLink())
    return { ok: false, message: "worktree path is a symbolic link", remedy }
  if (!st.isDirectory())
    return { ok: false, message: "worktree path is not a directory", remedy }
  let real: string
  try { real = realpathSync(path) } catch {
    return { ok: false, message: "worktree path could not be resolved", remedy }
  }
  let root: string
  try { root = realpathSync(dir) } catch { root = resolve(dir) }
  if (real !== join(root, id))
    return { ok: false, message: "worktree path resolves outside the worktrees directory", remedy }
  if (insideCheckout(project, real))
    return { ok: false, message: "worktree path resolves inside the main checkout", remedy }
}

function linkNodeModules(project: string, worktree: string): void {
  const target = join(project, "node_modules")
  try {
    if (!lstatSync(target).isDirectory()) return
  } catch { return }
  if (git(project, ["check-ignore", "-q", "--", "node_modules"]).status !== 0) return
  if (git(project, ["ls-files", "--", "node_modules"]).stdout.trim()) return
  const link = join(worktree, "node_modules")
  try { lstatSync(link); return } catch { /* missing */ }
  try { symlinkSync(target, link) } catch { return }
}

/**
 * A tracked `.opencode` directory stays. Replacing it with a symlink is a deletion git add records.
 * The plugin in that copy still shares this process's Board. A missing tree gets a symlink, hidden
 * from this worktree only (`core.excludesFile`). `info/exclude` in the worktree git dir is not read.
 */
export function linkOpencode(project: string, worktree: string): void {
  const target = join(project, ".opencode")
  const link = join(worktree, ".opencode")
  if (!existsSync(target)) return
  const realTarget = realpathSync(target)
  try {
    const st = lstatSync(link)
    if (st.isDirectory()) return
    if (st.isSymbolicLink() && realpathSync(link) === realTarget) {
      excludeOpencode(worktree)
      return
    }
  } catch { /* missing */ }
  rmSync(link, { force: true })
  symlinkSync(target, link)
  excludeOpencode(worktree)
}

function excludeOpencode(worktree: string): void {
  const dir = git(worktree, ["rev-parse", "--absolute-git-dir"])
  if (dir.status !== 0) return
  const gitDir = dir.stdout.trim()
  const file = join(gitDir, "exclude-opencode")
  writeFileSync(file, ".opencode\n")
  git(worktree, ["config", "extensions.worktreeConfig", "true"])
  git(worktree, ["config", "--worktree", "core.excludesFile", file])
}

export function opencodeLinkOk(project: string, worktree: string): boolean {
  const link = join(worktree, ".opencode")
  const target = join(project, ".opencode")
  if (!existsSync(target)) return true
  try {
    const st = lstatSync(link)
    if (st.isDirectory()) return true
    if (!st.isSymbolicLink()) return false
    return realpathSync(link) === realpathSync(target)
  } catch { return false }
}

export type BranchView = { name: string; head: string; ahead: number; merged: boolean; diffstat: string; command: string; dirtyBoard: string[]; dirtyOpencode: string[] }

export function branchView(project: string, tree: TreeRecord): BranchView {
  const aheadRun = git(tree.path, ["rev-list", "--count", `${tree.base}..HEAD`])
  const ahead = aheadRun.status === 0 ? Number(aheadRun.stdout.trim()) || 0 : 0
  const merged = git(project, ["merge-base", "--is-ancestor", tree.branch, tree.base]).status === 0
  const head = headOf(tree.path) ?? tree.head
  const stat = git(tree.path, ["diff", "--stat", `${tree.base}...HEAD`])
  const names = changedUnder(tree, ".board/")
  const opencode = changedUnder(tree, ".opencode")
  return {
    name: tree.branch,
    head,
    ahead,
    merged,
    diffstat: stat.status === 0 ? stat.stdout.trim() : "",
    command: `git merge --no-ff ${tree.branch}`,
    dirtyBoard: names,
    dirtyOpencode: opencode,
  }
}

export function diffUnder(tree: TreeRecord, prefix: string): string[] | null {
  const dirty = git(tree.path, ["diff", "--name-only", `${tree.base}...HEAD`, "--", prefix.replace(/\/$/, "")])
  if (dirty.status !== 0) return null
  return dirty.stdout.split("\n").map((l) => l.trim()).filter((l) => l === prefix.replace(/\/$/, "") || l.startsWith(prefix.endsWith("/") ? prefix : prefix + "/"))
}

export function changedUnder(tree: TreeRecord, prefix: string): string[] {
  return diffUnder(tree, prefix) ?? []
}


export function gitWriteRoots(worktree: string): string[] {
  try {
    if (lstatSync(worktree).isSymbolicLink()) return []
  } catch { /* a missing path is not a link */ }
  const common = gitCommonDir(worktree)
  if (!common) return [worktree]
  const name = basename(worktree)
  return [worktree, join(common, "objects"), join(common, "logs"), join(common, "worktrees", name), join(common, "refs", "heads", "board")]
}

export function readlinkTarget(path: string): string | undefined {
  try { return readlinkSync(path) } catch { return }
}
