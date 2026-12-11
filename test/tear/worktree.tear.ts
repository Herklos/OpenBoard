import { assert, choice, host, knownBug, test, type Choice } from "@anomaly/tear/mbt"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gitEnv } from "../../src/root.ts"
import { unmergedDependency } from "../../src/worktree.ts"

type Act = { op: "commit" | "advance_main" | "merge" | "delete_branch" }
type App = { repo: string; head: string; work: string[]; n: number }

const BRANCH = "board/T-1-dep"
const git = (repo: string, ...args: string[]) => {
  const run = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { ...gitEnv(), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } })
  return { ok: run.status === 0, out: run.stdout.trim() }
}
const tip = (repo: string, ref: string) => git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${ref}`).out
const child = (app: App, ref: string, ...extraParents: string[]) =>
  git(app.repo, "commit-tree", `${tip(app.repo, ref) || ref}^{tree}`, "-p", tip(app.repo, ref), ...extraParents.flatMap((p) => ["-p", p]), "-m", `c${app.n++}`).out

const dependency = host<App, Act, {}, { waiting: boolean; unmergedWork: boolean }>({
  open: () => {
    const repo = mkdtempSync(join(tmpdir(), "tear-wt-"))
    git(repo, "init", "-q", "-b", "main")
    git(repo, "commit", "-q", "--allow-empty", "-m", "init")
    const head = tip(repo, "main")
    git(repo, "branch", BRANCH)
    return { repo, head, work: [], n: 0 }
  },
  act: (app, a) => {
    if (a.op === "advance_main") git(app.repo, "update-ref", "refs/heads/main", child(app, "main"))
    else if (a.op === "delete_branch") git(app.repo, "branch", "-D", BRANCH)
    else if (a.op === "merge" && tip(app.repo, BRANCH)) git(app.repo, "update-ref", "refs/heads/main", child(app, "main", tip(app.repo, BRANCH)))
    else if (a.op === "commit" && tip(app.repo, BRANCH)) {
      const made = child(app, BRANCH)
      git(app.repo, "update-ref", `refs/heads/${BRANCH}`, made)
      app.work.push(made)
    }
    return {}
  },
  observe: (app) => ({
    waiting: !!unmergedDependency(app.repo, "main", [{ id: "T-1", tree: { path: "", branch: BRANCH, base: "main", head: app.head } }]),
    unmergedWork: app.work.some((c) => !git(app.repo, "merge-base", "--is-ancestor", c, "main").ok),
  }),
  close: (app) => rmSync(app.repo, { recursive: true, force: true }),
})

export default test<Act, {}, { dependency: typeof dependency }>({
  id: "dependency-gate",
  maxSteps: 10,
  hosts: { dependency },
  state: () => ({}),
  choices: (): Choice<Act>[] => (["commit", "advance_main", "merge", "delete_branch"] as const).map((op) => choice<Act>({ op })),
  act: (w, a) => { w.hosts.dependency.send(a) },
  check: (w) => {
    const { waiting, unmergedWork } = w.snapshots.dependency
    if (unmergedWork && !waiting) knownBug("work-lost-when-branch-deleted-before-merge", { issue: "OB24d" })
    assert(waiting === unmergedWork, "waits-exactly-while-work-is-unmerged", waiting ? "waiting although all work is merged" : "not waiting although work is unmerged")
  },
})
