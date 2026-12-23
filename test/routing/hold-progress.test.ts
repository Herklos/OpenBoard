process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { join } from "node:path"
import { A, readyTask, tmpBoard } from "../helpers.ts"
import { CLASS_LIMITS, type RunnerConfig } from "../../src/config.ts"
import { Runner } from "../../src/runner.ts"
import { viewsFromBoard } from "../../src/views.ts"

const limits: RunnerConfig = {
  enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120,
  global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true,
}

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve)) }

test("a hold after an open or owner-answered question is progress, so the halt is not no_progress", async () => {
  const now = new Date("2026-12-09T10:00:00Z")
  const open = tmpBoard(() => now)
  const openId = readyTask(open)
  const openWaits = new Map<string, (value: unknown) => void>()
  const openRunner = new Runner({
    board: open.board, boardDir: join(open.dir, "b"), now: () => now,
    client: {
      async create() { return "ses-1" },
      async prompt() {},
      wait: (session: string) => new Promise((resolve) => openWaits.set(session, resolve)),
      async interrupt(session: string) { openWaits.get(session)?.(undefined) },
    },
    sandbox: "on", env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai",
    config: () => limits,
  })
  assert.equal(await openRunner.trigger(), undefined)
  assert.equal(openRunner.owns("ses-1"), true)
  open.board.claim("builder", { ...A, session: "ses-1" }, openId)
  open.board.block("ses-1", openId, "question", "Ship it?")
  open.board.hold("ses-1", openId, "parked on the question")
  openRunner.toolCalled("ses-1", "board_block", true)
  openRunner.toolCalled("ses-1", "board_hold", false)
  openRunner.toolCalled("ses-1", "board_hold", true)
  openWaits.get("ses-1")?.(undefined)
  await settle()
  const openStopped = open.board.events.filter((event) => event.type === "runner_stopped").map((event) => event.data)
  assert.equal(openStopped.length, 1)
  assert.equal(openStopped[0]?.outcome, "advanced")
  assert.equal(openStopped[0]?.reason, "ended")
  assert.equal(open.board.runner.failures.builder ?? 0, 0)
  open.board.close()

  const answered = tmpBoard(() => now)
  const answeredId = readyTask(answered, "answered question")
  const answeredWaits = new Map<string, (value: unknown) => void>()
  const answeredRunner = new Runner({
    board: answered.board, boardDir: join(answered.dir, "b"), now: () => now,
    client: {
      async create() { return "ses-1" },
      async prompt() {},
      wait: (session: string) => new Promise((resolve) => answeredWaits.set(session, resolve)),
      async interrupt(session: string) { answeredWaits.get(session)?.(undefined) },
    },
    sandbox: "on", env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai",
    config: () => limits,
  })
  assert.equal(await answeredRunner.trigger(), undefined)
  answered.board.claim("builder", { ...A, session: "ses-1" }, answeredId)
  answered.board.block("ses-1", answeredId, "question", "Ship it?")
  const ref = answered.board.events.filter((event) => event.type === "block" && event.data.id === answeredId && event.data.kind === "question").at(-1)!
  answered.board.answer(answeredId, "Yes.", { ref: ref.seq, answeredBy: "owner" })
  answered.board.hold("ses-1", answeredId, "parked after the answer")
  answeredRunner.toolCalled("ses-1", "board_hold", true)
  answeredWaits.get("ses-1")?.(undefined)
  await settle()
  const answeredStopped = answered.board.events.filter((event) => event.type === "runner_stopped").map((event) => event.data)
  assert.equal(answeredStopped.length, 1)
  assert.equal(answeredStopped[0]?.outcome, "advanced")
  assert.equal(answeredStopped[0]?.reason, "ended")
  answered.board.close()
})

test("a plain hold with no open question is not progress", async () => {
  const now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const id = readyTask(t, "plain hold")
  const waits = new Map<string, (value: unknown) => void>()
  const runner = new Runner({
    board: t.board, boardDir: join(t.dir, "b"), now: () => now,
    client: {
      async create() { return "ses-1" },
      async prompt() {},
      wait: (session: string) => new Promise((resolve) => waits.set(session, resolve)),
      async interrupt(session: string) { waits.get(session)?.(undefined) },
    },
    sandbox: "on", env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai",
    config: () => limits,
  })
  assert.equal(await runner.trigger(), undefined)
  assert.equal(runner.owns("ses-1"), true)
  t.board.claim("builder", { ...A, session: "ses-1" }, id)
  t.board.hold("ses-1", id, "parked")
  runner.toolCalled("ses-1", "board_hold", true)
  waits.get("ses-1")?.(undefined)
  await settle()
  const stopped = t.board.events.filter((event) => event.type === "runner_stopped").map((event) => event.data)
  assert.equal(stopped.length, 1)
  assert.equal(stopped[0]?.outcome, "failed")
  assert.equal((stopped[0]?.cause as { kind?: string } | undefined)?.kind, "no_progress")
  t.board.close()
})

test("a hold without board_hold progress still fails the session", async () => {
  const now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const id = readyTask(t, "plain stop")
  const waits = new Map<string, (value: unknown) => void>()
  const runner = new Runner({
    board: t.board, boardDir: join(t.dir, "b"), now: () => now,
    client: {
      async create() { return "ses-1" },
      async prompt() {},
      wait: (session: string) => new Promise((resolve) => waits.set(session, resolve)),
      async interrupt(session: string) { waits.get(session)?.(undefined) },
    },
    sandbox: "on", env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai",
    config: () => limits,
  })
  await runner.trigger()
  t.board.claim("builder", { ...A, session: "ses-1" }, id)
  t.board.block("ses-1", id, "question", "Ship it?")
  t.board.hold("ses-1", id, "parked")
  runner.toolCalled("ses-1", "board_block", true)
  waits.get("ses-1")?.({ info: { role: "assistant", finish: "stop" }, parts: [{ type: "text", text: "holding" }] })
  await settle()
  const stopped = t.board.events.filter((event) => event.type === "runner_stopped").map((event) => event.data)
  assert.equal(stopped[0]?.outcome, "failed")
  assert.equal((stopped[0]?.cause as { kind?: string } | undefined)?.kind, "no_progress")
  t.board.close()
})

test("journey stays Needs you after a hold while a question is open, including a ref-only unblock", () => {
  let now = Date.parse("2026-12-16T10:00:00.000Z")
  const t = tmpBoard(() => new Date(now))
  const id = readyTask(t, "ask")
  now += 60_000
  t.board.claim("builder", A, id)
  now += 30_000
  t.board.block(A.session, id, "question", "Ship it?")
  const first = t.board.events.filter((event) => event.type === "block" && event.data.id === id).at(-1)!
  now += 30_000
  t.board.block(A.session, id, "question", "Which limit?")
  now += 30_000
  t.board.block(A.session, id, "dependency", "waiting on T-9")
  const leased = viewsFromBoard(t.board, { now: new Date(now), view: "record", id }).record as { stageNow?: string }
  assert.equal(leased.stageNow, "running")
  now += 60_000
  t.board.hold(A.session, id, "parked on the question")
  now += 120_000
  const held = viewsFromBoard(t.board, { now: new Date(now), view: "record", id }).record as { stageNow?: string; journey?: string; stageTimes?: { stage: string; ms: number }[] }
  assert.equal(held.stageNow, "needs_you")
  assert.match(held.journey ?? "", /Needs you 2 min now/)
  assert.equal(held.stageTimes?.find((item) => item.stage === "needs_you")?.ms, 120_000)
  now += 60_000
  t.board.answer(id, "Yes", { ref: first.seq, answeredBy: "owner" })
  now += 60_000
  const still = viewsFromBoard(t.board, { now: new Date(now), view: "record", id }).record as { stageNow?: string; stageTimes?: { stage: string; ms: number }[] }
  assert.equal(still.stageNow, "needs_you")
  assert.equal(still.stageTimes?.find((item) => item.stage === "needs_you")?.ms, 240_000)
  const second = t.board.events.filter((event) => event.type === "block" && event.data.id === id && event.data.kind === "question").at(-1)!
  now += 1_000
  t.board.answer(id, "done", { ref: second.seq, answeredBy: "owner" })
  now += 90_000
  const clear = viewsFromBoard(t.board, { now: new Date(now), view: "record", id }).record as { stageNow?: string; journey?: string; stageTimes?: { stage: string; ms: number }[] }
  assert.equal(clear.stageNow, "ready")
  assert.match(clear.journey ?? "", /Ready 2 min now/)
  assert.equal(clear.stageTimes?.find((item) => item.stage === "needs_you")?.ms, 241_000)
  t.board.close()
})
