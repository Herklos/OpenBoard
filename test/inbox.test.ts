import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { A, approvedSpecAndTask, readyTask, tmpBoard, tmpProject } from "./helpers.ts"
import { CLASS_LIMITS, type RunnerConfig } from "../src/config.ts"
import { cleanText, clearRejected, deposit, dismissRejected, drainInbox, inboxOverlay, pendingHash, retryRejected, summaryOf, watchInbox, MAX_ITEM_BYTES } from "../src/inbox.ts"
import { Presence } from "../src/presence.ts"
import { projectionFiles } from "../src/projections.ts"
import { Runner } from "../src/runner.ts"
import { parkLine, statusData, statusText, projectionFacts } from "../src/status.ts"
import { Board, stepLabel } from "../src/store.ts"
import { TOOLS } from "../src/tools.ts"
import { loadConfig } from "../src/config.ts"
import { viewsFromBoard } from "../src/views.ts"

const NO_SERVER = "queued in .board/inbox/ but not applied yet: no opencode server is running here, and OpenBoard runs inside opencode as a plugin, not as a standalone daemon.\nStart opencode here (opencode --standalone or opencode serve) to apply it."

test("an approval summary truncates before a split emoji", () => {
  const text = `${"a".repeat(398)}😀z`
  const out = cleanText(text, 400)
  assert.equal(out.isWellFormed(), true)
  assert.equal(out.endsWith("…"), true)
  assert.equal(out.includes("😀"), false)
})

test("file, approve, reject and requeue are applied once with via cli and a complete owner", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const filed = deposit(boardDir, "file", { kind: "spec_row", title: "From the CLI" })
  const raw = readFileSync(join(boardDir, "inbox", filed.name), "utf8")
  assert.equal(raw.includes("\n"), true)
  assert.equal(lstatSync(join(boardDir, "inbox", filed.name)).isFile(), true)
  await drainInbox(t.board, boardDir)
  const again = t.board.events.filter((event) => event.type === "filed")
  assert.equal(again.length, 1)
  assert.equal(again[0]!.data.via, "cli")
  assert.deepEqual(again[0]!.data.by, { role: "owner" })
  assert.equal("model" in (again[0]!.data.by as object), false)
  const page = projectionFiles(t.board)["records/S-1.md"]!
  assert.equal(page.includes("undefined"), false)
  assert.match(page, /by owner/)
  const id = "S-1"
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("s-plan", id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-rev", id, { verdict: "accept" })
  const record = t.board.get(id)
  const seen = { phase: record.run.phase, step: stepLabel(record.flow[record.run.pos]) ?? "", pendingHash: pendingHash(record) }
  deposit(boardDir, "approve", { id }, seen)
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.get(id).status, "approved")
  const decided = t.board.events.filter((event) => event.type === "inbox_applied" && (event.data as { action?: string }).action === "approve")
  assert.equal(decided.length, 1)
  assert.equal(decided[0]!.data.via, "cli")
  assert.deepEqual(decided[0]!.data.by, { role: "owner" })
  deposit(boardDir, "approve", { id }, { phase: "awaiting_approval", step: "human.approve", pendingHash: "0".repeat(64) })
  await drainInbox(t.board, boardDir)
  assert.ok(summaryOf(boardDir, t.board).rejected.some((item) => /not waiting|changed after/.test(item.message)))
  const second = t.board.file({ kind: "spec_row", title: "Reject me" }, "owner")
  t.board.claim("planner", { session: "s-plan-2", model: "anthropic/claude-opus-5-5", agent: "planner" }, second.id)
  t.board.submit("s-plan-2", second.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-rev-2", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-rev-2", second.id, { verdict: "accept" })
  const waiting = t.board.get(second.id)
  const seenReject = { phase: waiting.run.phase, step: stepLabel(waiting.flow[waiting.run.pos]) ?? "", pendingHash: pendingHash(waiting) }
  const rejected = deposit(boardDir, "reject", { id: second.id, note: "not yet" }, seenReject)
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.get(second.id).run.phase, "held")
  assert.equal(existsSync(join(boardDir, "inbox", "done", rejected.name)), true)
  const held = t.board.events.filter((event) => event.type === "held" && event.data.id === second.id)
  assert.equal(held.length, 1)
  assert.equal(held[0]!.data.via, "cli")
  assert.deepEqual(held[0]!.data.by, { role: "owner" })
  const rejectApplied = t.board.events.filter((event) => event.type === "inbox_applied" && (event.data as { action?: string }).action === "reject")
  assert.equal(rejectApplied.length, 1)
  assert.equal(rejectApplied[0]!.data.via, "cli")
  assert.deepEqual(rejectApplied[0]!.data.by, { role: "owner" })
  const sentBack = deposit(boardDir, "requeue", { id: second.id, note: "try again" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.get(second.id).run.phase, "queued")
  assert.equal(existsSync(join(boardDir, "inbox", "done", sentBack.name)), true)
  const requeued = t.board.events.filter((event) => event.type === "requeued" && event.data.id === second.id)
  assert.equal(requeued.length, 1)
  assert.equal(requeued[0]!.data.via, "cli")
  assert.deepEqual(requeued[0]!.data.by, { role: "owner" })
  const requeueApplied = t.board.events.filter((event) => event.type === "inbox_applied" && (event.data as { action?: string }).action === "requeue")
  assert.equal(requeueApplied.length, 1)
  assert.equal(requeueApplied[0]!.data.via, "cli")
  assert.deepEqual(requeueApplied[0]!.data.by, { role: "owner" })
})

test("reject without a note is reason_required and a changed record is stale_approval", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const spec = t.board.file({ kind: "spec_row", title: "decide" }, "owner")
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("s-plan", spec.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-rev", spec.id, { verdict: "accept" })
  const record = t.board.get(spec.id)
  const seen = { phase: record.run.phase, step: stepLabel(record.flow[record.run.pos]) ?? "", pendingHash: pendingHash(record) }
  deposit(boardDir, "reject", { id: spec.id }, seen)
  await drainInbox(t.board, boardDir)
  assert.match(summaryOf(boardDir, t.board).rejected.at(-1)!.message, /note/)
  deposit(boardDir, "approve", { id: spec.id }, { ...seen, pendingHash: "0".repeat(64) })
  await drainInbox(t.board, boardDir)
  assert.match(summaryOf(boardDir, t.board).rejected.at(-1)!.message, /changed after/)
  deposit(boardDir, "requeue", { id: spec.id, note: "back" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.get(spec.id).run.phase, "awaiting_approval")
  t.board.decide(spec.id, "reject", "no")
  deposit(boardDir, "requeue", { id: spec.id, note: "back" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.get(spec.id).run.phase, "queued")
})

test("a crash between the effect and the move does not apply twice", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  deposit(boardDir, "file", { kind: "spec_row", title: "Once" })
  let crashed = false
  await drainInbox(t.board, boardDir, { afterEffect: () => { if (!crashed) { crashed = true; throw new Error("crash") } } })
  assert.equal(t.board.events.filter((event) => event.type === "filed").length, 1)
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.events.filter((event) => event.type === "filed").length, 1)
  assert.equal(summaryOf(boardDir, t.board).waiting, 0)
})

test("a huge item, bad JSON, a symlink and an unknown version are rejected and the loop continues", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const dir = join(boardDir, "inbox")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "20260101T000000000Z-aaaaaaaaaaaaaaa1.json"), "{")
  writeFileSync(join(dir, "20260101T000000000Z-aaaaaaaaaaaaaaa2.json"), JSON.stringify({ version: 9, id: "aaaaaaaaaaaaaaa2", created_at: "2026-01-01T00:00:00.000Z", by: { user: "u" }, action: "file", args: {} }))
  writeFileSync(join(dir, "20260101T000000000Z-aaaaaaaaaaaaaaa3.json"), "x".repeat(MAX_ITEM_BYTES + 1))
  writeFileSync(join(dir, "target.txt"), "{\"secret\":true}\n")
  symlinkSync(join(dir, "target.txt"), join(dir, "20260101T000000000Z-aaaaaaaaaaaaaaa4.json"))
  const base = { version: 1, created_at: "2026-01-01T00:00:00.000Z", by: { user: "u" }, action: "file", args: {} }
  writeFileSync(join(dir, "20260101T000000000Z-aaaaaaaaaaaaaaa5.json"), JSON.stringify({ ...base, id: "aaaaaaaaaaaaaaa5", action: "explode" }))
  writeFileSync(join(dir, "20260101T000000000Z-aaaaaaaaaaaaaaa6.json"), JSON.stringify({ ...base, id: "not-hex", action: "file" }))
  writeFileSync(join(dir, "20260101T000000000Z-aaaaaaaaaaaaaaa7.json"), JSON.stringify({ ...base, id: "aaaaaaaaaaaaaaa7", extra: true }))
  writeFileSync(join(dir, "notes.json"), "{}\n")
  deposit(boardDir, "file", { kind: "spec_row", title: "Still filed" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.records().some((record) => record.title === "Still filed"), true)
  assert.equal(summaryOf(boardDir, t.board).waiting, 0)
  assert.equal(existsSync(join(dir, "notes.json")), true)
  const rejectedDir = join(dir, "rejected")
  const codes = Object.fromEntries(readdirSync(rejectedDir).filter((name) => name.endsWith(".json")).map((name) => {
    const body = JSON.parse(readFileSync(join(rejectedDir, name), "utf8"))
    return [name, body.error.code]
  }))
  assert.equal(codes["20260101T000000000Z-aaaaaaaaaaaaaaa1.json"], "invalid_json")
  assert.equal(codes["20260101T000000000Z-aaaaaaaaaaaaaaa2.json"], "unknown_version")
  assert.equal(codes["20260101T000000000Z-aaaaaaaaaaaaaaa3.json"], "too_large")
  assert.equal(codes["20260101T000000000Z-aaaaaaaaaaaaaaa4.json"], "symlink")
  assert.equal(codes["20260101T000000000Z-aaaaaaaaaaaaaaa5.json"], "unknown_action")
  assert.equal(codes["20260101T000000000Z-aaaaaaaaaaaaaaa6.json"], "invalid_id")
  assert.equal(codes["20260101T000000000Z-aaaaaaaaaaaaaaa7.json"], "schema_invalid")
  assert.ok(summaryOf(boardDir, t.board).rejected.length >= 7)
  assert.equal(readFileSync(join(dir, "target.txt"), "utf8").includes("secret"), true)
})

test("runner stop writes runner.stop once and runner resume is owner-only in the journal", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const stop = deposit(boardDir, "runner_stop", {})
  const stopPath = join(boardDir, "inbox", stop.name)
  const raw = readFileSync(stopPath, "utf8")
  assert.equal(JSON.parse(raw).action, "runner_stop")
  assert.equal(readdirSync(join(boardDir, "inbox")).some((name) => name.endsWith(".tmp")), false)
  await drainInbox(t.board, boardDir)
  await drainInbox(t.board, boardDir)
  assert.equal(existsSync(join(boardDir, "runner.stop")), true)
  const stopped = t.board.events.filter((event) => event.type === "inbox_applied" && event.data.action === "runner_stop")
  assert.equal(stopped.length, 1)
  assert.equal(stopped[0]!.data.via, "cli")
  assert.deepEqual(stopped[0]!.data.by, { role: "owner" })
  assert.equal(readdirSync(join(boardDir, "inbox", "done")).filter((name) => name === stop.name).length, 1)
  const usage = deposit(boardDir, "runner_resume", { role: "usage" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.events.some((event) => event.type === "runner_usage_resumed"), true)
  assert.equal(existsSync(join(boardDir, "runner.stop")), true)
  const usageApplied = t.board.events.filter((event) => event.type === "inbox_applied" && event.data.action === "runner_resume" && (event.data.result as { resumed?: string } | undefined)?.resumed === "usage")
  assert.equal(usageApplied.length, 1)
  assert.equal(usage.item.args.role, "usage")
  deposit(boardDir, "runner_resume", { role: "owner" })
  await drainInbox(t.board, boardDir)
  assert.equal(existsSync(join(boardDir, "runner.stop")), false)
  const cleared = t.board.events.filter((event) => event.type === "inbox_applied" && event.data.action === "runner_resume")
  assert.equal(cleared.length, 2)
  assert.deepEqual(cleared[1]!.data.result, { clearedStop: true })
  assert.equal(t.board.events.some((event) => event.type === "runner_resumed"), false)
  deposit(boardDir, "runner_resume", { role: "builder" })
  await drainInbox(t.board, boardDir)
  const rejectedDir = join(boardDir, "inbox", "rejected")
  assert.equal(existsSync(rejectedDir), true)
  const ownerRefusal = JSON.parse(readFileSync(join(rejectedDir, readdirSync(rejectedDir).find((name) => name.endsWith(".json"))!), "utf8"))
  assert.equal(ownerRefusal.error.code, "not_suspended")
  t.board.note("runner_suspended", { role: "builder", failures: 3, until: "2099-01-01T00:00:00.000Z", level: 1, reason: "no_progress", cause: { kind: "no_progress", message: "stuck" } })
  const resume = deposit(boardDir, "runner_resume", { role: "builder" })
  await drainInbox(t.board, boardDir)
  await drainInbox(t.board, boardDir)
  const resumed = t.board.events.filter((event) => event.type === "inbox_applied" && event.data.action === "runner_resume")
  assert.equal(resumed.length, 3)
  assert.equal(resumed[2]!.data.via, "cli")
  assert.deepEqual(resumed[2]!.data.by, { role: "owner" })
  assert.equal(t.board.events.filter((event) => event.type === "runner_resumed").length, 1)
  assert.equal(existsSync(join(boardDir, "inbox", "done", resume.name)), true)
})

// Ceiling only: the inbox is observed by polling the filesystem; the deadline is not the normal wait.
async function until(ready: () => boolean, ms = 30_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (!ready()) {
    if (Date.now() > deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  return true
}

test("a reader that does not hold the lock leaves the inbox item alone", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  t.board.close()
  const config = loadConfig(boardDir)
  const writer = await Presence.open({
    logPath: t.logPath, config, eager: true,
    onWriter: (board) => { board.note("server_started", { pid: process.pid, takeover: false }) },
    onDemote: () => {},
  })
  const reader = await Presence.open({
    logPath: t.logPath, config, eager: false,
    onWriter: () => { throw new Error("the reader must not take the lock") },
    onDemote: () => {},
  })
  let claims = 0
  const watch = watchInbox({
    boardDir, intervalMs: 20,
    holding: () => reader.mode === "writer",
    claim: async () => { claims++; await reader.claim() },
    board: () => reader.board,
    runner: () => undefined,
  })
  const filed = deposit(boardDir, "file", { kind: "spec_row", title: "One writer" })
  assert.equal(await until(() => claims > 0), true)
  assert.equal(existsSync(join(boardDir, "inbox", filed.name)), true)
  assert.equal(existsSync(join(boardDir, "inbox", "done", filed.name)), false)
  assert.equal(reader.mode, "reader")
  await drainInbox(writer.board, boardDir)
  const applied = writer.board.events.filter((event) => event.type === "inbox_applied")
  assert.equal(applied.length, 1)
  assert.equal(writer.board.events.filter((event) => event.type === "filed").length, 1)
  assert.deepEqual(readdirSync(join(boardDir, "inbox", "done")).filter((name) => name.endsWith(".json")), [filed.name])
  watch.close()
  await reader.close()
  await writer.close()
})

test("a lazy reader takes the lock and applies the inbox item once", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  t.board.close()
  const config = loadConfig(boardDir)
  const reader = await Presence.open({
    logPath: t.logPath, config, eager: false,
    onWriter: (board) => { board.note("server_started", { pid: process.pid, takeover: false }) },
    onDemote: () => {},
  })
  assert.equal(reader.mode, "reader")
  const watch = watchInbox({
    boardDir, intervalMs: 20,
    holding: () => reader.mode === "writer",
    claim: () => reader.claim(),
    board: () => reader.board,
    runner: () => undefined,
  })
  const filed = deposit(boardDir, "file", { kind: "spec_row", title: "Lazy writer" })
  assert.equal(await until(() => existsSync(join(boardDir, "inbox", "done", filed.name))), true)
  assert.equal(reader.mode, "writer")
  const applied = reader.board.events.filter((event) => event.type === "inbox_applied")
  assert.equal(applied.length, 1)
  assert.equal(reader.board.events.filter((event) => event.type === "filed").length, 1)
  assert.deepEqual(readdirSync(join(boardDir, "inbox", "done")).filter((name) => name.endsWith(".json")), [filed.name])
  watch.close()
  await reader.close()
})

test("hostile title text stays data in the projection", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const title = "Hello <script>alert(1)</script>"
  deposit(boardDir, "file", { kind: "spec_row", title })
  deposit(boardDir, "file", { kind: "spec_row", title: "bad\u0001" })
  await drainInbox(t.board, boardDir)
  const stored = t.board.get("S-1").title
  assert.ok(stored.includes("<script>"))
  assert.equal(t.board.records().some((record) => record.title.includes("\u0001")), false)
  assert.match(summaryOf(boardDir, t.board).rejected.at(-1)!.message, /control/)
  const page = projectionFiles(t.board)["records/S-1.md"]!
  assert.ok(page.includes("\\<script\\>"))
})

test("no server exits 2 and the next open applies the item", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const queued = p.cli(["file", "--kind", "spec_row", "--title", "Queued", "--wait", "0"])
  assert.equal(queued.code, 2, queued.out)
  assert.ok(queued.out.includes(NO_SERVER), queued.out)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  await drainInbox(board, join(p.dir, ".board"))
  assert.equal(board.records().some((record) => record.title === "Queued"), true)
  assert.equal(board.events.filter((event) => event.type === "filed").length, 1)
  board.close()
})

test("signal validates CLI usage and queues without a server", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const args = ["signal", "--source", "ci", "--title", "Build failed", "--body", "See CI", "--wait", "0"]
  for (const signature of [[], ["--signature", "bad\nvalue"], ["--signature", "x".repeat(201)]]) {
    const usage = p.cli([...args, ...signature])
    assert.equal(usage.code, 1, usage.out)
    assert.match(usage.out, /Usage: openboard signal/)
  }
  const queued = p.cli([...args, "--signature", "build"])
  assert.equal(queued.code, 2, queued.out)
  assert.ok(queued.out.includes(NO_SERVER), queued.out)
  const inbox = join(p.dir, ".board", "inbox")
  const [name, ...rest] = readdirSync(inbox)
  assert.deepEqual(rest, [])
  const item = JSON.parse(readFileSync(join(inbox, name!), "utf8"))
  assert.equal(item.action, "signal")
  assert.deepEqual(item.args, { source: "ci", signature: "build", title: "Build failed", body: "See CI" })
})

test("start ignores triggers, refuses a guard, a gate, a suspension and owner", async () => {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const boardDir = join(t.dir, "b")
  const cfg: RunnerConfig = {
    enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120,
    global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [{ kind: "task", step: "builder.not_a_step" }], require_configured_model: true,
  }
  const client = {
    async create() { return "ses-1" },
    async prompt() {},
    wait: () => new Promise<void>(() => {}),
    async interrupt() {},
  }
  const runner = new Runner({
    board: t.board, boardDir, now: () => now, client, sandbox: "on", env: {},
    familyOfAgent: async () => "openai", config: () => cfg,
  })
  const older = readyTask(t, "older")
  const newer = readyTask(t, "newer")
  const started = deposit(boardDir, "start", { role: "builder", id: newer })
  let crashed = false
  await drainInbox(t.board, boardDir, { runner, afterEffect: () => { if (!crashed) { crashed = true; throw new Error("crash") } } })
  assert.equal(t.board.get(newer).run.phase, "leased")
  assert.equal(t.board.get(older).run.phase, "queued")
  assert.equal(existsSync(join(boardDir, "inbox", started.name)), true)
  const applied = () => t.board.events.filter((event) => event.type === "inbox_applied" && event.data.action === "start")
  assert.equal(applied().length, 1)
  assert.equal(applied()[0]!.data.via, "cli")
  assert.deepEqual(applied()[0]!.data.by, { role: "owner" })
  assert.equal(t.board.events.filter((event) => event.type === "runner_started").length, 1)
  assert.equal(t.board.events.filter((event) => event.type === "runner_started")[0]!.data.via, "cli")
  await drainInbox(t.board, boardDir, { runner })
  assert.equal(applied().length, 1)
  assert.equal(t.board.events.filter((event) => event.type === "runner_started").length, 1)
  assert.equal(existsSync(join(boardDir, "inbox", "done", started.name)), true)
  const doneBody = JSON.parse(readFileSync(join(boardDir, "inbox", "done", started.name), "utf8"))
  assert.equal(doneBody.result.already, true)

  const blocked = tmpBoard(() => now)
  const blockedDir = join(blocked.dir, "b")
  const blockedId = blocked.board.file({ kind: "task", title: "no spec" }, "owner").id
  const runner2 = new Runner({
    board: blocked.board, boardDir: blockedDir, now: () => now, client, sandbox: "on", env: {},
    familyOfAgent: async () => "openai", config: () => ({ ...cfg, triggers: [] }),
  })
  const guard = deposit(blockedDir, "start", { role: "builder", id: blockedId })
  await drainInbox(blocked.board, blockedDir, { runner: runner2 })
  const guardBody = JSON.parse(readFileSync(join(blockedDir, "inbox", "rejected", guard.name), "utf8"))
  assert.equal(guardBody.error.code, "not_eligible")
  assert.equal(blocked.board.get(blockedId).run.phase, "queued")
  assert.equal(blocked.board.events.some((event) => event.type === "inbox_applied"), false)
  assert.equal(blocked.board.events.some((event) => event.type === "runner_started"), false)

  const gate = tmpBoard(() => now)
  const gateDir = join(gate.dir, "b")
  const spec = gate.board.file({ kind: "spec_row", title: "needs a person" }, "owner")
  gate.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  gate.board.submit("s-plan", spec.id, { summary: "draft" })
  gate.board.claim("reviewer", { session: "s-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  gate.board.verify("s-rev", spec.id, { verdict: "accept" })
  assert.equal(gate.board.get(spec.id).run.phase, "awaiting_approval")
  assert.equal(gate.board.get(spec.id).run.pending?.gate, true)
  const gateRunner = new Runner({
    board: gate.board, boardDir: gateDir, now: () => now, client, sandbox: "on", env: {},
    familyOfAgent: async () => "openai", config: () => ({ ...cfg, triggers: [] }),
  })
  const gated = deposit(gateDir, "start", { role: "planner", id: spec.id })
  await drainInbox(gate.board, gateDir, { runner: gateRunner })
  const gateBody = JSON.parse(readFileSync(join(gateDir, "inbox", "rejected", gated.name), "utf8"))
  assert.equal(gateBody.error.code, "not_eligible")
  assert.equal(gate.board.get(spec.id).run.phase, "awaiting_approval")
  assert.equal(gate.board.events.some((event) => event.type === "inbox_applied"), false)
  assert.equal(gate.board.events.some((event) => event.type === "runner_started"), false)

  t.board.note("runner_suspended", { role: "builder", failures: 3, until: "2099-01-01T00:00:00.000Z", level: 1, reason: "no_progress", cause: { kind: "no_progress", message: "stuck" } })
  const suspended = deposit(boardDir, "start", { role: "builder", id: older })
  await drainInbox(t.board, boardDir, { runner })
  const suspendedBody = JSON.parse(readFileSync(join(boardDir, "inbox", "rejected", suspended.name), "utf8"))
  assert.equal(suspendedBody.error.code, "suspended")
  assert.match(suspendedBody.error.next, /openboard runner resume builder/)
  assert.equal(t.board.get(older).run.phase, "queued")
  assert.equal(applied().length, 1)

  const owner = deposit(boardDir, "start", { role: "owner" })
  await drainInbox(t.board, boardDir, { runner })
  const ownerBody = JSON.parse(readFileSync(join(boardDir, "inbox", "rejected", owner.name), "utf8"))
  assert.equal(ownerBody.error.code, "owner_only")
  assert.equal(applied().length, 1)
  assert.equal(t.board.events.filter((event) => event.type === "runner_started").length, 1)
})

test("a reader with an expired lease shows the record ready and the unrecorded mention, and writes nothing", () => {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.close()
  const before = readFileSync(t.logPath)
  now = new Date("2026-12-09T11:00:00.000Z")
  const ro = Board.openReadOnly(t.logPath, t.board.config, () => now)
  ro.sweep()
  const record = ro.get(task.id)
  assert.equal(record.run.phase, "queued")
  assert.equal(record.run.leaseExpired, true)
  const view = viewsFromBoard(ro, { now, view: "record", id: task.id })
  assert.match(JSON.stringify(view.record), /lease expired \(not yet recorded\)/)
  const board = viewsFromBoard(ro, { now, view: "board", kind: "task" })
  assert.match(JSON.stringify(board), /lease expired \(not yet recorded\)/)
  const facts = projectionFacts(ro)
  facts.now = now
  const text = statusText(statusData(ro, facts))
  assert.match(text, /lease expired \(not yet recorded\)/)
  assert.equal(ro.events.some((event) => event.type === "lease_expired"), false)
  ro.close()
  assert.deepEqual(readFileSync(t.logPath), before)
})

test("status names tasks waiting behind a parked record", () => {
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "park me" }, "owner")
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("s-plan", spec.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-rev", spec.id, { verdict: "accept" })
  t.board.decide(spec.id, "reject", "not yet")
  assert.equal(t.board.get(spec.id).run.phase, "held")
  t.board.file({ kind: "task", title: "after", links: [{ type: "depends_on", target: spec.id }] }, "owner")
  const task = spec
  const facts = projectionFacts(t.board)
  facts.now = new Date()
  const text = statusText(statusData(t.board, facts))
  assert.match(text, new RegExp(`1 tasks wait behind ${task.id} \\(parked\\): openboard requeue ${task.id}`))
  assert.match(parkLine(t.board, t.board.get(task.id))!, /openboard requeue/)
})

test("the CLI queues a file and shows a reader as a server that will apply it", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const missing = p.cli(["file", "--kind", "spec_row", "--title", "x", "--wait", "0"])
  assert.equal(missing.code, 2, missing.out)
  assert.match(missing.out, /not applied yet/)
  mkdirSync(join(p.dir, ".board/state"), { recursive: true })
  writeFileSync(join(p.dir, ".board/state/reader.json"), "{\"seconds\":5}\n")
  const waiting = p.cli(["file", "--kind", "spec_row", "--title", "Seen", "--wait", "0"])
  assert.equal(waiting.code, 0, waiting.out)
  assert.match(waiting.out, /queued/)
  const help = p.cli(["--help"])
  assert.match(help.out, /openboard file/)
  assert.match(help.out, /openboard approve/)
  assert.match(help.out, /openboard start/)
  const webAt = help.out.indexOf("openboard web")
  const writers = ["file", "signal", "approve", "reject", "requeue", "cancel", "start", "runner", "repeat", "link", "unlink", "context set", "context generate", "context save", "context discard", "context approve", "context dismiss"]
  const readers = ["list", "show", "board", "tree", "stats", "status", "tail", "rebuild", "export", "verify", "doctor", "inbox", "context", "context list", "context draft", "web"]
  const listed = (names: string[]) => `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
  const fileAt = help.out.indexOf(`${listed(writers)} write`)
  const readAt = help.out.indexOf(`${listed(readers)} never write`)
  const clearAt = help.out.indexOf("inbox --clear-rejected deletes")
  assert.ok(webAt > 0 && webAt < fileAt && fileAt < readAt && readAt < clearAt)
  const unknown = p.cli(["file", "--kind", "spec_row", "--title", "x", "--nope"])
  assert.equal(unknown.code, 1)
  const outside = p.cli(["file", "--kind", "spec_row", "--title", "x"], {}, join(p.dir, ".."))
  assert.equal(outside.code, 1)
  assert.match(outside.out, /No OpenBoard project/)
})

test("inbox text uses the board limits and rejects control characters", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const title = "t".repeat(201)
  deposit(boardDir, "file", { kind: "spec_row", title })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.records().some((record) => record.title === title), true)
  const before = t.board.records().length
  deposit(boardDir, "file", { kind: "spec_row", title: "bad\u0001title" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.records().length, before)
  assert.match(summaryOf(boardDir, t.board).rejected.at(-1)!.message, /control/)
  const refused = t.board.events.filter((event) => event.type === "inbox_refused")
  assert.equal(refused.length >= 1, true)
  assert.match(String(refused.at(-1)!.data.reason ?? ""), /control/)
})
test("inbox file keeps multi-line bodies and still rejects other controls", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  deposit(boardDir, "file", { kind: "spec_row", title: "Markdown", body: "# H\n\nText\n- a\tbullet\r\nline" })
  await drainInbox(t.board, boardDir)
  const record = t.board.records().find((row) => row.title === "Markdown")
  assert.ok(record)
  assert.equal(record.body, "# H\n\nText\n- a\tbullet\nline")
  const before = t.board.records().length
  deposit(boardDir, "file", { kind: "spec_row", title: "Null body", body: "bad\u0000body" })
  await drainInbox(t.board, boardDir)
  deposit(boardDir, "file", { kind: "spec_row", title: "Bell body", body: "bad\u0007body" })
  await drainInbox(t.board, boardDir)
  deposit(boardDir, "file", { kind: "spec_row", title: "Esc body", body: "bad\u001bbody" })
  await drainInbox(t.board, boardDir)
  deposit(boardDir, "file", { kind: "spec_row", title: "bad\ntitle", body: "ok" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.records().length, before)
  assert.match(summaryOf(boardDir, t.board).rejected.at(-1)!.message, /control/)
})

test("CLI --body-file and --body keep newlines in filed bodies", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init", p.dir]).code, 0)
  writeFileSync(join(p.dir, "b.md"), "# H\n\nText\n- a\n")
  const boardDir = join(p.dir, ".board")
  const board = Board.open(p.log, loadConfig(boardDir))
  try {
    const viaFile = p.cli(["file", "--kind", "spec_row", "--title", "From file", "--body-file", "b.md", "--wait", "0"])
    assert.equal(viaFile.code, 0, viaFile.out)
    const viaBody = p.cli(["file", "--kind", "spec_row", "--title", "From body", "--body", "l1\nl2", "--wait", "0"])
    assert.equal(viaBody.code, 0, viaBody.out)
    await drainInbox(board, boardDir)
    const fromFile = board.records().find((row) => row.title === "From file")
    const fromBody = board.records().find((row) => row.title === "From body")
    assert.ok(fromFile)
    assert.ok(fromBody)
    assert.equal(fromFile.body, "# H\n\nText\n- a\n")
    assert.equal(fromBody.body, "l1\nl2")
  } finally { board.close() }
})

test("a rejected inbox item stays in status, board_status and BOARD.md until it is cleared", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(p.log, loadConfig(boardDir))
  deposit(boardDir, "file", { kind: "spec_row", title: "kept" })
  deposit(boardDir, "file", { kind: "spec_row", title: "no\u0007" })
  await drainInbox(board, boardDir)
  const line = /Inbox: \d+ waiting, last applied /
  const attention = /Needs attention:[\s\S]*rejected inbox /
  const status = statusText(statusData(board, { ...projectionFacts(board), inbox: summaryOf(boardDir, board) }))
  assert.match(status, line)
  assert.match(status, attention)
  const tool = TOOLS.find((item) => item.name === "board_status")!
  const payload = tool.run(board, { session: "s", model: "m" }, {}) as { text: string }
  assert.match(payload.text, line)
  assert.match(payload.text, attention)
  const page = projectionFiles(board)["BOARD.md"]!
  assert.match(page, line)
  assert.match(page, /## Needs attention[\s\S]*rejected inbox /)
  clearRejected(boardDir)
  const gone = statusText(statusData(board, { ...projectionFacts(board), inbox: summaryOf(boardDir, board) }))
  assert.doesNotMatch(gone, /rejected inbox /)
  assert.doesNotMatch(projectionFiles(board)["BOARD.md"]!, /rejected inbox /)
  const cleared = tool.run(board, { session: "s", model: "m" }, {}) as { text: string }
  assert.doesNotMatch(cleared.text, /rejected inbox /)
  board.close()
})

test("the approval hash changes when anything the person was shown changes", () => {
  const record = {
    title: "Retries are bounded",
    flow: [{ step: "planner.draft_spec" }],
    run: { pos: 0, phase: "awaiting_approval", pending: { gate: true, summary: "same summary" }, last: { summary: "draft", evidence: "tests pass" } },
  } as never
  const base = pendingHash(record)
  const other = (patch: (copy: any) => void) => {
    const copy = JSON.parse(JSON.stringify(record))
    patch(copy)
    return pendingHash(copy)
  }
  assert.equal(other(() => {}), base)
  assert.notEqual(other((c) => { c.title = "Retries are unbounded" }), base)
  assert.notEqual(other((c) => { c.run.last.evidence = "tests skipped" }), base)
  assert.notEqual(other((c) => { c.run.last.summary = "another draft" }), base)
  assert.notEqual(other((c) => { c.run.pending.summary = "different" }), base)
})

test("inboxOverlay lists queued, refused, done and unreadable items with writer and ages", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const now = new Date("2026-06-01T12:00:00.000Z")
  const filed = deposit(boardDir, "file", { kind: "spec_row", title: "queued one" }, undefined, new Date("2026-06-01T11:59:00.000Z"))
  mkdirSync(join(boardDir, "inbox", "rejected"), { recursive: true })
  mkdirSync(join(boardDir, "inbox", "done"), { recursive: true })
  const refusedName = "20260601T115800000Z-aaaaaaaaaaaaaaaa.json"
  writeFileSync(join(boardDir, "inbox", "rejected", refusedName), JSON.stringify({
    version: 1, id: "aaaaaaaaaaaaaaaa", created_at: "2026-06-01T11:58:00.000Z", by: { user: "u" },
    action: "approve", args: { id: "S-1" }, error: { code: "stale_approval", message: "changed after it was shown" },
  }) + "\n")
  const doneName = "20260601T115700000Z-bbbbbbbbbbbbbbbb.json"
  writeFileSync(join(boardDir, "inbox", "done", doneName), JSON.stringify({
    version: 1, id: "bbbbbbbbbbbbbbbb", created_at: "2026-06-01T11:57:00.000Z", by: { user: "u" },
    action: "requeue", args: { id: "S-2" }, result: { id: "S-2" },
  }) + "\n")
  writeFileSync(join(boardDir, "inbox", "20260601T115900000Z-cccccccccccccccc.json"), "{not json\n")
  const overlay = inboxOverlay(boardDir, now)
  assert.equal(overlay.writer.alive, false)
  assert.equal(overlay.writer.since, undefined)
  const queued = overlay.items.find((i) => i.state === "queued")
  assert.ok(queued)
  assert.equal(queued.requestId, filed.item.id)
  assert.equal(queued.action, "file")
  assert.equal(queued.ageMs, 60_000)
  const refused = overlay.items.find((i) => i.state === "refused")
  assert.ok(refused)
  assert.equal(refused.requestId, "aaaaaaaaaaaaaaaa")
  assert.equal(refused.action, "approve")
  assert.equal(refused.file, refusedName)
  assert.equal(refused.path, `.board/inbox/rejected/${refusedName}`)
  assert.equal(refused.createdAt, "2026-06-01T11:58:00.000Z")
  assert.deepEqual(refused.error, { code: "stale_approval", message: "changed after it was shown" })
  const done = overlay.items.find((i) => i.state === "done")
  assert.ok(done)
  assert.equal(done.requestId, "bbbbbbbbbbbbbbbb")
  const bad = overlay.items.find((i) => i.state === "unreadable")
  assert.ok(bad)
  assert.equal(bad.file, "20260601T115900000Z-cccccccccccccccc.json")
})

test("retryRejected requeues the same action and dismissRejected removes only that file", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const rejected = join(boardDir, "inbox", "rejected")
  mkdirSync(rejected, { recursive: true })
  const name = "20260601T120000000Z-dddddddddddddddd.json"
  const body = {
    version: 1, id: "dddddddddddddddd", created_at: "2026-06-01T12:00:00.000Z", by: { user: "u" },
    action: "approve", args: { id: "S-1", note: "ok" }, error: { code: "stale_approval", message: "too late", next: "Reload the card." },
  }
  writeFileSync(join(rejected, name), JSON.stringify(body) + "\n")
  writeFileSync(join(rejected, "20260601T120100000Z-eeeeeeeeeeeeeeee.json"), JSON.stringify({ id: "eeeeeeeeeeeeeeee", error: { code: "x", message: "no" } }) + "\n")
  const sentinel = join(t.dir, "sentinel.txt")
  writeFileSync(sentinel, "keep")
  assert.equal(retryRejected(boardDir, `../${"dddddddddddddddd"}`).status, "bad_id")
  assert.equal(retryRejected(boardDir, "ffffffffffffffff").status, "not_found")
  assert.equal(retryRejected(boardDir, "eeeeeeeeeeeeeeee").status, "invalid")
  assert.equal(existsSync(join(rejected, "20260601T120100000Z-eeeeeeeeeeeeeeee.json")), true)
  const retried = retryRejected(boardDir, "dddddddddddddddd")
  assert.equal(retried.status, "retried")
  if (retried.status !== "retried") return
  assert.equal(existsSync(join(rejected, name)), false)
  const waiting = readdirSync(join(boardDir, "inbox")).filter((entry) => entry.endsWith(".json"))
  assert.equal(waiting.length, 1)
  assert.notEqual(waiting[0], name)
  const item = JSON.parse(readFileSync(join(boardDir, "inbox", waiting[0]!), "utf8")) as { action: string; args: unknown; error?: unknown; id: string }
  assert.equal(item.action, "approve")
  assert.deepEqual(item.args, { id: "S-1", note: "ok" })
  assert.equal(item.error, undefined)
  assert.notEqual(item.id, "dddddddddddddddd")
  assert.equal(readFileSync(sentinel, "utf8"), "keep")
  writeFileSync(join(rejected, name), JSON.stringify(body) + "\n")
  assert.equal(dismissRejected(boardDir, "not-an-id"), "bad_id")
  assert.equal(dismissRejected(boardDir, "aaaaaaaaaaaaaaaa"), "not_found")
  assert.equal(dismissRejected(boardDir, "dddddddddddddddd"), "dismissed")
  assert.equal(existsSync(join(rejected, name)), false)
  assert.equal(existsSync(join(rejected, "20260601T120100000Z-eeeeeeeeeeeeeeee.json")), true)
  const outside = join(t.dir, "outside.json")
  writeFileSync(outside, JSON.stringify({ id: "abcdabcdabcdabcd" }))
  symlinkSync(outside, join(rejected, "link.json"))
  assert.equal(dismissRejected(boardDir, "abcdabcdabcdabcd"), "not_found")
  assert.equal(readFileSync(outside, "utf8"), JSON.stringify({ id: "abcdabcdabcdabcd" }))
})
