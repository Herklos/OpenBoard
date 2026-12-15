import assert from "node:assert/strict"
import { test } from "node:test"
import { A, B, PASS, approvedSpecAndTask, tmpBoard } from "./helpers.ts"
import { TOOLS, runTool } from "../src/tools.ts"
import { Runner } from "../src/runner.ts"
import { CLASS_LIMITS, type RunnerConfig } from "../src/config.ts"
import { viewsFromBoard } from "../src/views.ts"
import { jumpQuery } from "../src/web/render.ts"

const tool = (name: string) => TOOLS.find((item) => item.name === name)!
const call = (t: ReturnType<typeof tmpBoard>, name: string, who: typeof A, input: Record<string, unknown> = {}) => {
  const result = runTool(tool(name), t.board, who, input)
  return { ok: result.ok, body: JSON.parse(result.text) }
}
const builder = A
const now = new Date("2026-12-15T12:00:00.000Z")

function taskOf() {
  const t = tmpBoard(() => now)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", builder, task.id)
  return { t, id: task.id }
}

test("handoff longer than 4000 characters is refused and names the limit", () => {
  const { t, id } = taskOf()
  const refused = call(t, "board_submit", builder, { id, evidence: PASS, handoff: "x".repeat(4001) })
  assert.equal(refused.ok, false)
  assert.match(refused.body.message, /4000/)
  assert.equal(t.board.events.some((event) => event.type === "handoff"), false)
  t.board.close()
})

test("submit, hold and session finish journal a handoff the next claim reads first", async () => {
  const { t, id } = taskOf()
  const held = call(t, "board_hold", builder, { id, handoff: "parser still open" })
  assert.equal(held.ok, true)
  const event = t.board.events.find((item) => item.type === "handoff")!
  assert.equal(event.data.id, id)
  assert.equal(event.data.session, builder.session)
  assert.equal(event.data.role, "builder")
  assert.equal(event.data.text, "parser still open")
  assert.equal(event.data.at, now.toISOString())
  const again = call(t, "board_claim", builder).body
  assert.equal(again.handoff.text, "parser still open")
  assert.equal(again.handoff.at, now.toISOString())
  call(t, "board_submit", builder, { id, evidence: PASS, handoff: "submitted with a note" })
  assert.equal(t.board.events.filter((item) => item.type === "handoff").at(-1)!.data.text, "submitted with a note")

  const finish = tmpBoard(() => now)
  const ready = approvedSpecAndTask(finish).task
  const limits: RunnerConfig = {
    enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 },
    max_steps_per_session: 30, idle_stop_seconds: 120, global_steps: true, global_idle: true, class_limits: CLASS_LIMITS,
    triggers: [], require_configured_model: true,
  }
  let release: (value: { handoff: string }) => void = () => {}
  const runner = new Runner({
    board: finish.board, boardDir: finish.dir, now: () => now, sandbox: "on", env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai", config: () => limits,
    client: {
      create: async () => "ses-finish",
      prompt: async () => {},
      wait: () => new Promise((done) => { release = done }),
      interrupt: async () => {},
    },
  })
  await runner.trigger()
  finish.board.claim("builder", { session: "ses-finish", model: "openai/gpt-6.2-sol", agent: "builder" }, ready.id)
  release({ handoff: "stopped before the tests" })
  for (let i = 0; i < 20 && !finish.board.events.some((item) => item.type === "handoff"); i++)
    await new Promise((done) => setImmediate(done))
  const line = finish.board.events.find((item) => item.type === "handoff")
  assert.equal(line?.data.text, "stopped before the tests")
  assert.equal(line?.data.session, "ses-finish")
  t.board.close()
  finish.board.close()
})

test("views keep the last 3 handoffs and activity and search can find the text", () => {
  const { t, id } = taskOf()
  for (const text of ["one", "two", "three", "four"]) {
    call(t, "board_hold", builder, { id, handoff: text })
    call(t, "board_claim", builder)
  }
  const record = viewsFromBoard(t.board, { now, view: "record", id }).record as { handoffs: { text: string }[] }
  assert.deepEqual(record.handoffs.map((item) => item.text), ["four", "three", "two"])
  const needs = viewsFromBoard(t.board, { now, view: "needs" }).needs as { latestHandoff: { id: string; title: string; role: string; at: string; text: string } }
  assert.equal(needs.latestHandoff.id, id)
  assert.equal(needs.latestHandoff.role, "builder")
  assert.equal(needs.latestHandoff.text, "four")
  assert.equal(needs.latestHandoff.at, now.toISOString())
  const activity = viewsFromBoard(t.board, { now, view: "activity" }).activity as { events: { verb: string; detail: string; text?: string }[] }
  const row = activity.events.find((item) => item.verb === "handoff" && item.text === "four")
  assert.equal(row?.detail, "left a handoff")
  assert.deepEqual(jumpQuery([{ id, title: "Bound retries", text: row?.text }], "four").map((item) => item.id), [id])
  t.board.close()
})

test("work log tools journal decisions, blocks and submit files, and reject unknown fields", () => {
  const { t, id } = taskOf()
  const extra = call(t, "board_log_decision", builder, { id, text: "keep the helper", extra: true })
  assert.equal(extra.ok, false)
  assert.match(extra.body.message, /unknown field extra/)
  assert.equal(call(t, "board_log_decision", builder, { id, text: "keep the helper" }).ok, true)
  const badKind = call(t, "board_block", builder, { id, kind: "nope", cause: "src/index.js" })
  assert.equal(badKind.ok, false)
  assert.match(badKind.body.message, /conflict/)
  assert.equal(call(t, "board_block", builder, { id, kind: "conflict", cause: "src/index.js" }).ok, true)
  const decision = t.board.events.find((item) => item.type === "decision_logged")!
  assert.equal(decision.data.role, "builder")
  assert.equal(decision.data.session, builder.session)
  assert.equal(decision.data.text, "keep the helper")
  const block = t.board.events.find((item) => item.type === "block")!
  assert.equal(block.data.kind, "conflict")
  assert.equal(block.data.cause, "src/index.js")
  const needs = viewsFromBoard(t.board, { now, view: "needs" }).needs as { items: { id: string; decision: string; blockers?: { kind: string; cause: string }[] }[] }
  const item = needs.items.find((row) => row.id === id)
  assert.match(item?.decision ?? "", /Blocked/)
  assert.equal(item?.blockers?.[0]?.kind, "conflict")
  assert.equal(item?.blockers?.[0]?.cause, "src/index.js")
  const open = viewsFromBoard(t.board, { now, view: "record", id }).record as { blockers: { kind: string; cause: string }[]; history: { milestone?: string }[] }
  assert.equal(open.blockers[0]?.kind, "conflict")
  assert.ok(open.history.some((entry) => entry.milestone === "Decision logged by builder"))
  assert.ok(open.history.some((entry) => entry.milestone === "Blocked: conflict · src/index.js"))
  assert.equal(call(t, "board_unblock", builder, { id, note: "merged" }).ok, true)
  const cleared = viewsFromBoard(t.board, { now, view: "record", id }).record as { blockers?: unknown[]; history: { milestone?: string }[] }
  assert.equal(cleared.blockers, undefined)
  assert.ok(cleared.history.some((entry) => entry.milestone === "Unblocked"))
  const long = call(t, "board_submit", builder, { id, evidence: PASS, summary: "s".repeat(501) })
  assert.equal(long.ok, false)
  assert.match(long.body.message, /500/)
  const path = call(t, "board_submit", builder, { id, evidence: PASS, files_changed: ["/etc/passwd"] })
  assert.equal(path.ok, false)
  assert.match(path.body.message, /repo-relative/)
  const submitted = call(t, "board_submit", builder, { id, evidence: PASS, summary: "Ship the retry cap", files_changed: ["src/index.js"] })
  assert.equal(submitted.ok, true)
  const after = viewsFromBoard(t.board, { now, view: "record", id }).record as { history: { milestone?: string; summary?: string; files_changed?: string[] }[] }
  const line = after.history.find((entry) => entry.files_changed)
  assert.deepEqual(line?.files_changed, ["src/index.js"])
  assert.equal(line?.summary, "Ship the retry cap")
  assert.equal(line?.milestone, "Ship the retry cap · src/index.js")
  t.board.close()
})

test("an old journal without handoffs or work-log events still opens and keeps legacy blockers", () => {
  const t = tmpBoard(() => now)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", builder, task.id)
  t.board.submit(builder.session, task.id, { evidence: PASS, summary: "done" })
  t.board.claim("reviewer", B, task.id)
  t.board.verify(B.session, task.id, {
    verdict: "blocked", reason: "disk",
    needs: { summary: "Which spacing", blockers: ["the old line"], options: [{ id: "keep", label: "Keep", recommended: true }, { id: "ship", label: "Ship" }] },
  })
  const record = viewsFromBoard(t.board, { now, view: "record", id: task.id }).record as { handoffs?: unknown; blockers?: { kind: string; cause: string }[]; history: { milestone?: string }[] }
  assert.equal(record.handoffs, undefined)
  assert.equal(record.blockers?.[0]?.kind, "other")
  assert.equal(record.blockers?.[0]?.cause, "the old line")
  assert.equal(record.history.some((entry) => entry.milestone), false)
  const needs = viewsFromBoard(t.board, { now, view: "needs" }).needs as { latestHandoff?: unknown; items: { blockers?: { cause: string }[] }[] }
  assert.equal(needs.latestHandoff, undefined)
  assert.equal(needs.items[0]?.blockers?.[0]?.cause, "the old line")
  t.board.close()
})
