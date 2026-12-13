import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CLASS_LIMITS, loadConfig, type RunnerConfig } from "../src/config.ts"
import { canonical, EventLog } from "../src/events.ts"
import { projectionFiles } from "../src/projections.ts"
import { gitEnv } from "../src/root.ts"
import { Runner } from "../src/runner.ts"
import { Board, snapshotSum } from "../src/store.ts"
import { projectionFacts, statusData, statusText } from "../src/status.ts"
import { branchName } from "../src/worktree.ts"
import { doneTask, readyTask, tmpBoard } from "./helpers.ts"

const limits: RunnerConfig = {
  enabled: true, max_concurrent: 2, max_per_role: 2, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120,
  global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true,
}

function git(cwd: string, args: string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv() })
}

function gitInit(dir: string) {
  git(dir, ["init", "-q", "-b", "main"])
  git(dir, ["config", "user.email", "t@example.invalid"])
  git(dir, ["config", "user.name", "t"])
  writeFileSync(join(dir, "README"), "x\n")
  git(dir, ["add", "README"])
  git(dir, ["commit", "-qm", "init"])
}

function rig() {
  const project = mkdtempSync(join(tmpdir(), "ob24-dep-"))
  gitInit(project)
  const t = tmpBoard()
  const raw = readFileSync(join(t.dir, "b/config.yaml"), "utf8").replace("  builder:\n", "  builder:\n    isolation: worktree\n")
  writeFileSync(join(t.dir, "b/config.yaml"), raw)
  t.board.close()
  const board = Board.open(join(t.dir, "b/log/events.ndjson"), loadConfig(join(t.dir, "b")))
  const created: { directory?: string }[] = []
  const client = {
    async create(_a: string, _t: string, directory?: string) { created.push({ directory }); return `ses-${created.length}` },
    async prompt() {},
    wait: () => new Promise<void>(() => {}),
    async interrupt() {},
  }
  const runner = new Runner({
    board, boardDir: join(t.dir, "b"), now: () => new Date("2026-12-10T12:00:00Z"), client, sandbox: "on",
    env: {}, familyOfAgent: async () => "openai", config: () => limits, project,
  })
  const box = { board } as ReturnType<typeof tmpBoard>
  const cleanup = () => { board.close(); rmSync(project, { recursive: true, force: true }); rmSync(`${project}.worktrees`, { recursive: true, force: true }) }
  return { project, board, runner, created, box, cleanup }
}

function addBranch(project: string, id: string, title: string) {
  const branch = branchName(id, title)
  const wt = mkdtempSync(join(tmpdir(), "ob24-wt-"))
  assert.equal(git(project, ["worktree", "add", "-b", branch, wt, "HEAD"]).status, 0)
  return { branch, wt }
}

function commitFile(wt: string, name: string) {
  writeFileSync(join(wt, name), name + "\n")
  assert.equal(git(wt, ["add", name]).status, 0)
  assert.equal(git(wt, ["commit", "-qm", name]).status, 0)
  return git(wt, ["rev-parse", "HEAD"]).stdout.trim()
}

function recordTree(board: Board, id: string, branch: string, head: string, path: string) {
  board.note("worktree_created", { id, path, branch, base: "main", head })
}

function lineOf(board: Board, card: string, branch: string) {
  return `${card} waiting: merge ${branch} into main first`
}

function shown(board: Board) {
  return { text: statusText(statusData(board, projectionFacts(board))), md: projectionFiles(board)["BOARD.md"] }
}

test("a dependent card waits instead of starting on a base that lacks the dependency", async () => {
  const g = rig()
  const dep = doneTask(g.box, "add x")
  const card = readyTask(g.box, "use x")
  g.board.link(card, { type: "depends_on", target: dep }, "owner")
  const { branch, wt } = addBranch(g.project, dep, "add x")
  const head = commitFile(wt, "from-t1.txt")
  recordTree(g.board, dep, branch, head, wt)
  await g.runner.trigger()
  assert.equal(g.created.length, 0)
  assert.equal(g.board.events.filter((e) => e.type === "worktree_created" && e.data.id === card).length, 0)
  assert.equal(g.board.events.some((e) => e.type === "runner_stopped"), false)
  assert.equal(Object.keys(g.board.runner.suspended).length, 0)
  const line = lineOf(g.board, card, branch)
  const view = shown(g.board)
  assert.ok(view.text.includes(line), view.text)
  assert.ok(view.md.includes(line), view.md)
  g.cleanup()
  rmSync(wt, { recursive: true, force: true })
})

test("after the dependency is merged the card starts and its worktree contains the file", async () => {
  const g = rig()
  const dep = doneTask(g.box, "add x")
  const card = readyTask(g.box, "use x")
  g.board.link(card, { type: "depends_on", target: dep }, "owner")
  const { branch, wt } = addBranch(g.project, dep, "add x")
  const head = commitFile(wt, "from-t1.txt")
  recordTree(g.board, dep, branch, head, wt)
  await g.runner.trigger()
  assert.equal(git(g.project, ["merge", "--no-ff", branch, "-m", "merge dep"]).status, 0)
  await g.runner.trigger()
  assert.equal(g.created.length, 1)
  const dir = g.created[0]!.directory!
  assert.equal(readFileSync(join(dir, "from-t1.txt"), "utf8"), "from-t1.txt\n")
  const view = shown(g.board)
  assert.equal(view.text.includes("waiting: merge"), false)
  assert.equal(view.md.includes("waiting: merge"), false)
  assert.ok(g.board.events.some((e) => e.type === "worktree_unblocked" || e.type === "worktree_created" && e.data.id === card))
  g.cleanup()
  rmSync(wt, { recursive: true, force: true })
})

test("a done dependency with no recorded worktree lets the card start", async () => {
  const g = rig()
  const dep = doneTask(g.box, "add x")
  const card = readyTask(g.box, "use x")
  g.board.link(card, { type: "depends_on", target: dep }, "owner")
  await g.runner.trigger()
  assert.equal(g.created.length, 1)
  assert.ok(g.created[0]!.directory?.includes(card))
  g.cleanup()
})

test("a deleted branch starts when its head is merged and waits when the head is not", async () => {
  const merged = rig()
  const dep = doneTask(merged.box, "add x")
  const card = readyTask(merged.box, "use x")
  merged.board.link(card, { type: "depends_on", target: dep }, "owner")
  const made = addBranch(merged.project, dep, "add x")
  const head = commitFile(made.wt, "from-t1.txt")
  recordTree(merged.board, dep, made.branch, head, made.wt)
  assert.equal(git(merged.project, ["merge", "--no-ff", made.branch, "-m", "merge dep"]).status, 0)
  assert.equal(git(merged.project, ["worktree", "remove", "--force", made.wt]).status, 0)
  assert.equal(git(merged.project, ["branch", "-D", made.branch]).status, 0)
  await merged.runner.trigger()
  assert.equal(merged.created.length, 1)
  merged.cleanup()
  rmSync(made.wt, { recursive: true, force: true })

  const held = rig()
  const dep2 = doneTask(held.box, "add x")
  const card2 = readyTask(held.box, "use x")
  held.board.link(card2, { type: "depends_on", target: dep2 }, "owner")
  const open = addBranch(held.project, dep2, "add x")
  const tip = commitFile(open.wt, "from-t1.txt")
  recordTree(held.board, dep2, open.branch, tip, open.wt)
  assert.equal(git(held.project, ["worktree", "remove", "--force", open.wt]).status, 0)
  assert.equal(git(held.project, ["branch", "-D", open.branch]).status, 0)
  await held.runner.trigger()
  assert.equal(held.created.length, 0)
  assert.ok(shown(held.board).text.includes(lineOf(held.board, card2, open.branch)))
  held.cleanup()
  rmSync(open.wt, { recursive: true, force: true })
})

test("a deleted branch whose submitted commit is unmerged waits until that commit is merged", async () => {
  const g = rig()
  const base = git(g.project, ["rev-parse", "HEAD"]).stdout.trim()
  const made: { branch: string; wt: string; commit: string }[] = []
  const dep = doneTask(g.box, "add x", (id) => {
    const open = addBranch(g.project, id, "add x")
    made.push({ ...open, commit: commitFile(open.wt, "from-t1.txt") })
    return made[0]!.commit
  })
  const { branch, wt, commit } = made[0]!
  recordTree(g.board, dep, branch, base, wt)
  assert.equal(git(g.project, ["worktree", "remove", "--force", wt]).status, 0)
  assert.equal(git(g.project, ["branch", "-D", branch]).status, 0)
  const card = readyTask(g.box, "use x")
  g.board.link(card, { type: "depends_on", target: dep }, "owner")
  await g.runner.trigger()
  assert.equal(g.created.length, 0)
  assert.ok(shown(g.board).text.includes(lineOf(g.board, card, branch)))
  assert.equal(git(g.project, ["merge", "--no-ff", commit, "-m", "merge dep"]).status, 0)
  await g.runner.trigger()
  assert.equal(g.created.length, 1)
  g.cleanup()
  rmSync(wt, { recursive: true, force: true })
})

test("parallel builders start only independent cards up to the role cap", async () => {
  const g = rig()
  const dep = doneTask(g.box, "add x")
  const dependent = readyTask(g.box, "use x")
  g.board.link(dependent, { type: "depends_on", target: dep }, "owner")
  const open = addBranch(g.project, dep, "add x")
  recordTree(g.board, dep, open.branch, commitFile(open.wt, "from-t1.txt"), open.wt)
  const free = [readyTask(g.box, "free 1"), readyTask(g.box, "free 2"), readyTask(g.box, "free 3")]
  await g.runner.trigger()
  const dirs = g.created.map((c) => c.directory!)
  assert.equal(dirs.length, 2)
  assert.equal(new Set(dirs).size, 2)
  assert.ok(dirs.every((dir) => free.some((id) => dir.endsWith(`/${id}`))), dirs.join())
  assert.ok(dirs.every((dir) => !dir.endsWith(`/${dependent}`)))
  assert.ok(shown(g.board).text.includes(lineOf(g.board, dependent, open.branch)))
  g.cleanup()
  rmSync(open.wt, { recursive: true, force: true })
})

test("two targets wait on the first unmerged branch", async () => {
  const g = rig()
  const first = doneTask(g.box, "first")
  const second = doneTask(g.box, "second")
  const card = readyTask(g.box, "use both")
  g.board.link(card, { type: "depends_on", target: first }, "owner")
  g.board.link(card, { type: "depends_on", target: second }, "owner")
  const open = addBranch(g.project, second, "second")
  const head = commitFile(open.wt, "second.txt")
  recordTree(g.board, second, open.branch, head, open.wt)
  await g.runner.trigger()
  assert.equal(g.created.length, 0)
  assert.ok(shown(g.board).text.includes(lineOf(g.board, card, open.branch)))
  g.cleanup()
  rmSync(open.wt, { recursive: true, force: true })
})

test("a stale recorded head still waits when the branch tip is unmerged", async () => {
  const g = rig()
  const dep = doneTask(g.box, "add x")
  const card = readyTask(g.box, "use x")
  g.board.link(card, { type: "depends_on", target: dep }, "owner")
  const base = git(g.project, ["rev-parse", "HEAD"]).stdout.trim()
  const { branch, wt } = addBranch(g.project, dep, "add x")
  recordTree(g.board, dep, branch, base, wt)
  commitFile(wt, "later.txt")
  await g.runner.trigger()
  assert.equal(g.created.length, 0)
  assert.ok(shown(g.board).text.includes(lineOf(g.board, card, branch)))
  g.cleanup()
  rmSync(wt, { recursive: true, force: true })
})

test("an independent card starts while a dependent card waits", async () => {
  const g = rig()
  const dep = doneTask(g.box, "add x")
  const card = readyTask(g.box, "use x")
  g.board.link(card, { type: "depends_on", target: dep }, "owner")
  const { branch, wt } = addBranch(g.project, dep, "add x")
  recordTree(g.board, dep, branch, commitFile(wt, "from-t1.txt"), wt)
  const free = readyTask(g.box, "alone")
  await g.runner.trigger()
  assert.equal(g.created.length, 1)
  assert.ok(g.created[0]!.directory?.includes(free))
  const forced = await g.runner.forceStart("builder", card)
  assert.equal(forced.ok, false)
  if (!forced.ok) assert.equal(forced.code, "waiting")
  g.cleanup()
  rmSync(wt, { recursive: true, force: true })
})

test("a wait is journaled once across two triggers", async () => {
  const g = rig()
  const dep = doneTask(g.box, "add x")
  const card = readyTask(g.box, "use x")
  g.board.link(card, { type: "depends_on", target: dep }, "owner")
  const { branch, wt } = addBranch(g.project, dep, "add x")
  recordTree(g.board, dep, branch, commitFile(wt, "from-t1.txt"), wt)
  await g.runner.trigger()
  await g.runner.trigger()
  assert.equal(g.board.events.filter((e) => e.type === "worktree_waiting").length, 1)
  g.cleanup()
  rmSync(wt, { recursive: true, force: true })
})

test("worktree_waiting verifies and a snapshot roundtrip matches", () => {
  const t = tmpBoard()
  t.board.note("worktree_waiting", { id: "T-2", target: "T-1", branch: "board/T-1-add-x", base: "main" })
  t.board.note("worktree_unblocked", { id: "T-2" })
  const checked = EventLog.verify(t.logPath)
  assert.equal(checked.ok, true)
  const snap = t.board.snapshotState()
  mkdirSync(join(t.dir, "state"), { recursive: true })
  const path = join(t.dir, "state/snapshot.json")
  writeFileSync(path, canonical({ format: 4, seq: snap.seq, hash: snap.hash, sum: snapshotSum(snap.state), state: snap.state }) + "\n")
  assert.equal(t.board.matchesSnapshot(path), true)
  t.board.close()
  const again = t.reopen()
  assert.equal(again.matchesSnapshot(path), true)
  assert.equal(again.runner.failures.builder, undefined)
  again.close()
  assert.equal(existsSync(path), true)
})
