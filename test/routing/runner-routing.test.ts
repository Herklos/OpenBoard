process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { makeCause } from "../../src/cause.ts"
import type { ActiveSession } from "../../src/runner/types.ts"
import { join } from "node:path"
import { A, approvedSpecAndTask, codeOf, readyTask, tmpBoard, tmpProject } from "../helpers.ts"
import { CLASS_LIMITS, type RunnerConfig } from "../../src/config.ts"
import { Runner } from "../../src/runner.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import { escalateFailedQuestions, syncRoutingQuestions } from "../../src/routing/runner.ts"
import { createPush } from "../../src/push.ts"
import { Board } from "../../src/store.ts"

const limits: RunnerConfig = {
  enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120,
  global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true,
}
const PLANNER = { session: "s-plan", model: "anthropic/claude", agent: "planner" }

function routing(boardDir: string, questions: "owner" | "planner_first", timeout = 30) {
  const path = join(boardDir, "config.yaml")
  writeFileSync(path, readFileSync(path, "utf8") + `\nrouting:\n  questions: ${questions}\n  timeout_minutes: ${timeout}\n`)
}

function ask(board: Board, id: string, cause: string, topic?: string) {
  board.claim("builder", A, id)
  board.block(A.session, id, "question", cause, topic)
  const ref = foldQuestions(board.events, id).find((item) => item.question === cause)!.ref
  board.release(A.session, id)
  return ref
}

function rig(questions: "owner" | "planner_first" = "planner_first", over: Partial<RunnerConfig> = {}) {
  let now = new Date("2026-12-19T10:00:00.000Z")
  const t = tmpBoard(() => now)
  const boardDir = join(t.dir, "b")
  routing(boardDir, questions, 30)
  writeFileSync(join(t.dir, "config.yaml"), `routing:\n  questions: ${questions}\n  timeout_minutes: 30\n`)
  const prompts: string[] = []
  const created: string[] = []
  let n = 0
  const waits = new Map<string, (value?: unknown) => void>()
  const client = {
    async create(agent: string) { created.push(agent); return `ses-${++n}` },
    async prompt(_session: string, text: string) { prompts.push(text) },
    wait: (session: string) => new Promise((resolve) => waits.set(session, resolve)),
    async interrupt(session: string) { waits.get(session)?.() },
  }
  const cfg = { ...limits, ...over }
  const runner = new Runner({
    board: t.board, boardDir, now: () => now, client, sandbox: "on", env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "anthropic", config: () => cfg,
  })
  return { t, boardDir, prompts, created, runner, setNow: (d: Date) => { now = d }, end: (id: string, value?: unknown) => waits.get(id)?.(value) }
}

test("planner_first batches open questions into one question_open session and owner mode starts none", async () => {
  const routed = rig()
  const a = readyTask(routed.t, "One")
  const b = readyTask(routed.t, "Two")
  ask(routed.t.board, a, "Retry budget?", "technical")
  ask(routed.t.board, b, "Diff library?", "technical")
  await routed.runner.trigger()
  assert.deepEqual(routed.created, ["planner"])
  assert.equal(routed.prompts.length, 1)
  const prompt = routed.prompts[0]!
  assert.match(prompt, /Do NOT call board_claim/)
  assert.match(prompt, /acceptance criteria/)
  assert.match(prompt, /escalate with board_escalate instead of answering/)
  assert.match(prompt, /board_answer/)
  assert.match(prompt, /board_escalate/)
  assert.match(prompt, /Retry budget\?/)
  assert.match(prompt, /Diff library\?/)
  assert.equal(routed.t.board.events.some((event) => event.type === "runner_started" && event.data.cause === "question_open"), true)
  assert.equal(routed.t.board.events.some((event) => event.type === "claimed" && event.data.session === "ses-1"), false)
  await routed.runner.trigger()
  assert.equal(routed.created.length, 1)
  const quiet = rig("owner")
  const id = readyTask(quiet.t, "Owner")
  ask(quiet.t.board, id, "Which store?", "technical")
  await quiet.runner.trigger()
  assert.deepEqual(quiet.created, [])
  assert.equal(quiet.t.board.events.some((event) => event.type === "escalated"), false)
})

test("R1, R3 and R5 escalate before a planner session; R4 times out and a failed session escalates", async () => {
  const product = rig()
  const id = readyTask(product.t, "Product")
  ask(product.t.board, id, "Ship the free tier?", "product")
  await product.runner.trigger()
  assert.deepEqual(product.created, [])
  assert.equal(foldQuestions(product.t.board.events, id).find((item) => item.question.startsWith("Ship"))?.escalated?.rule, "tagged_product")

  const cited = rig()
  const cid = readyTask(cited.t, "Cited")
  ask(cited.t.board, cid, "Does OB7 still apply?", "technical")
  await cited.runner.trigger()
  assert.deepEqual(cited.created, [])
  assert.equal(foldQuestions(cited.t.board.events, cid)[0]?.escalated?.rule, "rule_cited")

  const loop = rig()
  const lid = readyTask(loop.t, "Loop")
  const dir = loop.boardDir
  const first = ask(loop.t.board, lid, "First?", "technical")
  plannerAnswerQuestion(loop.t.board, dir, lid, first, "A", PLANNER)
  const second = ask(loop.t.board, lid, "Second?", "technical")
  plannerAnswerQuestion(loop.t.board, dir, lid, second, "B", PLANNER)
  ask(loop.t.board, lid, "Third?", "technical")
  await loop.runner.trigger()
  assert.deepEqual(loop.created, [])
  assert.equal(foldQuestions(loop.t.board.events, lid).find((item) => item.question === "Third?")?.escalated?.rule, "loop_guard")

  const timed = rig()
  const tid = readyTask(timed.t, "Timeout")
  ask(timed.t.board, tid, "Still waiting?", "technical")
  timed.setNow(new Date("2026-12-19T10:30:00.000Z"))
  await timed.runner.trigger()
  assert.deepEqual(timed.created, [])
  const waiting = foldQuestions(timed.t.board.events, tid)[0]!
  assert.equal(waiting.escalated?.rule, "timeout")
  assert.match(waiting.escalated?.why ?? "", /30 minutes/)

  const failed = rig()
  const fid = readyTask(failed.t, "Fail")
  const ref = ask(failed.t.board, fid, "How many?", "technical")
  failed.runner.deps.client.create = async () => { throw new Error("down") }
  await failed.runner.trigger()
  assert.equal(foldQuestions(failed.t.board.events, fid)[0]?.escalated?.rule, "planner_failed")
  const session = rig()
  const sid = readyTask(session.t, "Session")
  ask(session.t.board, sid, "Batch me?", "technical")
  await session.runner.trigger()
  session.end("ses-1", { failed: true })
  await new Promise((resolve) => setImmediate(resolve))
  await session.runner.trigger()
  assert.equal(foldQuestions(session.t.board.events, sid)[0]?.escalated?.rule, "planner_failed")
  assert.equal(ref > 0, true)
})

test("provider fallback on a question_open session retries the question batch", async () => {
  const routed = rig("planner_first", { max_concurrent: 2, max_per_role: 2 })
  routed.t.board.config.providers = ["openai/gpt-6.2-sol"]
  routed.runner.deps.modelOf = async () => "xai/grok-4.7"
  const id = readyTask(routed.t, "Fallback")
  ask(routed.t.board, id, "Which parser?", "technical")
  let creates = 0
  routed.runner.deps.client.create = async () => {
    creates++
    if (creates === 1) throw { status: 503, message: "down" }
    return `ses-${creates}`
  }
  await routed.runner.trigger()
  assert.equal(creates, 2)
  assert.equal(routed.prompts.length, 1)
  assert.match(routed.prompts[0]!, /Which parser\?/)
  assert.match(routed.prompts[0]!, /Do NOT call board_claim/)
  assert.equal(routed.prompts.some((text) => /Call board_claim/.test(text)), false)
  const started = routed.t.board.events.filter((event) => event.type === "runner_started")
  assert.ok(started.length >= 1)
  assert.equal(started.every((event) => event.data.cause === "question_open"), true)
  assert.equal(foldQuestions(routed.t.board.events, id)[0]?.state, "open")
})

test("an exhausted question_open provider fallback escalates the questions still open", async () => {
  const routed = rig()
  routed.t.board.config.providers = ["openai/gpt-6.2-sol"]
  routed.runner.deps.modelOf = async () => "xai/grok-4.7"
  const id = readyTask(routed.t, "Exhausted")
  ask(routed.t.board, id, "Which parser?", "technical")
  let creates = 0
  routed.runner.deps.client.create = async () => {
    creates++
    if (creates > 1) throw { status: 503, message: "down" }
    return `ses-${creates}`
  }
  await routed.runner.trigger()
  assert.equal(creates, 1)
  assert.equal(foldQuestions(routed.t.board.events, id)[0]?.state, "open")
  routed.end("ses-1", { status: 503, message: "down" })
  await new Promise((resolve) => setImmediate(resolve))
  await routed.runner.trigger()
  assert.ok(creates >= 2)
  assert.equal(foldQuestions(routed.t.board.events, id)[0]?.escalated?.rule, "planner_failed")
})

test("interactive planner mode and planner retryUntil leave question_open work unescalated", async () => {
  const interactive = rig()
  const iid = readyTask(interactive.t, "Interactive")
  ask(interactive.t.board, iid, "Which parser?", "technical")
  interactive.t.board.config.roles.planner = { ...interactive.t.board.config.roles.planner!, mode: "interactive" }
  await interactive.runner.trigger()
  assert.deepEqual(interactive.created, [])
  assert.equal(foldQuestions(interactive.t.board.events, iid)[0]?.state, "open")
  assert.equal(foldQuestions(interactive.t.board.events, iid)[0]?.escalated, undefined)

  const backed = rig()
  backed.t.board.note("runner_stopped", { role: "planner", session: "earlier", outcome: "failed", reason: "ended" })
  assert.ok(Date.parse(backed.t.board.runner.retryUntil.planner!) > backed.t.board.now?.getTime?.() || Date.parse(backed.t.board.runner.retryUntil.planner!) > Date.parse("2026-12-19T10:00:00.000Z"))
  const bid = readyTask(backed.t, "Backoff")
  ask(backed.t.board, bid, "Which parser?", "technical")
  await backed.runner.trigger()
  assert.deepEqual(backed.created, [])
  assert.equal(foldQuestions(backed.t.board.events, bid)[0]?.state, "open")
  assert.equal(foldQuestions(backed.t.board.events, bid)[0]?.escalated, undefined)
})

test("a busy planner leaves routed questions open", async () => {
  const routed = rig("planner_first", { max_concurrent: 2, max_per_role: 1 })
  routed.t.board.file({ kind: "spec_row", title: "Needs a plan" }, "planner")
  await routed.runner.trigger()
  assert.deepEqual(routed.created, ["planner"])
  const id = readyTask(routed.t, "Waiting")
  ask(routed.t.board, id, "Retry budget?", "technical")
  await routed.runner.trigger()
  assert.deepEqual(routed.created, ["planner"])
  const thread = foldQuestions(routed.t.board.events, id)[0]!
  assert.equal(thread.state, "open")
  assert.equal(thread.escalated, undefined)
})

test("a partial question batch failure escalates the question still open", async () => {
  const routed = rig()
  const id = readyTask(routed.t, "Partial")
  routed.t.board.claim("builder", A, id)
  for (const cause of ["Retry budget?", "Diff library?"]) routed.t.board.block(A.session, id, "question", cause, "technical")
  const threads0 = foldQuestions(routed.t.board.events, id)
  const first = threads0.find((item) => item.question === "Retry budget?")!.ref
  const second = threads0.find((item) => item.question === "Diff library?")!.ref
  routed.t.board.release(A.session, id)
  await routed.runner.trigger()
  plannerAnswerQuestion(routed.t.board, routed.boardDir, id, first, "3", PLANNER)
  routed.runner.toolCalled("ses-1", "board_answer", true)
  routed.end("ses-1", { failed: true })
  await new Promise((resolve) => setImmediate(resolve))
  await routed.runner.trigger()
  const threads = foldQuestions(routed.t.board.events, id)
  assert.equal(threads.find((item) => item.ref === first)?.state, "answered")
  assert.equal(threads.find((item) => item.ref === second)?.escalated?.rule, "planner_failed")
})

test("a stop file and a usage stop still time out open questions", async () => {
  const stopped = rig()
  const id = readyTask(stopped.t, "Stopped")
  ask(stopped.t.board, id, "Still waiting?", "technical")
  writeFileSync(join(stopped.boardDir, "runner.stop"), "stop\n")
  stopped.setNow(new Date("2026-12-19T10:30:00.000Z"))
  await stopped.runner.trigger()
  assert.deepEqual(stopped.created, [])
  assert.equal(foldQuestions(stopped.t.board.events, id)[0]?.escalated?.rule, "timeout")

  const usage = rig()
  const uid = readyTask(usage.t, "Usage")
  ask(usage.t.board, uid, "Still waiting?", "technical")
  usage.t.board.config.usage = { warn: {}, stop: { tokens: 1 } }
  usage.t.board.note("runner_stopped", { role: "builder", session: "earlier", outcome: "advanced", reason: "done", diag: { tokens: { input: 5 } } })
  usage.setNow(new Date("2026-12-19T10:30:00.000Z"))
  await usage.runner.sweep()
  assert.deepEqual(usage.created, [])
  assert.equal(foldQuestions(usage.t.board.events, uid)[0]?.escalated?.rule, "timeout")
})

test("toggling to owner stops planner sessions and planner_first keeps unstamped questions", async () => {
  const toggled = rig()
  const id = readyTask(toggled.t, "Toggle")
  ask(toggled.t.board, id, "Which store?", "technical")
  assert.equal(foldQuestions(toggled.t.board.events, id)[0]?.audience, "planner")
  const ownerYaml = "routing:\n  questions: owner\n  timeout_minutes: 30\n"
  writeFileSync(join(toggled.boardDir, "config.yaml"), ownerYaml)
  writeFileSync(join(toggled.t.dir, "config.yaml"), ownerYaml)
  await toggled.runner.trigger()
  assert.deepEqual(toggled.created, [])
  assert.deepEqual(syncRoutingQuestions(toggled.t.board, toggled.boardDir, new Date("2026-12-19T10:00:00.000Z")), { enabled: false, pending: [] })
  assert.equal(toggled.t.board.list({ needsYou: true }).some((row) => row.id === id), true)

  const legacy = rig()
  const lid = readyTask(legacy.t, "Unstamped")
  ask(legacy.t.board, lid, "Old question?", "technical")
  const block = legacy.t.board.events.find((event) => event.type === "block" && event.data.id === lid && event.data.kind === "question")
  assert.ok(block)
  delete block.data.audience
  assert.equal(foldQuestions(legacy.t.board.events, lid)[0]?.audience, undefined)
  const synced = syncRoutingQuestions(legacy.t.board, legacy.boardDir, new Date("2026-12-19T10:00:00.000Z"))
  assert.equal(synced.enabled, true)
  assert.equal(synced.pending.some((item) => item.id === lid), true)
  await legacy.runner.trigger()
  assert.deepEqual(legacy.created, ["planner"])
  assert.equal(legacy.t.board.list({ needsYou: true }).some((row) => row.id === lid), false)
})

test("syncRoutingQuestions is a no-op in owner mode and ignores a bad timestamp", () => {
  const t = tmpBoard(() => new Date("2026-12-19T12:00:00.000Z"))
  const boardDir = join(t.dir, "b")
  routing(boardDir, "owner")
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  const id = readyTask(t, "Quiet")
  ask(t.board, id, "Anything?", "technical")
  assert.deepEqual(syncRoutingQuestions(t.board, boardDir, new Date()), { enabled: false, pending: [] })
  const events = [{ seq: 1, ts: "not-a-time", type: "block", data: { id: "T-9", kind: "question", cause: "When?", role: "builder", topic: "technical", audience: "planner" } }]
  let escalated = 0
  const fake = {
    events,
    records: () => [{ id: "T-9", title: "T", status: "open", run: { phase: "queued" } }],
    escalate() { escalated++ },
    config: {},
    get() { return { id: "T-9", kind: "task", fields: {}, cites: [], links: [] } },
  }
  writeFileSync(join(boardDir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 1\n")
  const synced = syncRoutingQuestions(fake as unknown as Board, boardDir, new Date("2026-12-19T12:00:00.000Z"))
  assert.equal(synced.enabled, true)
  assert.equal(synced.pending.length, 1)
  assert.equal(escalated, 0)
  escalateFailedQuestions(fake as unknown as Board, [{ id: "T-9", ref: 99 }])
  assert.equal(escalated, 0)
  escalateFailedQuestions(fake as unknown as Board, [{ id: "T-9", ref: 1 }])
  assert.equal(escalated, 1)
})

test("push announces escalated questions only, once, under id|question|ref", async () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const other = readyTask(t, "Other")
  const technical = ask(t.board, task.id, "Library?", "technical")
  const product = ask(t.board, other, "Ship it?", "product")
  t.board.escalate(other, product, "product call", "tagged_product")
  const sent: { id: string; body: string; attention?: boolean; title?: string }[] = []
  const push = createPush({ send: async (n) => { sent.push(n) }, enabled: true, session: async () => "s" })
  await push.notify(t.board.list({ needsYou: true }), t.board)
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.id, `openboard:${other}|question|${product}`)
  assert.equal(sent[0]!.title, "OpenBoard: needs you")
  assert.equal(sent[0]!.attention, true)
  assert.match(sent[0]!.body, new RegExp(`${other} .*\\(question: Ship it\\?\\)`))
  assert.equal(sent[0]!.body.includes(String(technical)), false)
  await push.notify(t.board.list({ needsYou: true }), t.board)
  assert.equal(sent.length, 1)
  const seeded = createPush({ send: async (n) => { sent.push(n) }, enabled: true, session: async () => "s" })
  seeded.seed(t.board.list({ needsYou: true }), t.board)
  await seeded.notify(t.board.list({ needsYou: true }), t.board)
  assert.equal(sent.length, 1)
})

test("a product question stays open until the owner answers, a planner answer leaves acceptance, and an open question blocks claim", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  routing(boardDir, "planner_first")
  const { s, task } = approvedSpecAndTask(t)
  const acceptance = structuredClone(t.board.get(s.id).fields.acceptance)
  const product = ask(t.board, task.id, "Free tier?", "product")
  assert.equal(codeOf(() => plannerAnswerQuestion(t.board, boardDir, task.id, product, "Yes.", PLANNER)), "escalation_required")
  assert.equal(foldQuestions(t.board.events, task.id)[0]?.state, "open")
  assert.equal(t.board.eligible("builder").some((record) => record.id === task.id), false)
  t.board.answer(task.id, "No.", { ref: product, answeredBy: "owner" })
  assert.equal(foldQuestions(t.board.events, task.id)[0]?.state, "answered")
  assert.equal(foldQuestions(t.board.events, task.id)[0]?.answeredBy, "owner")
  const technical = ask(t.board, task.id, "Retries?", "technical")
  plannerAnswerQuestion(t.board, boardDir, task.id, technical, "Three.", PLANNER)
  assert.deepEqual(t.board.get(s.id).fields.acceptance, acceptance)
  t.board.close()
  const again = t.reopen()
  const threads = foldQuestions(again.events, task.id)
  assert.equal(threads.find((item) => item.ref === product)?.answeredBy, "owner")
  assert.equal(threads.find((item) => item.ref === technical)?.routed, "planner")
  again.close()
})

test("a legacy unblock and a 0.13 escalated journal both replay", () => {
  const legacy = tmpBoard()
  const id = readyTask(legacy, "Legacy")
  legacy.board.claim("builder", A, id)
  legacy.board.block(A.session, id, "question", "One?")
  legacy.board.block(A.session, id, "question", "Two?")
  legacy.board.unblock(A.session, id, "both")
  legacy.board.close()
  const old = legacy.reopen()
  assert.equal(foldQuestions(old.events, id).every((item) => item.state === "answered"), true)
  old.close()

  const next = tmpBoard()
  const boardDir = join(next.dir, "b")
  routing(boardDir, "planner_first")
  const nid = readyTask(next, "Next")
  const ref = ask(next.board, nid, "Count?", "technical")
  next.board.escalate(nid, ref, "timeout", "timeout")
  next.board.answer(nid, "Four.", { ref, answeredBy: "owner" })
  next.board.close()
  const replay = next.reopen()
  const row = foldQuestions(replay.events, nid)[0]!
  assert.equal(row.escalated?.rule, "timeout")
  assert.equal(row.state, "answered")
  assert.equal(row.answer, "Four.")
  replay.close()
})

test("a configured-model mismatch refuses board_answer and board_escalate before they write", async () => {
  const { default: plugin } = await import("../../src/plugin.ts")
  for (const tool of ["board_answer", "board_escalate"] as const) {
    const p = tmpProject()
    assert.equal(p.cli(["init", "."]).code, 0)
    const rootBoard = join(p.dir, ".board")
    routing(rootBoard, "planner_first")
    const live = Board.open(p.log, (await import("../../src/config.ts")).loadConfig(rootBoard))
    const id = readyTask({ board: live, dir: p.dir, logPath: p.log, reopen: () => live }, "Mismatch")
    const ref = ask(live, id, "Which parser?", "technical")
    live.close()
    const original = process.env
    process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_OPENCODE_BIN: "/nonexistent/opencode" }
    const registered = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: string }>>()
    const ctx = {
      location: { directory: p.dir },
      tool: { transform: (f: Function) => f({ add: (def: { name: string; execute: (input: unknown, c: unknown) => Promise<{ content: string }> }) => registered.set(def.name, def.execute) }), hook() {} },
      rpc: { register: async () => ({ events: { emit: async () => {} } }) },
      shell: { hook() {} }, permission: { hook() {} },
      storage: { get: async () => undefined, set: async () => {} },
      session: {
        list: async () => [], update: async () => {}, get: async () => ({}),
        create: async (input?: { agent?: string }) => ({ id: input?.agent === "planner" ? "ses-plan" : "s-other" }),
        prompt: async () => ({}),
        wait: () => new Promise(() => {}),
        interrupt: async () => {},
        context: async () => [{ id: "m1", type: "assistant", model: { providerID: "opencode", id: "other" } }],
        form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
      },
      event: { subscribe: async function* () {} },
      agent: { get: async () => ({ data: { model: { providerID: "anthropic", id: "claude" } } }) },
    }
    let close: (() => Promise<void>) | undefined
    try {
      close = await plugin.setup(ctx)
      const { loadConfig } = await import("../../src/config.ts")
      let started = false
      for (let i = 0; i < 50 && !started; i++) {
        const board = Board.openReadOnly(p.log, loadConfig(rootBoard))
        started = board.events.some((event) => event.type === "runner_started" && event.data.cause === "question_open" && event.data.session === "ses-plan")
        board.close()
        if (!started) await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.equal(started, true)
      const answer = registered.get("board_answer")!
      const escalate = registered.get("board_escalate")!
      const call = { sessionID: "ses-plan", messageID: "m1", agent: "planner" }
      const calls = [
        answer({ id, ref, answer: "stdlib" }, call),
        escalate({ id, ref, why: "Need the owner." }, call),
        answer({ id, ref, answer: "other" }, call),
      ]
      const refused = await Promise.allSettled(calls)
      assert.equal(refused.every((item) => item.status === "rejected" && String((item as PromiseRejectedResult).reason).includes("model_mismatch")), true)
      await new Promise((resolve) => setTimeout(resolve, 50))
      const board = Board.openReadOnly(p.log, loadConfig(rootBoard))
      assert.equal(board.events.some((event) => event.type === "unblock"), false, tool)
      assert.equal(board.events.some((event) => event.type === "escalated" && event.data.rule !== "planner_failed"), false, tool)
      board.close()
    } finally {
      await close?.()
      process.env = original
      rmSync(p.dir, { recursive: true, force: true })
    }
  }
})

function questionSession(refs: { id: string; ref: number }[], fallback?: ActiveSession["fallback"]): ActiveSession {
  return {
    role: "planner", cause: "question_open", questionRefs: refs, fallback,
    lastActivity: 0, startedAt: 0, steps: 0, noneInARow: 0, progress: false, stepLimit: 30, denials: new Map(),
  }
}

test("model mismatch and an exhausted idle fallback escalate only unresolved question refs", async () => {
  const mismatched = rig()
  const id = readyTask(mismatched.t, "Mismatch stop")
  mismatched.t.board.claim("builder", A, id)
  mismatched.t.board.block(A.session, id, "question", "Retry budget?", "technical")
  mismatched.t.board.block(A.session, id, "question", "Diff library?", "technical")
  const asked = foldQuestions(mismatched.t.board.events, id)
  const first = asked.find((item) => item.question === "Retry budget?")!.ref
  const second = asked.find((item) => item.question === "Diff library?")!.ref
  mismatched.t.board.release(A.session, id)
  plannerAnswerQuestion(mismatched.t.board, mismatched.boardDir, id, first, "3", PLANNER)
  const session = questionSession([{ id, ref: first }, { id, ref: second }])
  mismatched.runner.active.set("ses-x", session)
  await mismatched.runner.stop("ses-x", session, "model_mismatch", makeCause("model_mismatch", "configured anthropic/claude, in use other"))
  const threads = foldQuestions(mismatched.t.board.events, id)
  assert.equal(threads.find((item) => item.ref === first)?.state, "answered")
  assert.equal(threads.find((item) => item.ref === second)?.escalated?.rule, "planner_failed")

  const exhausted = rig()
  exhausted.t.board.config.providers = ["openai/gpt-6.2-sol"]
  exhausted.runner.deps.modelOf = async () => "xai/grok-4.7"
  exhausted.runner.deps.client.read = async () => ({ status: 503, message: "down" })
  const eid = readyTask(exhausted.t, "Idle exhaust")
  exhausted.t.board.claim("builder", A, eid)
  exhausted.t.board.block(A.session, eid, "question", "Retry budget?", "technical")
  exhausted.t.board.block(A.session, eid, "question", "Diff library?", "technical")
  const asked2 = foldQuestions(exhausted.t.board.events, eid)
  const answered = asked2.find((item) => item.question === "Retry budget?")!.ref
  const open = asked2.find((item) => item.question === "Diff library?")!.ref
  exhausted.t.board.release(A.session, eid)
  plannerAnswerQuestion(exhausted.t.board, exhausted.boardDir, eid, answered, "3", PLANNER)
  const held = questionSession(
    [{ id: eid, ref: answered }, { id: eid, ref: open }],
    { models: [], tried: ["openai/gpt-6.2-sol"], counted: true, pending: [{ id: eid, ref: answered }, { id: eid, ref: open }] },
  )
  exhausted.runner.active.set("ses-idle", held)
  await exhausted.runner.stop("ses-idle", held, "idle")
  const left = foldQuestions(exhausted.t.board.events, eid)
  assert.equal(left.find((item) => item.ref === answered)?.state, "answered")
  assert.equal(left.find((item) => item.ref === open)?.escalated?.rule, "planner_failed")
  assert.equal(exhausted.created.length, 0)
})

test("switching routing.questions to owner does not start another planner session", async () => {
  const routed = rig("planner_first", { max_concurrent: 2, max_per_role: 2 })
  routed.t.board.config.providers = ["openai/gpt-6.2-sol"]
  routed.runner.deps.modelOf = async () => "xai/grok-4.7"
  const id = readyTask(routed.t, "Switch")
  ask(routed.t.board, id, "Which parser?", "technical")
  await routed.runner.trigger()
  assert.equal(routed.created.length, 1)
  const path = join(routed.boardDir, "config.yaml")
  writeFileSync(path, readFileSync(path, "utf8").replace("questions: planner_first", "questions: owner"))
  writeFileSync(join(routed.t.dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  routed.end("ses-1", { status: 503, message: "down" })
  await new Promise((resolve) => setImmediate(resolve))
  await routed.runner.trigger()
  assert.equal(routed.created.length, 1)
  assert.equal(foldQuestions(routed.t.board.events, id)[0]?.state, "open")
  assert.equal(foldQuestions(routed.t.board.events, id)[0]?.escalated, undefined)
  assert.equal(routed.t.board.list({ needsYou: true }).some((row) => row.id === id), true)
})
