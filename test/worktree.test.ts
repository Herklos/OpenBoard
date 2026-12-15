import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { boardRoot, gitEnv } from "../src/root.ts"
import { publishWriter, writerFor, forgetWriter, worktreeWriteBlock } from "../src/process-board.ts"
import { CLASS_LIMITS, loadConfig, type RunnerConfig } from "../src/config.ts"
import { Runner } from "../src/runner.ts"
import { Board, snapshotSum } from "../src/store.ts"
import { canonical } from "../src/events.ts"
import { sandboxUsable, worktreeSandboxEnv } from "../src/sandbox.ts"
import { projectionFacts, statusData, statusText } from "../src/status.ts"
import { projectionFiles } from "../src/projections.ts"
import { branchName, branchView, cardSlug, ensureWorktree, gitWriteRoots, worktreesDir } from "../src/worktree.ts"
import { viewsFromBoard } from "../src/views.ts"
import { built, readyTask, ROOT, tmpBoard, tmpProject } from "./helpers.ts"
import { run } from "../src/cli.ts"
import { init } from "../src/install.ts"
import { homedir } from "node:os"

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

test("one process reuses the writer board; a process without one does not", () => {
  const t = tmpBoard()
  publishWriter(t.dir, t.board)
  assert.equal(writerFor(t.dir)?.board, t.board)
  assert.equal(worktreeWriteBlock(t.dir), undefined)
  forgetWriter(t.dir, t.board)
  assert.equal(writerFor(t.dir), undefined)
  const blocked = worktreeWriteBlock(t.dir)
  assert.equal(blocked?.message, `the board lives in ${t.dir}`)
  assert.match(blocked?.remedy ?? "", /main checkout/)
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
    *name-only*.opencode*) echo .opencode/plugins/board.ts; exit 0;;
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
  const listed: string[] = []
  try {
    const again = await run(["worktree", "show", "T-1"], project.dir, (s) => shown.push(s))
    assert.equal(again, 0)
    const listCode = await run(["worktree", "list"], project.dir, (s) => listed.push(s))
    assert.equal(listCode, 0, listed.join("\n"))
  } finally {
    if (prev === undefined) delete process.env.OPENBOARD_GIT
    else process.env.OPENBOARD_GIT = prev
  }
  const text = shown.join("\n")
  assert.match(text, /board\/T-1-card/)
  assert.match(text, /git merge --no-ff board\/T-1-card/)
  assert.match(text, /branch modifies \.board\//)
  assert.match(text, /branch modifies \.opencode\/: \.opencode\/plugins\/board\.ts/)
  assert.match(listed.join("\n"), /board\/T-1-card/)
  const spyLog = readFileSync(log, "utf8")
  for (const line of spyLog.split("\n").filter(Boolean)) {
    const cmd = line.split(/\s+/)[0]
    assert.ok(!["merge", "commit", "push", "rebase", "checkout", "add", "reset"].includes(cmd ?? ""), line)
  }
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

test("worktree check exits 0 when the card branch changes nothing under .board or .opencode", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  await notedWorktree(project)
  const spy = join(project.dir, "git-spy")
  writeFileSync(spy, gitSpy(join(project.dir, "spy.log"), ""))
  chmodSync(spy, 0o755)
  const prev = process.env.OPENBOARD_GIT
  process.env.OPENBOARD_GIT = spy
  const lines: string[] = []
  try {
    const code = await run(["worktree", "check", "T-1"], project.dir, (s) => lines.push(s), (s) => lines.push(s))
    assert.equal(code, 0, lines.join("\n"))
    assert.equal(lines.join("\n"), "")
  } finally {
    if (prev === undefined) delete process.env.OPENBOARD_GIT
    else process.env.OPENBOARD_GIT = prev
  }
})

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

test("worktree check exits 1 when git cannot compute the diff", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  await notedWorktree(project)
  const spy = join(project.dir, "git-spy")
  writeFileSync(spy, gitSpy(join(project.dir, "spy.log"), "", 1))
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
  assert.match(lines.join("\n"), /git diff failed/)
})

test("doctor warns when the running CLI resolves inside the board checkout", async () => {
  const lines: string[] = []
  const checkout = dirname(realpathSync(ROOT))
  await run(["doctor"], checkout, (s) => lines.push(s))
  const cli = realpathSync(fileURLToPath(new URL("../src/cli.ts", import.meta.url)))
  const text = lines.join("\n")
  assert.match(text, new RegExp(`warn\\s+self-hosting: runner from ${cli.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
})

test("doctor does not warn about self-hosting when the CLI is outside the board", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const out = project.cli(["doctor"]).out
  assert.doesNotMatch(out, /self-hosting/)
})

test("a slug stops at 40 characters and keeps only a-z, 0-9 and dashes", () => {
  assert.equal(cardSlug("Hello, World!"), "hello-world")
  assert.equal(cardSlug("éà"), "card")
  assert.equal(cardSlug("A".repeat(80)), "a".repeat(40))
  assert.match(branchName("T-1", "Fix the " + "B".repeat(50)), /^board\/T-1-[a-z0-9-]{1,40}$/)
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
  rmSync(dirnameWorktrees(project), { recursive: true, force: true })
})

function dirnameWorktrees(project: string) {
  return worktreesDir(project)!
}

test("a relative worktrees_dir inside the checkout is refused", () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-in-"))
  gitInit(project)
  assert.equal(worktreesDir(project, "inside"), undefined)
  assert.ok(worktreesDir(project, join(tmpdir(), "ob19-out-wt")))
  rmSync(project, { recursive: true, force: true })
})

test("record.branch is the git view of the card worktree without a passed project", () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-branch-"))
  gitInit(project)
  const boardDir = join(project, ".board")
  cpSync(new URL("../templates/board", import.meta.url).pathname, boardDir, { recursive: true })
  for (const domain of ["engineering", "growth", "ops"])
    cpSync(new URL(`../templates/domains/${domain}/workflows`, import.meta.url).pathname, join(boardDir, "workflows"), { recursive: true })
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  const filed = board.file({ kind: "spec_row", title: "Ship the card" }, "planner")
  const base = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: project, encoding: "utf8", env: gitEnv() }).stdout.trim()
  const wt = join(tmpdir(), `ob19-branch-wt-${Date.now()}`)
  const branch = `board/${filed.id}-ship-the-card`
  assert.equal(spawnSync("git", ["worktree", "add", "-b", branch, wt, "HEAD"], { cwd: project, env: gitEnv() }).status, 0)
  writeFileSync(join(wt, "note.txt"), "one\n")
  assert.equal(spawnSync("git", ["add", "note.txt"], { cwd: wt, env: gitEnv() }).status, 0)
  assert.equal(spawnSync("git", ["commit", "-qm", "card"], { cwd: wt, env: gitEnv() }).status, 0)
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8", env: gitEnv() }).stdout.trim()
  board.note("worktree_created", { id: filed.id, path: wt, branch, base, head })
  const open = viewsFromBoard(board, { now: new Date(), view: "record", id: filed.id })
  assert.deepEqual((open as { record: { branch: unknown } }).record.branch, { name: branch, head, ahead: 1, merged: false, base })
  assert.equal(spawnSync("git", ["merge", "--no-ff", branch, "-m", "merge card"], { cwd: project, env: gitEnv() }).status, 0)
  const merged = viewsFromBoard(board, { now: new Date(), view: "record", id: filed.id })
  assert.equal((merged as { record: { branch: { merged: boolean } } }).record.branch.merged, true)
  board.close()
  spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: project, env: gitEnv() })
  rmSync(project, { recursive: true, force: true })
  rmSync(wt, { recursive: true, force: true })
})

test("a format 4 snapshot keeps worktrees without replaying events", () => {
  const t = tmpBoard()
  t.board.note("runner_started", { role: "builder" })
  const snap = t.board.snapshotState()
  const state = structuredClone(snap.state)
  state.runner.worktrees["T-4"] = { path: "/tmp/ob19-f4", branch: "board/T-4-kept", base: "main", head: "abc" }
  mkdirSync(join(t.dir, "state"), { recursive: true })
  writeFileSync(join(t.dir, "state/snapshot.json"), canonical({ format: 4, seq: snap.seq, hash: snap.hash, sum: snapshotSum(state), state }) + "\n")
  t.board.close()
  const again = t.reopen()
  assert.equal(again.worktree("T-4")?.branch, "board/T-4-kept")
  again.close()
})

test("a format 3 snapshot still applies worktree events from the journal", () => {
  const t = tmpBoard()
  t.board.note("worktree_created", { id: "T-9", path: "/tmp/ob19-wt", branch: "board/T-9-card", base: "main", head: "abc" })
  const snap = t.board.snapshotState()
  const runner = { ...snap.state.runner } as { worktrees?: unknown }
  delete runner.worktrees
  const state = { ...snap.state, runner }
  mkdirSync(join(t.dir, "state"), { recursive: true })
  writeFileSync(join(t.dir, "state/snapshot.json"), canonical({ format: 3, seq: snap.seq, hash: snap.hash, sum: snapshotSum(state), state }) + "\n")
  t.board.close()
  const again = t.reopen()
  assert.equal(again.worktree("T-9")?.branch, "board/T-9-card")
  again.close()
})

test("list and show report a recorded worktree that is gone from disk", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const missing = join(tmpdir(), `ob19-gone-${Date.now()}`)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const before = board.events.length
  board.note("worktree_created", { id: "T-1", path: missing, branch: "board/T-1-card", base: "main", head: "abc" })
  board.close()
  const lines: string[] = []
  const code = await run(["worktree", "show", "T-1"], project.dir, (s) => lines.push(s))
  assert.equal(code, 0, lines.join("\n"))
  assert.match(lines.join("\n"), /on disk: no/)
  const listed: string[] = []
  await run(["worktree", "list"], project.dir, (s) => listed.push(s))
  assert.match(listed.join("\n"), /on disk: no/)
  const doctor: string[] = []
  await run(["doctor"], project.dir, (s) => doctor.push(s))
  const doctorText = doctor.join("\n")
  assert.match(doctorText, /T-1 missing/)
  assert.match(doctorText, /T-1 is recorded but not on disk/)
  assert.doesNotMatch(listed.join("\n"), /on disk: yes/)
  const after = Board.openReadOnly(project.log, loadConfig(join(project.dir, ".board")))
  assert.equal(after.events.filter((e) => e.type === "worktree_removed").length, 0)
  assert.ok(after.events.length >= before)
  after.close()
})

const namesIn = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort()

test("init from a linked worktree writes nothing", async () => {
  built()
  const root = mkdtempSync(join(tmpdir(), "ob19-init-"))
  gitInit(root)
  const wt = join(tmpdir(), `ob19-initwt-${Date.now()}`)
  spawnSync("git", ["worktree", "add", "-b", "board/T-1-card", wt, "HEAD"], { cwd: root, env: gitEnv() })
  const beforeRoot = namesIn(root)
  const beforeWt = namesIn(wt)
  writeFileSync(join(root, "plugin.js"), "export {}\n")
  assert.throws(() => init(wt, { templates: new URL("../templates", import.meta.url).pathname, plugin: join(root, "plugin.js"), version: "0.0.0" }), (e: unknown) => (e as { code?: string }).code === "linked_worktree")
  const lines: string[] = []
  const code = await run(["init"], wt, (s) => lines.push(s), (s) => lines.push(s))
  const text = lines.join("\n")
  assert.notEqual(code, 0, text)
  assert.match(text, /linked_worktree/)
  assert.doesNotMatch(text, /installing into the main checkout/)
  const explicit: string[] = []
  const explicitCode = await run(["init", wt], root, (s) => explicit.push(s), (s) => explicit.push(s))
  assert.notEqual(explicitCode, 0, explicit.join("\n"))
  assert.match(explicit.join("\n"), /linked_worktree/)
  assert.deepEqual(namesIn(root).filter((n) => n !== "plugin.js"), beforeRoot)
  assert.deepEqual(namesIn(wt), beforeWt)
  const mainFromWt: string[] = []
  const mainFromWtCode = await run(["init", root], wt, (s) => mainFromWt.push(s), (s) => mainFromWt.push(s))
  assert.notEqual(mainFromWtCode, 0, mainFromWt.join("\n"))
  assert.deepEqual(namesIn(root).filter((n) => n !== "plugin.js"), beforeRoot)
  assert.deepEqual(namesIn(wt), beforeWt)
  const main = await run(["init"], root, (s) => lines.push(s), (s) => lines.push(s))
  assert.equal(main, 0)
  assert.equal(existsSync(join(root, ".board/install.json")), true)
  const domainBefore = namesIn(root)
  const domainWt = namesIn(wt)
  const domainLines: string[] = []
  const domain = await run(["domain", "install", "engineering"], wt, (s) => domainLines.push(s), (s) => domainLines.push(s))
  assert.notEqual(domain, 0, domainLines.join("\n"))
  assert.match(domainLines.join("\n"), /linked_worktree/)
  assert.deepEqual(namesIn(root), domainBefore)
  assert.deepEqual(namesIn(wt), domainWt)
  const status = await run(["status"], wt, (s) => domainLines.push(s), (s) => domainLines.push(s))
  assert.equal(status, 0)
  spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: root, env: gitEnv() })
  rmSync(root, { recursive: true, force: true })
})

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

test("status and BOARD.md name worktree isolation and its cap", () => {
  const t = tmpBoard()
  const path = join(t.dir, "b/config.yaml")
  writeFileSync(path, readFileSync(path, "utf8").replace("  builder:\n", "  builder:\n    isolation: worktree\n").replace(/max_per_role:\s*\d+/, "max_per_role: 2"))
  t.board.close()
  const board = Board.open(join(t.dir, "b/log/events.ndjson"), loadConfig(join(t.dir, "b")))
  const text = statusText(statusData(board, projectionFacts(board)))
  assert.match(text, /builder:.*isolation worktree, cap 2/)
  assert.doesNotMatch(text, /builder:.*limited to 1/)
  assert.match(projectionFiles(board)["BOARD.md"]!, /builder:.*isolation worktree, cap 2/)
  board.close()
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

test("doctor warns about a worktree .opencode and an empty .board without a stray journal", async () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-doc-"))
  gitInit(project)
  const plugin = join(project, "plugin.js")
  writeFileSync(plugin, "export {}\n")
  init(project, { templates: new URL("../templates", import.meta.url).pathname, plugin, version: "0.0.0" })
  const wt = join(tmpdir(), `ob19-doc-wt-${Date.now()}`)
  const stray = join(tmpdir(), `ob19-doc-stray-${Date.now()}`)
  spawnSync("git", ["worktree", "add", "-b", "board/T-9-card", wt, "HEAD"], { cwd: project, env: gitEnv() })
  spawnSync("git", ["worktree", "add", "-b", "board/other", stray, "HEAD"], { cwd: project, env: gitEnv() })
  rmSync(join(wt, ".opencode"), { recursive: true, force: true })
  symlinkSync(plugin, join(wt, ".opencode"))
  mkdirSync(join(wt, ".board"))
  mkdirSync(join(stray, ".board"))
  const board = Board.open(join(project, ".board/log/events.ndjson"), loadConfig(join(project, ".board")))
  board.note("worktree_created", { id: "T-9", path: wt, branch: "board/T-9-card", base: "main", head: "abc" })
  board.close()
  const lines: string[] = []
  await run(["doctor"], project, (s) => lines.push(s))
  const text = lines.join("\n")
  assert.match(text, /T-9 \.opencode is not a link to the main checkout/)
  assert.match(text, /T-9 has a \.board that is not the main journal/)
  assert.match(text, /board\/other has a \.board that is not the main journal/)
  spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: project, env: gitEnv() })
  spawnSync("git", ["worktree", "remove", "--force", stray], { cwd: project, env: gitEnv() })
  rmSync(project, { recursive: true, force: true })
})

test("doctor keeps the journal local by default and warns about a tracked one with the command to untrack it", async () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-track-"))
  gitInit(project)
  mkdirSync(join(project, ".board", "log"), { recursive: true })
  writeFileSync(join(project, ".board", "config.yaml"), "{}\n")
  writeFileSync(join(project, ".board", "log", "events.ndjson"), "")
  const doctor = async (...args: string[]) => {
    const lines: string[] = []
    await run(["doctor", ...args], project, (s) => lines.push(s), (s) => lines.push(s))
    return lines.join("\n")
  }
  assert.match(await doctor(), /warn\s+journal tracked by git: events\.ndjson can be staged; it should stay local/)
  spawnSync("git", ["add", "-f", ".board/log/events.ndjson"], { cwd: project, env: gitEnv() })
  const tracked = await doctor("--fix")
  assert.match(tracked, /warn\s+journal tracked by git: events\.ndjson is tracked; run git rm --cached \.board\/log\/events\.ndjson to stop committing it, or set journal\.commit: true/)
  assert.match(spawnSync("git", ["ls-files", ".board/log/events.ndjson"], { cwd: project, encoding: "utf8" }).stdout, /events\.ndjson/)
  writeFileSync(join(project, ".board", "config.yaml"), "journal:\n  commit: true\n")
  assert.match(await doctor(), /ok\s+journal tracked by git: events\.ndjson is tracked/)
  spawnSync("git", ["rm", "-q", "--cached", ".board/log/events.ndjson"], { cwd: project, env: gitEnv() })
  assert.match(await doctor(), /warn\s+journal tracked by git: journal\.commit is on but git ignores events\.ndjson/)
  rmSync(join(project, ".gitignore"))
  spawnSync("git", ["add", "-f", ".board/log/events.ndjson"], { cwd: project, env: gitEnv() })
  spawnSync("git", ["rm", "-q", "--cached", ".board/log/events.ndjson"], { cwd: project, env: gitEnv() })
  assert.match(await doctor(), /warn\s+journal tracked by git: events\.ndjson is not tracked; commit \.board\/log\/events\.ndjson to keep the board history/)
  writeFileSync(join(project, ".board", "config.yaml"), "{}\n")
  spawnSync("git", ["add", "-f", ".board/log/events.ndjson"], { cwd: project, env: gitEnv() })
  rmSync(join(project, ".board/log/events.ndjson"))
  const indexed = await doctor()
  assert.match(indexed, /warn\s+journal tracked by git: events\.ndjson is tracked; run git rm --cached \.board\/log\/events\.ndjson/)
  assert.doesNotMatch(indexed, /no journal yet/)
  rmSync(project, { recursive: true, force: true })
})

test("doctor warns when a negation lets git stage the journal, and repair ignores it again", async () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-unignore-"))
  gitInit(project)
  mkdirSync(join(project, ".board", "log"), { recursive: true })
  writeFileSync(join(project, ".board", "config.yaml"), "{}\n")
  writeFileSync(join(project, ".board", "log", "events.ndjson"), "")
  writeFileSync(join(project, ".gitignore"), ".board/log/\n!.board/log/\n")
  const lines: string[] = []
  await run(["doctor"], project, (s) => lines.push(s), (s) => lines.push(s))
  assert.match(lines.join("\n"), /warn\s+journal tracked by git: events\.ndjson can be staged; it should stay local/)
  await run(["doctor", "--fix"], project, () => {}, () => {})
  const fixed: string[] = []
  await run(["doctor"], project, (s) => fixed.push(s))
  assert.match(fixed.join("\n"), /ok\s+journal tracked by git: events\.ndjson stays local; keep history with openboard backup/)
  assert.equal(spawnSync("git", ["check-ignore", "-q", "--", ".board/log/events.ndjson"], { cwd: project, env: gitEnv() }).status, 0)
  assert.notEqual(spawnSync("git", ["add", "--", ".board/log/events.ndjson"], { cwd: project, env: gitEnv() }).status, 0)
  const again = mkdtempSync(join(tmpdir(), "ob19-unignore-init-"))
  gitInit(again)
  writeFileSync(join(again, "plugin.js"), "export {}\n")
  writeFileSync(join(again, ".gitignore"), ".board/log/\n!.board/log/\n")
  init(again, { templates: new URL("../templates", import.meta.url).pathname, plugin: join(again, "plugin.js"), version: "0.0.0" })
  mkdirSync(join(again, ".board/log"), { recursive: true })
  writeFileSync(join(again, ".board/log/events.ndjson"), "")
  assert.equal(spawnSync("git", ["check-ignore", "-q", "--", ".board/log/events.ndjson"], { cwd: again, env: gitEnv() }).status, 0)
  assert.notEqual(spawnSync("git", ["add", "--", ".board/log/events.ndjson"], { cwd: again, env: gitEnv() }).status, 0)
  rmSync(project, { recursive: true, force: true })
  rmSync(again, { recursive: true, force: true })
})

test("a card branch commit does not record .opencode, and show names a real .opencode change", () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-oc-"))
  gitInit(project)
  mkdirSync(join(project, ".opencode", "plugins"), { recursive: true })
  writeFileSync(join(project, ".opencode", "plugins", "board.ts"), "export {}\n")
  spawnSync("git", ["add", "-A"], { cwd: project, env: gitEnv() })
  spawnSync("git", ["commit", "-qm", "oc"], { cwd: project, env: gitEnv() })
  const made = ensureWorktree({ id: "T-3", title: "Keep opencode", project })
  assert.equal(made.ok, true)
  if (!made.ok) return
  assert.equal(lstatSync(join(made.tree.path, ".opencode")).isDirectory(), true)
  writeFileSync(join(made.tree.path, "note.txt"), "n\n")
  spawnSync("git", ["add", "-A"], { cwd: made.tree.path, env: gitEnv() })
  const commit = spawnSync("git", ["commit", "-qm", "agent"], { cwd: made.tree.path, env: gitEnv() })
  assert.equal(commit.status, 0, commit.stderr)
  const names = spawnSync("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: made.tree.path, env: gitEnv(), encoding: "utf8" })
  assert.equal(names.stdout.includes(".opencode"), false)
  assert.equal(lstatSync(join(project, ".opencode")).isSymbolicLink(), false)

  const bare = mkdtempSync(join(tmpdir(), "ob19-ocb-"))
  gitInit(bare)
  mkdirSync(join(bare, ".opencode"))
  writeFileSync(join(bare, ".opencode", "plugin.js"), "export {}\n")
  const linked = ensureWorktree({ id: "T-4", title: "Link opencode", project: bare })
  assert.equal(linked.ok, true)
  if (!linked.ok) return
  assert.equal(lstatSync(join(linked.tree.path, ".opencode")).isSymbolicLink(), true)
  assert.equal(lstatSync(join(bare, ".opencode")).isDirectory(), true)
  writeFileSync(join(linked.tree.path, "note.txt"), "n\n")
  spawnSync("git", ["add", "-A"], { cwd: linked.tree.path, env: gitEnv() })
  const commit2 = spawnSync("git", ["commit", "-qm", "agent"], { cwd: linked.tree.path, env: gitEnv() })
  assert.equal(commit2.status, 0, commit2.stderr)
  const names2 = spawnSync("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: linked.tree.path, env: gitEnv(), encoding: "utf8" })
  assert.equal(names2.stdout.includes(".opencode"), false)
  rmSync(join(linked.tree.path, ".opencode"))
  const again = ensureWorktree({ id: "T-4", title: "Link opencode", project: bare, existing: linked.tree })
  assert.equal(again.ok, true)
  assert.equal(realpathSync(join(linked.tree.path, ".opencode")), realpathSync(join(bare, ".opencode")))

  writeFileSync(join(made.tree.path, ".opencode", "plugins", "board.ts"), "export const x = 1\n")
  spawnSync("git", ["add", ".opencode/plugins/board.ts"], { cwd: made.tree.path, env: gitEnv() })
  spawnSync("git", ["commit", "-qm", "edit oc"], { cwd: made.tree.path, env: gitEnv() })
  const view = branchView(project, { ...made.tree, head: "HEAD" })
  assert.ok(view.dirtyOpencode.some((path) => path.startsWith(".opencode")))

  spawnSync("git", ["worktree", "remove", "--force", made.tree.path], { cwd: project, env: gitEnv() })
  spawnSync("git", ["worktree", "remove", "--force", linked.tree.path], { cwd: bare, env: gitEnv() })
  rmSync(project, { recursive: true, force: true })
  rmSync(bare, { recursive: true, force: true })
})

test("ensureWorktree links a gitignored node_modules and creates none when the project has none", () => {
  const project = mkdtempSync(join(tmpdir(), "ob19-nm-"))
  gitInit(project)
  writeFileSync(join(project, ".gitignore"), "node_modules\n")
  spawnSync("git", ["add", ".gitignore"], { cwd: project, env: gitEnv() })
  spawnSync("git", ["commit", "-qm", "ignore"], { cwd: project, env: gitEnv() })
  mkdirSync(join(project, "node_modules"))
  writeFileSync(join(project, "node_modules", "pkg.js"), "module.exports = 1\n")
  const made = ensureWorktree({ id: "T-1", title: "Link modules", project })
  assert.equal(made.ok, true)
  if (!made.ok) return
  const link = join(made.tree.path, "node_modules")
  assert.equal(lstatSync(link).isSymbolicLink(), true)
  assert.equal(realpathSync(link), realpathSync(join(project, "node_modules")))
  rmSync(link)
  const again = ensureWorktree({ id: "T-1", title: "Link modules", project, existing: made.tree })
  assert.equal(again.ok, true)
  assert.equal(realpathSync(link), realpathSync(join(project, "node_modules")))
  rmSync(link)
  writeFileSync(link, "leave\n")
  const left = ensureWorktree({ id: "T-1", title: "Link modules", project, existing: made.tree })
  assert.equal(left.ok, true)
  assert.equal(lstatSync(link).isSymbolicLink(), false)
  assert.equal(readFileSync(link, "utf8"), "leave\n")

  const bare = mkdtempSync(join(tmpdir(), "ob19-nm0-"))
  gitInit(bare)
  const none = ensureWorktree({ id: "T-2", title: "No modules", project: bare })
  assert.equal(none.ok, true)
  if (!none.ok) return
  assert.equal(existsSync(join(none.tree.path, "node_modules")), false)

  const tracked = mkdtempSync(join(tmpdir(), "ob19-nmt-"))
  gitInit(tracked)
  mkdirSync(join(tracked, "node_modules"))
  writeFileSync(join(tracked, "node_modules", "keep.js"), "1\n")
  spawnSync("git", ["add", "-A"], { cwd: tracked, env: gitEnv() })
  spawnSync("git", ["commit", "-qm", "track"], { cwd: tracked, env: gitEnv() })
  const kept = ensureWorktree({ id: "T-3", title: "Tracked modules", project: tracked })
  assert.equal(kept.ok, true)
  if (!kept.ok) return
  const keptPath = join(kept.tree.path, "node_modules")
  assert.equal(lstatSync(keptPath).isSymbolicLink(), false)
  assert.equal(readFileSync(join(keptPath, "keep.js"), "utf8"), "1\n")

  const open = mkdtempSync(join(tmpdir(), "ob19-nmu-"))
  gitInit(open)
  mkdirSync(join(open, "node_modules"))
  const unignored = ensureWorktree({ id: "T-4", title: "Unignored modules", project: open })
  assert.equal(unignored.ok, true)
  if (!unignored.ok) return
  assert.equal(existsSync(join(unignored.tree.path, "node_modules")), false)

  for (const [repo, tree] of [[project, made.tree.path], [bare, none.tree.path], [tracked, kept.tree.path], [open, unignored.tree.path]] as const) {
    spawnSync("git", ["worktree", "remove", "--force", tree], { cwd: repo, env: gitEnv() })
    rmSync(repo, { recursive: true, force: true })
  }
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

test("an isolated card session is handed the worktree for read, search, edit and its directory", {
  skip: !sandboxUsable() && "sandbox not usable",
}, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const project = realpathSync(p.dir)
  gitInit(project)
  const boardDir = join(project, ".board")
  const configPath = join(boardDir, "config.yaml")
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace("  builder:\n", "  builder:\n    isolation: worktree\n"))
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  readyTask({ board } as ReturnType<typeof tmpBoard>, "isolated card")
  board.close()
  const created: Record<string, unknown>[] = []
  const perms: ((e: any) => Promise<void>)[] = []
  const original = process.env
  process.env = { ...original, HOME: project, XDG_CONFIG_HOME: join(project, "config"), XDG_DATA_HOME: join(project, "data"), XDG_STATE_HOME: join(project, "state") }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  let close: (() => Promise<void>) | undefined
  try {
    close = await plugin.setup({
      location: { directory: project },
      tool: { transform() {}, hook() {} },
      rpc: { register: async () => ({ events: { emit: async () => {} } }) },
      shell: { hook() {} },
      permission: { hook(_name: string, fn: (e: any) => Promise<void>) { perms.push(fn) } },
      storage: { get: async () => undefined, set: async () => {} },
      session: {
        create: async (input: Record<string, unknown>) => { created.push(input); return { id: "ses-iso" } },
        prompt: async () => {},
        wait: () => new Promise(() => {}),
        interrupt: async () => {},
        list: async () => [],
        update: async () => {},
        get: async () => ({}),
        context: async () => [],
        form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
      },
      event: { subscribe: async function* () {} },
      agent: { get: async () => ({ data: { permissions: [] } }) },
    })
    const deadline = Date.now() + 30_000
    let input: Record<string, unknown> | undefined
    while (!input && Date.now() < deadline) {
      input = created.find((row) => typeof row.title === "string" && row.title.includes("builder"))
      if (!input) await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.ok(input, "builder session was not created")
    const directory = (input.location as { directory?: string } | undefined)?.directory
    assert.equal(typeof directory, "string")
    assert.match(directory!, /\.worktrees\//)
    assert.equal(input.directory, directory)
    const rules = (Array.isArray(input.permission) ? input.permission : input.permissions) as { action: string; resource: string; effect: string }[]
    assert.ok(Array.isArray(rules))
    for (const action of ["read", "grep", "glob", "edit", "external_directory"]) {
      assert.equal(rules.some((rule) => rule.effect === "allow" && rule.action === action && (rule.resource === directory || rule.resource.startsWith(`${directory}/`))), true, action)
    }
    assert.equal(rules.every((rule) => rule.resource === directory || rule.resource!.startsWith(`${directory}/`)), true)
    const ask: any = { action: "grep", effect: "ask", resources: [directory], sessionID: "ses-iso", agent: "builder" }
    await perms[0]!(ask)
    assert.equal(ask.effect, "allow")
    const outside: any = { action: "grep", effect: "ask", resources: ["/etc/passwd"], sessionID: "ses-iso", agent: "builder" }
    await perms[0]!(outside)
    assert.equal(outside.effect, "deny")
  } finally {
    await close?.()
    process.env = original
    rmSync(project, { recursive: true, force: true })
    rmSync(project + ".worktrees", { recursive: true, force: true })
  }
})

test("the second worktree session claims its own card and reports progress to the principal runner", {
  skip: !sandboxUsable() && "sandbox not usable",
}, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const project = realpathSync(p.dir)
  gitInit(project)
  const boardDir = join(project, ".board")
  const configPath = join(boardDir, "config.yaml")
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace("  builder:\n", "  builder:\n    isolation: worktree\n"))
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  const fixture = tmpBoard()
  fixture.board.close()
  const t = { ...fixture, board }
  const first = readyTask(t, "first")
  const second = readyTask(t, "second")
  const sessions: string[] = []
  const runner = new Runner({
    board, boardDir, now: () => new Date(), sandbox: "on", env: {}, project,
    familyOfAgent: async () => "openai", config: () => limits,
    client: {
      async create() { const id = `ses-${sessions.length + 1}`; sessions.push(id); return id },
      async prompt() {},
      wait: () => new Promise<void>(() => {}),
      async interrupt() {},
    },
  })
  let close: (() => Promise<void>) | undefined
  try {
    await runner.trigger()
    assert.equal(sessions.length, 2)
    publishWriter(project, board, runner)
    type Execute = (input: unknown, ctx: unknown) => Promise<{ content: string }>
    const tools = new Map<string, Execute>()
    const model = { providerID: "anthropic", id: "claude-opus-5-5" }
    close = await plugin.setup({
      location: { directory: board.worktree(second)!.path },
      tool: {
        transform(edit: (editor: unknown) => void) {
          edit({ add: (tool: { name: string; execute: Execute }) => tools.set(tool.name, tool.execute) })
        },
        hook() {},
      },
      rpc: { register: async () => ({ events: { emit: async () => {} } }) },
      shell: { hook() {} },
      permission: { hook() {} },
      storage: { get: async () => undefined, set: async () => {} },
      session: {
        list: async () => [],
        create: async () => ({ id: "notice" }),
        update: async () => {},
        context: async () => [{ type: "assistant", model }],
      },
      agent: { get: async () => ({ data: { model } }) },
    })
    await tools.get("board_claim")!({}, { agent: "builder", sessionID: sessions[1] })
    assert.equal(board.heldBy(sessions[1]!), second)
    assert.equal(board.get(first).run.phase, "queued")
    await tools.get("board_submit")!({ id: second, evidence: { check: "npm test", exit_code: 0 } },
      { agent: "builder", sessionID: sessions[1] })
    assert.equal(runner.live().find(({ session }) => session === sessions[1])?.steps, 2)
  } finally {
    await close?.()
    forgetWriter(project, board)
    await runner.halt(false)
    board.close()
    rmSync(project, { recursive: true, force: true })
    rmSync(project + ".worktrees", { recursive: true, force: true })
    rmSync(t.dir, { recursive: true, force: true })
  }
})
