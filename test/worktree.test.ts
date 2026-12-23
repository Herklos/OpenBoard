import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { boardRoot, gitEnv } from "../src/root.ts"
import { CLASS_LIMITS, loadConfig, type RunnerConfig } from "../src/config.ts"
import { Runner } from "../src/runner.ts"
import { Board } from "../src/store.ts"
import { sandboxUsable, worktreeSandboxEnv } from "../src/sandbox.ts"
import { cardSlug, ensureWorktree, gitWriteRoots, worktreesDir } from "../src/worktree.ts"
import { readyTask, tmpBoard, tmpProject } from "./helpers.ts"
import { run } from "../src/cli.ts"

const limits: RunnerConfig = {
  enabled: true, max_concurrent: 2, max_per_role: 2, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120,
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
  const link = join(tmpdir(), `ob19-link-${Date.now()}`)
  symlinkSync(root, link)
  assert.equal(realpathSync(boardRoot(link)), realpathSync(root))
  assert.equal(realpathSync(boardRoot(join(link, "sub"))), realpathSync(root))
  rmSync(link)
  spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: root })
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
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

function gitSpy(log: string, nameOnly: string, diffStatus = 0): string {
  return `#!/bin/sh
echo "$@" >> ${JSON.stringify(log)}
for a in "$@"; do
  case "$a" in
    merge|push|rebase|checkout|commit|add|reset|switch|clean) echo write >&2; exit 9;;
  esac
done
if [ "$1" = worktree ]; then echo write >&2; exit 9; fi
if [ "$1" = rev-list ]; then echo 0; exit 0; fi
if [ "$1" = merge-base ]; then exit 1; fi
if [ "$1" = rev-parse ]; then echo abcdef1234567890abcdef; exit 0; fi
if [ "$1" = diff ]; then
  case "$*" in
    *name-only*) printf '%b' ${JSON.stringify(nameOnly)}; exit ${diffStatus};;
  esac
  exit ${diffStatus}
fi
exit 0
`
}

async function notedWorktree(project: ReturnType<typeof tmpProject>) {
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  board.note("worktree_created", { id: "T-1", path: project.dir, branch: "board/T-1-card", base: "main", head: "abc" })
  board.close()
}

test("worktree check exits 1 and names .board and .opencode files", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  await notedWorktree(project)
  const spy = join(project.dir, "git-spy")
  writeFileSync(spy, gitSpy(join(project.dir, "spy.log"), ".board/log/events.ndjson\n.opencode/plugins/board.ts\n"))
  chmodSync(spy, 0o755)
  const prev = process.env.OPENBOARD_GIT
  process.env.OPENBOARD_GIT = spy
  const lines: string[] = []
  try {
    const code = await run(["worktree", "check", "T-1"], project.dir, (s) => lines.push(s), (s) => lines.push(s))
    assert.equal(code, 1)
  } finally {
    if (prev === undefined) delete process.env.OPENBOARD_GIT
    else process.env.OPENBOARD_GIT = prev
  }
  assert.deepEqual(lines.join("\n").split("\n").filter(Boolean), [".board/log/events.ndjson", ".opencode/plugins/board.ts"])
})

test("two cards get two worktrees and each session claims only its card", async () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-two-"))
  gitInit(project)
  const t = tmpBoard()
  const raw = readFileSync(join(t.dir, "b/config.yaml"), "utf8").replace("  builder:\n", "  builder:\n    isolation: worktree\n")
  writeFileSync(join(t.dir, "b/config.yaml"), raw)
  t.board.close()
  const board = Board.open(join(t.dir, "b/log/events.ndjson"), loadConfig(join(t.dir, "b")))
  const first = readyTask({ ...t, board }, "one")
  const second = readyTask({ ...t, board }, "two")
  const created: { id: string; directory?: string }[] = []
  let n = 0
  const client = {
    async create(_a: string, _t: string, directory?: string) {
      n += 1
      const id = `ses-${n}`
      created.push({ id, directory })
      return id
    },
    async prompt() {},
    wait: () => new Promise<void>(() => {}),
    async interrupt() {},
  }
  const runner = new Runner({
    board, boardDir: join(t.dir, "b"), now: () => new Date("2026-12-10T12:00:00Z"), client, sandbox: "on",
    env: {}, familyOfAgent: async () => "openai", config: () => limits, project,
  })
  await runner.trigger()
  await runner.trigger()
  assert.equal(created.length, 2)
  assert.notEqual(created[0]!.directory, created[1]!.directory)
  const older = board.claim("builder", { session: "other", model: "openai/gpt", agent: "builder" })
  assert.ok(!("none" in older) && older.record.id === first)
  if (!("none" in older)) board.release("other", older.record.id)
  const bound = board.claim("builder", { session: created[1]!.id, model: "openai/gpt", agent: "builder", card: runner.cardOf(created[1]!.id) })
  assert.ok(!("none" in bound))
  if (!("none" in bound)) assert.equal(bound.record.id, second)
  const again = board.claim("builder", { session: "late", model: "openai/gpt", agent: "builder", card: second })
  assert.ok("none" in again)
  board.close()
  rmSync(project, { recursive: true, force: true })
  rmSync(worktreesDir(project)!, { recursive: true, force: true })
})

test("a relative worktrees_dir inside the checkout is refused", () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-in-"))
  gitInit(project)
  assert.equal(worktreesDir(project, "inside"), undefined)
  assert.ok(worktreesDir(project, join(tmpdir(), "ob19-out-wt")))
  rmSync(project, { recursive: true, force: true })
})

const namesIn = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort()

test("a worktree shell cannot write the main checkout, .board, .opencode, or read credentials", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const principal = mkdtempSync(join(tmpdir(), "ob19-sb-"))
  gitInit(principal)
  const wt = join(tmpdir(), `ob19-sbwt-${Date.now()}`)
  spawnSync("git", ["worktree", "add", "-b", "board/T-1-card", wt, "HEAD"], { cwd: principal, env: gitEnv() })
  mkdirSync(join(wt, ".board"), { recursive: true })
  mkdirSync(join(wt, ".opencode"), { recursive: true })
  writeFileSync(join(principal, "keep"), "a\n")
  const secret = join(principal, "secret-ssh")
  mkdirSync(secret)
  writeFileSync(join(secret, "id"), "key\n")
  const ssh = existsSync(join(homedir(), ".ssh")) ? join(homedir(), ".ssh") : secret
  const env = worktreeSandboxEnv(principal, gitWriteRoots(wt), [join(principal, ".board"), join(wt, ".board"), join(wt, ".opencode")], process.platform, [ssh, secret])
  const runBoxed = (script: string) => {
    if (process.platform === "darwin" && env.OB_SB_PROFILE)
      return spawnSync("/usr/bin/sandbox-exec", ["-p", env.OB_SB_PROFILE, "/bin/sh", "-c", script], { encoding: "utf8" })
    if (process.platform === "linux" && env.OB_SB_ARGS)
      return spawnSync("bwrap", [...env.OB_SB_ARGS.split("\n"), "--", "/bin/sh", "-c", script], { encoding: "utf8" })
    return spawnSync("/bin/sh", ["-c", "exit 1"], { encoding: "utf8" })
  }
  const denyMain = runBoxed(`echo z > ${JSON.stringify(join(principal, "keep"))}`)
  assert.notEqual(denyMain.status, 0)
  const denyBoard = runBoxed(`echo z > ${JSON.stringify(join(wt, ".board", "x"))}`)
  assert.notEqual(denyBoard.status, 0, denyBoard.stderr)
  const denyOc = runBoxed(`echo z > ${JSON.stringify(join(wt, ".opencode", "x"))}`)
  assert.notEqual(denyOc.status, 0, denyOc.stderr)
  const denySsh = runBoxed(`cat ${JSON.stringify(join(secret, "id"))}`)
  assert.notEqual(denySsh.status, 0)
  const allow = runBoxed(`echo z > ${JSON.stringify(join(wt, "note"))}`)
  assert.equal(allow.status, 0, allow.stderr)
  const commit = runBoxed(`cd ${JSON.stringify(wt)} && git add note && git -c user.email=t@example.invalid -c user.name=t commit -qm wt`)
  assert.equal(commit.status, 0, commit.stderr + commit.stdout)
  spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: principal, env: gitEnv() })
  rmSync(principal, { recursive: true, force: true })
})

test("a worktree shell cannot write another card's worktree", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const principal = mkdtempSync(join(tmpdir(), "ob19-sib-"))
  gitInit(principal)
  const trees = mkdtempSync(join(tmpdir(), "ob19-sibtrees-"))
  const own = join(trees, "T-1")
  const other = join(trees, "T-2")
  spawnSync("git", ["worktree", "add", "-b", "board/T-1-card", own, "HEAD"], { cwd: principal, env: gitEnv() })
  spawnSync("git", ["worktree", "add", "-b", "board/T-2-card", other, "HEAD"], { cwd: principal, env: gitEnv() })
  writeFileSync(join(other, "keep"), "safe\n")
  const env = worktreeSandboxEnv(principal, gitWriteRoots(own), [join(own, ".board")], process.platform, [], trees)
  const runBoxed = (script: string) => {
    if (process.platform === "darwin" && env.OB_SB_PROFILE)
      return spawnSync("/usr/bin/sandbox-exec", ["-p", env.OB_SB_PROFILE, "/bin/sh", "-c", script], { encoding: "utf8" })
    if (process.platform === "linux" && env.OB_SB_ARGS)
      return spawnSync("bwrap", [...env.OB_SB_ARGS.split("\n"), "--", "/bin/sh", "-c", script], { encoding: "utf8" })
    return spawnSync("/bin/sh", ["-c", "exit 1"], { encoding: "utf8" })
  }
  const deny = runBoxed(`echo z > ${JSON.stringify(join(other, "keep"))}`)
  assert.notEqual(deny.status, 0, deny.stderr)
  assert.equal(readFileSync(join(other, "keep"), "utf8"), "safe\n")
  const allow = runBoxed(`echo z > ${JSON.stringify(join(own, "mine"))}`)
  assert.equal(allow.status, 0, allow.stderr)
  spawnSync("git", ["worktree", "remove", "--force", own], { cwd: principal, env: gitEnv() })
  spawnSync("git", ["worktree", "remove", "--force", other], { cwd: principal, env: gitEnv() })
  rmSync(principal, { recursive: true, force: true })
  rmSync(trees, { recursive: true, force: true })
})

test("a reused worktree replaced by a symlink to the checkout is refused", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const principal = mkdtempSync(join(tmpdir(), "ob19-link-"))
  gitInit(principal)
  const trees = mkdtempSync(join(tmpdir(), "ob19-linktrees-"))
  writeFileSync(join(principal, "secret.txt"), "hidden\n")
  const made = ensureWorktree({ id: "T-1", title: "Card", project: principal, configuredDir: trees })
  assert.equal(made.ok, true)
  if (!made.ok) return
  rmSync(made.tree.path, { recursive: true, force: true })
  symlinkSync(principal, made.tree.path)
  const again = ensureWorktree({ id: "T-1", title: "Card", project: principal, configuredDir: trees, existing: made.tree })
  assert.equal(again.ok, false)
  if (!again.ok) assert.match(again.message, /symbolic link/)
  const twice = ensureWorktree({ id: "T-1", title: "Card", project: principal, configuredDir: trees, existing: made.tree })
  assert.equal(twice.ok, false)
  const env = worktreeSandboxEnv(principal, gitWriteRoots(made.tree.path), [], process.platform, [], trees)
  const runBoxed = (script: string) => {
    if (process.platform === "darwin" && env.OB_SB_PROFILE)
      return spawnSync("/usr/bin/sandbox-exec", ["-p", env.OB_SB_PROFILE, "/bin/sh", "-c", script], { encoding: "utf8" })
    if (process.platform === "linux" && env.OB_SB_ARGS)
      return spawnSync("bwrap", [...env.OB_SB_ARGS.split("\n"), "--", "/bin/sh", "-c", script], { encoding: "utf8" })
    return spawnSync("/bin/sh", ["-c", "exit 1"], { encoding: "utf8" })
  }
  const pwn = runBoxed(`echo PWN > ${JSON.stringify(join(principal, "secret.txt"))}`)
  assert.notEqual(pwn.status, 0, pwn.stderr)
  assert.equal(readFileSync(join(principal, "secret.txt"), "utf8"), "hidden\n")
  const profile = env.OB_SB_PROFILE ?? ""
  if (profile) {
    const allow = profile.split("(allow file-write*").slice(1).join("\n")
    assert.equal(allow.includes(principal), false)
  }
  spawnSync("git", ["worktree", "remove", "--force", made.tree.path], { cwd: principal, env: gitEnv() })
  rmSync(made.tree.path, { force: true })
  rmSync(principal, { recursive: true, force: true })
  rmSync(trees, { recursive: true, force: true })
})

test("bubblewrap worktree profile", () => {
  const principal = mkdtempSync(join(tmpdir(), "ob19-bwrap-"))
  gitInit(principal)
  const trees = mkdtempSync(join(tmpdir(), "ob19-bwrap-trees-"))
  const wt = join(trees, "T-1")
  spawnSync("git", ["worktree", "add", "-b", "board/T-1-card", wt, "HEAD"], { cwd: principal, env: gitEnv() })
  const env = worktreeSandboxEnv(principal, [wt], [join(wt, ".board")], "linux", [], trees)
  const args = (env.OB_SB_ARGS ?? "").split("\n")
  const pair = (flag: string, path: string) => args.some((arg, i) => arg === flag && args[i + 1] === path && args[i + 2] === path)
  assert.equal(pair("--ro-bind", principal), true)
  assert.equal(pair("--ro-bind", trees), true)
  assert.equal(pair("--bind", wt), true)
  const ro = args.indexOf(trees)
  const bind = args.findIndex((arg, i) => arg === "--bind" && args[i + 1] === wt)
  assert.ok(ro >= 0 && bind > ro)
  if (process.platform === "linux" && sandboxUsable()) {
    const deny = spawnSync("bwrap", [...args, "--", "/bin/sh", "-c", `echo z > ${JSON.stringify(join(principal, "no"))}`], { encoding: "utf8" })
    assert.notEqual(deny.status, 0)
    const allow = spawnSync("bwrap", [...args, "--", "/bin/sh", "-c", `echo z > ${JSON.stringify(join(wt, "yes"))}`], { encoding: "utf8" })
    assert.equal(allow.status, 0, allow.stderr)
  }
  spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: principal, env: gitEnv() })
  rmSync(principal, { recursive: true, force: true })
  rmSync(trees, { recursive: true, force: true })
})

test("ensureWorktree passes a hostile title and id as one git argument", () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-argv-"))
  gitInit(project)
  const log = join(project, "argv.log")
  const marker = join(project, "pwned")
  const outside = join(tmpdir(), `ob19-argv-wt-${Date.now()}`)
  const bin = join(project, "git-spy")
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\0' "$@" >> ${JSON.stringify(log)}\nprintf '\\n' >> ${JSON.stringify(log)}\nexec git "$@"\n`)
  chmodSync(bin, 0o755)
  const id = "T-1;touch " + marker
  const title = "$(touch " + marker + ")"
  const prev = process.env.OPENBOARD_GIT
  process.env.OPENBOARD_GIT = bin
  try {
    ensureWorktree({ id, title, project, configuredDir: outside })
  } finally {
    if (prev === undefined) delete process.env.OPENBOARD_GIT
    else process.env.OPENBOARD_GIT = prev
  }
  assert.equal(existsSync(marker), false)
  const fields = readFileSync(log, "utf8").split("\0")
  assert.ok(fields.some((field) => field.includes(id)))
  assert.equal(fields.includes(title), false)
  assert.ok(fields.some((field) => field.includes(cardSlug(title))))
  rmSync(outside, { recursive: true, force: true })
  rmSync(project, { recursive: true, force: true })
})

