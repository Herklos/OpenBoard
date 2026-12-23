import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { actionFrom } from "../src/actions.ts"
import { gitEnv } from "../src/root.ts"
import { deposit, drainInbox, pendingHash, summaryOf } from "../src/inbox.ts"
import { Runner } from "../src/runner.ts"
import { loadConfig, CLASS_LIMITS, type RunnerConfig } from "../src/config.ts"
import { waitingLine, statusData, statusText, projectionFacts } from "../src/status.ts"
import { Board, stepLabel } from "../src/store.ts"
import { OWNER_TOOLS, runTool } from "../src/tools.ts"
import { ensureWorktree } from "../src/worktree.ts"
import { A, codeOf, doneTask, readyTask, tmpBoard, tmpProject } from "./helpers.ts"

const seen = { phase: "awaiting_approval", step: "x", pendingHash: "ab".repeat(32) }
const words = (n: number) => `${"na ".repeat(n)}z`.slice(0, n - 1) + "z"

test("a decision note may be 2000 characters and 2001 is too_large, naming the limit", () => {
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "Long" }, "planner")
  t.board.claim("planner", { session: "s", model: "anthropic/claude", agent: "planner" }, spec.id)
  t.board.requestApproval("s", spec.id, "decide")
  const note = words(2000)
  t.board.decide(spec.id, "approve", note)
  assert.equal(t.board.ownerNotes(spec.id)[0]?.note, note)
  const again = t.board.file({ kind: "spec_row", title: "Too" }, "planner")
  t.board.claim("planner", { session: "s2", model: "anthropic/claude", agent: "planner" }, again.id)
  t.board.requestApproval("s2", again.id, "decide")
  assert.equal(codeOf(() => t.board.decide(again.id, "reject", words(2001))), "too_large")
  assert.throws(() => t.board.decide(again.id, "approve", words(2001)), /2000/)
  const tool = runTool(OWNER_TOOLS.find((item) => item.name === "board_decide")!, t.board, { session: "owner", model: "cli", agent: "owner" }, { id: again.id, decision: "reject", note: words(2001) })
  assert.match(tool.text, /too_large/)
  assert.match(tool.text, /2000/)
  const web = actionFrom({ action: "approve", id: again.id, note: words(2001), seen })
  assert.equal("error" in web && web.error, "too_large")
  assert.match("message" in web ? String(web.message) : "", /2000/)
  assert.equal("error" in actionFrom({ action: "reject", id: again.id, note: words(2000), seen }), false)
  assert.equal(codeOf(() => t.board.requeue(again.id, "n".repeat(501))), "too_large")
})

test("inbox and the CLI reject a decision note over 2000 and name the limit", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const spec = t.board.file({ kind: "spec_row", title: "Inbox" }, "planner")
  t.board.claim("planner", { session: "s", model: "anthropic/claude", agent: "planner" }, spec.id)
  t.board.requestApproval("s", spec.id, "decide")
  const ok = words(2000)
  const step = t.board.get(spec.id)
  deposit(boardDir, "approve", { id: spec.id, note: ok }, {
    phase: step.run.phase, step: stepLabel(step.flow[step.run.pos]) ?? "", pendingHash: pendingHash(step),
  })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.ownerNotes(spec.id).some((row) => row.note === ok), true)
  const bad = t.board.file({ kind: "spec_row", title: "Over" }, "planner")
  t.board.claim("planner", { session: "s2", model: "anthropic/claude", agent: "planner" }, bad.id)
  t.board.requestApproval("s2", bad.id, "decide")
  const over = t.board.get(bad.id)
  deposit(boardDir, "reject", { id: bad.id, note: words(2001) }, {
    phase: over.run.phase, step: stepLabel(over.flow[over.run.pos]) ?? "", pendingHash: pendingHash(over),
  })
  await drainInbox(t.board, boardDir)
  assert.match(summaryOf(boardDir, t.board).rejected.at(-1)?.message ?? "", /2000/)

  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const row = board.file({ kind: "spec_row", title: "CLI" }, "planner")
  board.claim("planner", { session: "s", model: "anthropic/claude", agent: "planner" }, row.id)
  board.requestApproval("s", row.id, "decide")
  board.close()
  const cli = p.cli(["approve", row.id, "--yes", "--note", words(2001), "--wait", "0"])
  assert.notEqual(cli.code, 0)
  assert.match(cli.out, /2000/)
})

test("status and the up waiting line name a full session slot once the retry time has passed", () => {
  let now = new Date("2026-12-09T10:00:00.000Z")
  const t = tmpBoard(() => now)
  t.board.file({ kind: "spec_row", title: "Queued" }, "planner")
  t.board.note("runner_stopped", { role: "planner", session: "old", outcome: "failed", cause: { kind: "quota", message: "slow" } })
  t.board.note("runner_started", { role: "builder", session: "live-1", agent: "builder" })
  t.board.note("runner_started", { role: "builder", session: "live-2", agent: "builder" })
  t.board.note("runner_started", { role: "reviewer", session: "live-3", agent: "reviewer" })
  const yaml = join(t.dir, "b/config.yaml")
  writeFileSync(yaml, readFileSync(yaml, "utf8").replace("max_concurrent: 1", "max_concurrent: 3"))
  t.board.reconfigure(loadConfig(join(t.dir, "b")))
  now = new Date("2026-12-09T10:02:00.000Z")
  const facts = {
    ...projectionFacts(t.board), now,
    live: [
      { role: "builder", session: "live-1" },
      { role: "builder", session: "live-2" },
      { role: "reviewer", session: "live-3" },
    ],
    runner: { state: "on" as const, why: "on" },
  }
  const text = statusText(statusData(t.board, facts))
  assert.match(text, /planner: waiting for a free session \(3\/3 running\)/)
  assert.doesNotMatch(text, /planner:.*retry at/)
  symlinkSync(join(t.dir, "b"), join(t.dir, ".board"))
  const up = waitingLine(t.dir, t.logPath, now)
  assert.match(up ?? "", /waiting for a free session/)
  assert.doesNotMatch(up ?? "", /retry at/)
})

test("a session that dies in 0s with no claim names the card, agent, model and prompt error", async () => {
  const t = tmpBoard()
  const id = readyTask(t)
  const limits: RunnerConfig = {
    enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 },
    max_steps_per_session: 30, idle_stop_seconds: 120, global_steps: true, global_idle: true, class_limits: CLASS_LIMITS,
    triggers: [], require_configured_model: true,
  }
  const client = {
    async create() { return "ses-gap" },
    async prompt() { return { error: { message: "provider refused the prompt: quota" } } },
    async wait() { return {} },
    async interrupt() {},
  }
  const runner = new Runner({
    board: t.board, boardDir: join(t.dir, "b"), now: () => new Date("2026-12-09T10:00:00Z"), client, sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" }, familyOfAgent: async () => "openai", modelOf: async () => "openai/gpt-6.2-sol",
    config: () => limits,
  })
  await runner.trigger()
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
  const stopped = t.board.events.filter((event) => event.type === "runner_stopped").at(-1)!.data as { cause: { kind: string; message: string }; diag: { steps: number } }
  assert.equal(stopped.diag.steps, 0)
  assert.equal(stopped.cause.kind, "no_progress")
  assert.match(stopped.cause.message, new RegExp(id))
  assert.match(stopped.cause.message, /builder/)
  assert.match(stopped.cause.message, /openai\/gpt-6\.2-sol/)
  assert.match(stopped.cause.message, /provider refused the prompt: quota/)
  assert.doesNotMatch(stopped.cause.message, /^0 steps, no claim yet$/)
})

test("a card worktree copies the main checkout's agent files over the committed copies", () => {
  const project = mkdtempSync(join(tmpdir(), "ob-agents-"))
  const env = gitEnv()
  const git = (args: string[]) => spawnSync("git", args, { cwd: project, env })
  git(["init", "-q"])
  git(["config", "user.email", "t@example.invalid"])
  git(["config", "user.name", "t"])
  mkdirSync(join(project, ".opencode", "agents"), { recursive: true })
  writeFileSync(join(project, ".opencode", "agents", "builder.md"), "model: old\n")
  writeFileSync(join(project, "README"), "x\n")
  git(["add", "."])
  git(["commit", "-qm", "init"])
  writeFileSync(join(project, ".opencode", "agents", "builder.md"), "model: edited\n")
  const made = ensureWorktree({ id: "T-3", title: "Copy agents", project })
  assert.equal(made.ok, true)
  if (!made.ok) return
  assert.match(readFileSync(join(made.tree.path, ".opencode", "agents", "builder.md"), "utf8"), /model: edited/)
  writeFileSync(join(project, ".opencode", "agents", "builder.md"), "model: reused\n")
  const again = ensureWorktree({ id: "T-3", title: "Copy agents", project, existing: made.tree })
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.match(readFileSync(join(again.tree.path, ".opencode", "agents", "builder.md"), "utf8"), /model: reused/)
  rmSync(project, { recursive: true, force: true })
  rmSync(made.tree.path, { recursive: true, force: true })
})

test("cancel ends a queued task, a held epic and a leased task, and refuses a done record", async () => {
  const t = tmpBoard()
  const task = readyTask(t)
  t.board.cancel(task, "not now")
  assert.equal(t.board.get(task).status, "cancelled")
  assert.equal(t.board.get(task).run.phase, "cancelled")
  assert.equal(t.board.eligible("builder").some((record) => record.id === task), false)
  assert.equal(t.board.events.some((event) => event.type === "cancelled" && event.data.id === task && event.data.note === "not now"), true)
  const epic = t.board.file({ kind: "epic", title: "Held epic", domain: "projects" }, "owner")
  t.board.claim("roadmapper", { session: "s-rm", model: "openai/gpt", agent: "roadmapper" }, epic.id)
  t.board.requestApproval("s-rm", epic.id, "hold")
  t.board.decide(epic.id, "reject", "no")
  assert.equal(t.board.get(epic.id).run.phase, "held")
  t.board.cancel(epic.id, "drop the epic")
  assert.equal(t.board.get(epic.id).status, "cancelled")
  const leased = readyTask(t, "leased")
  t.board.claim("builder", A, leased)
  assert.equal(t.board.heldBy(A.session), leased)
  t.board.cancel(leased, "stop the lease")
  assert.equal(t.board.get(leased).status, "cancelled")
  assert.equal(t.board.heldBy(A.session), undefined)
  const done = doneTask(t, "finished")
  assert.equal(codeOf(() => t.board.cancel(done, "too late")), "not_cancellable")
  assert.equal(t.board.get(done).status, "done")

  const boardDir = join(t.dir, "b")
  const queued = readyTask(t, "inbox")
  deposit(boardDir, "cancel", { id: queued, note: "from inbox" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.get(queued).status, "cancelled")

  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const listed = p.cli(["cancel", "--wait", "0"])
  assert.notEqual(listed.code, 0)
  assert.match(listed.out, /cancel/)
})
