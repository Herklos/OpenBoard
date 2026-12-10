import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { boardRoot, gitEnv } from "../src/root.ts"
import { publishWriter, writerFor, forgetWriter } from "../src/process-board.ts"
import { CLASS_LIMITS, loadConfig, type RunnerConfig } from "../src/config.ts"
import { Runner } from "../src/runner.ts"
import { Board } from "../src/store.ts"
import { sandboxUsable, worktreeSandboxEnv } from "../src/sandbox.ts"
import { readyTask, tmpBoard, tmpProject } from "./helpers.ts"
import { run } from "../src/cli.ts"

const limits: RunnerConfig = {
  enabled: true, max_concurrent: 2, max_per_role: 2, max_sessions_per_day: 20, max_steps_per_session: 30, idle_stop_seconds: 120,
  global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true,
}

function gitInit(dir: string) {
  const env = gitEnv()
  const git = (args: string[]) => spawnSync("git", args, { cwd: dir, env })
  git(["init", "-q"])
  git(["config", "user.email", "t@example.invalid"])
  git(["config", "user.name", "t"])
  writeFileSync(join(dir, "README"), "x\n")
  git(["add", "README"])
  git(["commit", "-qm", "init"])
}

test("boardRoot follows the common git dir and refuses a gitdir outside it", () => {
  const root = mkdtempSync(join(tmpdir(), "ob19-root-"))
  gitInit(root)
  const sub = join(root, "sub")
  mkdirSync(sub)
  assert.equal(realpathSync(boardRoot(sub)), realpathSync(root))
  const wt = join(tmpdir(), `ob19-wt-${Date.now()}`)
  spawnSync("git", ["worktree", "add", "-b", "board/T-1-card", wt, "HEAD"], { cwd: root })
  assert.equal(realpathSync(boardRoot(wt)), realpathSync(root))
  const outside = mkdtempSync(join(tmpdir(), "ob19-out-"))
  writeFileSync(join(outside, ".git"), "gitdir: /tmp/not-this-repo\n")
  assert.equal(boardRoot(outside), outside)
  assert.equal(boardRoot(join(root, "missing")), resolve(join(root, "missing")))
  spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: root })
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

test("one process reuses the writer board; a process without one does not", () => {
  const t = tmpBoard()
  publishWriter(t.dir, t.board)
  assert.equal(writerFor(t.dir)?.board, t.board)
  forgetWriter(t.dir, t.board)
  assert.equal(writerFor(t.dir), undefined)
})

test("an executor with isolation worktree creates, reuses, and does not loop on git failure", async () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-run-"))
  gitInit(project)
  const t = tmpBoard()
  const raw = readFileSync(join(t.dir, "b/config.yaml"), "utf8").replace("  builder:\n", "  builder:\n    isolation: worktree\n")
  writeFileSync(join(t.dir, "b/config.yaml"), raw)
  t.board.close()
  const board = Board.open(join(t.dir, "b/log/events.ndjson"), loadConfig(join(t.dir, "b")))
  const id = readyTask({ ...t, board })
  const created: { directory?: string }[] = []
  const client = {
    async create(_a: string, _t: string, directory?: string) { created.push({ directory }); return "ses-1" },
    async prompt() {},
    wait: () => new Promise<void>(() => {}),
    async interrupt() {},
  }
  const runner = new Runner({
    board, boardDir: join(t.dir, "b"), now: () => new Date("2026-12-10T12:00:00Z"), client, sandbox: "on",
    env: {}, familyOfAgent: async () => "openai", config: () => limits, project,
  })
  await runner.trigger()
  assert.equal(created.length, 1, board.events.map((e) => e.type + " " + JSON.stringify(e.data).slice(0, 120)).join("\n"))
  assert.ok(created[0]!.directory?.includes(id))
  const made = board.events.filter((e) => e.type === "worktree_created")
  assert.equal(made.length, 1)
  const data = made[0]!.data as { branch: string; base: string }
  assert.match(data.branch, new RegExp(`^board/${id}-`))
  assert.ok(data.base)
  await runner.halt(true)
  await runner.trigger()
  const reused = board.events.filter((e) => e.type === "worktree_reused")
  assert.equal(reused.length, 1, JSON.stringify(board.events.at(-1)?.data))
  const blocked = new Runner({
    board, boardDir: join(t.dir, "b"), now: () => new Date("2026-12-10T12:00:00Z"), client, sandbox: "on",
    env: {}, familyOfAgent: async () => "openai",
    config: () => limits,
    project,
  })
  const bin = join(project, "git-fail")
  writeFileSync(bin, "#!/bin/sh\nexit 1\n")
  chmodSync(bin, 0o755)
  const prev = process.env.OPENBOARD_GIT
  process.env.OPENBOARD_GIT = bin
  try {
    board.note("worktree_removed", { id })
    await blocked.trigger()
  } finally {
    if (prev === undefined) delete process.env.OPENBOARD_GIT
    else process.env.OPENBOARD_GIT = prev
  }
  const failed = board.events.filter((e) => e.type === "runner_stopped" && (e.data as { reason?: string }).reason === "start_failed")
  assert.ok(failed.length >= 1)
  const cause = (failed.at(-1)!.data as { cause?: { kind?: string } }).cause
  assert.equal(cause?.kind, "worktree_failed")
  const before = created.length
  await blocked.trigger()
  assert.equal(created.length, before)
  board.close()
  rmSync(project, { recursive: true, force: true })
})

test("worktree list and show only run read-only git, and show a .board change", async () => {
  const project = tmpProject()
  const made = project.cli(["init"])
  assert.equal(made.code, 0, made.out)
  gitInit(project.dir)
  const lines: string[] = []
  const spy = join(project.dir, "git-spy")
  const log = join(project.dir, "spy.log")
  writeFileSync(spy, `#!/bin/sh
echo "$@" >> ${JSON.stringify(log)}
for a in "$@"; do
  case "$a" in
    merge|push|rebase|checkout|commit|add|reset|switch|clean) echo write >&2; exit 9;;
  esac
done
if [ "$1" = worktree ]; then echo write >&2; exit 9; fi
if [ "$1" = rev-list ]; then echo 2; exit 0; fi
if [ "$1" = merge-base ]; then exit 1; fi
if [ "$1" = rev-parse ]; then echo abcdef1234567890abcdef; exit 0; fi
if [ "$1" = diff ]; then
  case "$*" in
    *name-only*) echo .board/log/events.ndjson; exit 0;;
  esac
  echo " note.txt | 1 +"; exit 0
fi
exit 0
`)
  chmodSync(spy, 0o755)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  board.note("worktree_created", { id: "T-1", path: project.dir, branch: "board/T-1-card", base: "main", head: "abc" })
  board.close()
  const code = await run(["worktree", "show", "T-1"], project.dir, (s) => lines.push(s), (s) => lines.push(s))
  assert.equal(code, 0, lines.join("\n"))
  const prev = process.env.OPENBOARD_GIT
  process.env.OPENBOARD_GIT = spy
  const shown: string[] = []
  try {
    const again = await run(["worktree", "show", "T-1"], project.dir, (s) => shown.push(s))
    assert.equal(again, 0)
  } finally {
    if (prev === undefined) delete process.env.OPENBOARD_GIT
    else process.env.OPENBOARD_GIT = prev
  }
  const text = shown.join("\n")
  assert.match(text, /board\/T-1-card/)
  assert.match(text, /git merge --no-ff board\/T-1-card/)
  assert.match(text, /branch modifies \.board\//)
  const spyLog = readFileSync(log, "utf8")
  for (const line of spyLog.split("\n").filter(Boolean)) {
    const cmd = line.split(/\s+/)[0]
    assert.ok(!["merge", "commit", "push", "rebase", "checkout", "add", "reset"].includes(cmd ?? ""), line)
  }
})

test("a worktree shell cannot write the main checkout", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const principal = mkdtempSync(join(tmpdir(), "ob19-sb-"))
  const wt = mkdtempSync(join(tmpdir(), "ob19-sbwt-"))
  writeFileSync(join(principal, "keep"), "a\n")
  const env = worktreeSandboxEnv(principal, [wt], [join(principal, ".board")], process.platform, [])
  const profile = env.OB_SB_PROFILE
  if (process.platform === "darwin" && profile) {
    const deny = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", `echo z > ${JSON.stringify(join(principal, "keep"))}`], { encoding: "utf8" })
    assert.notEqual(deny.status, 0)
    const allow = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", `echo z > ${JSON.stringify(join(wt, "note"))}`], { encoding: "utf8" })
    assert.equal(allow.status, 0, allow.stderr)
  }
  rmSync(principal, { recursive: true, force: true })
  rmSync(wt, { recursive: true, force: true })
})

test("doctor names the board root, worktrees and git tracking", async () => {
  const project = tmpProject()
  const lines: string[] = []
  await run(["doctor"], project.dir, (s) => lines.push(s))
  const text = lines.join("\n")
  assert.match(text, /board root:/)
  assert.match(text, /worktrees:/)
  assert.match(text, /journal tracked by git:/)
})
