import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { approvedSpecAndTask, A, B, PASS, tmp, tmpBoard, tmpProject } from "./helpers.ts"
import { BoardError, type BoardRecord } from "../src/store.ts"
import { BOUNDS, NAME_LOCK, UNREADABLE_MODEL, VIEW_NAMES, renderViews, views, viewsFromBoard } from "../src/views.ts"
import { readAgentModels, run } from "../src/cli.ts"

const NOW = new Date("2026-12-10T12:00:00.000Z")

function fake(id: string, extra: Partial<BoardRecord> = {}): BoardRecord {
  return {
    id, kind: "task", title: id, body: "", status: "open", workflow: "coding-task",
    flow: [{ step: "builder.implement" }, { step: "reviewer.verify" }],
    cites: [], links: [], tags: [], fields: {},
    run: { pos: 0, phase: "queued", loops: 0 },
    seq: 1,
    ...extra,
    run: { pos: 0, phase: "queued", loops: 0, ...extra.run },
  }
}

function rich() {
  const start = Date.parse("2026-12-10T12:00:00.000Z")
  let tick = 0
  const t = tmpBoard(() => new Date(start + tick * 1000))
  const advance = (seconds = 30) => { tick += seconds }
  const { s, task: done } = approvedSpecAndTask(t)
  advance()
  t.board.claim("builder", A)
  t.board.submit(A.session, done.id, { evidence: PASS, summary: "implemented", commit: "abc123" })
  advance()
  t.board.claim("reviewer", B)
  t.board.verify(B.session, done.id, { verdict: "accept" })
  advance()

  const review = t.board.file({ kind: "task", title: "In review", cites: [s.id] }, "planner")
  const build2 = { session: "s-build-2", model: "openai/gpt-6.2-sol", agent: "builder" }
  t.board.claim("builder", build2)
  t.board.submit(build2.session, review.id, { evidence: PASS, summary: "ready for review" })
  const rev2 = { session: "s-rev-2", model: "anthropic/claude-opus-5-5", agent: "reviewer" }
  t.board.claim("reviewer", rev2)

  advance()
  const progress = t.board.file({ kind: "task", title: "In progress", cites: [s.id] }, "planner")
  const build3 = { session: "s-build-3", model: "openai/gpt-6.2-sol", agent: "builder" }
  t.board.claim("builder", build3)

  advance()
  const waiting = t.board.file({ kind: "task", title: "Needs a person", cites: [s.id] }, "planner")
  const build4 = { session: "s-build-4", model: "openai/gpt-6.2-sol", agent: "builder" }
  t.board.claim("builder", build4)
  t.board.submit(build4.session, waiting.id, { evidence: PASS, summary: "submitted summary" })
  const rev3 = { session: "s-rev-3", model: "anthropic/claude-opus-5-5", agent: "reviewer" }
  t.board.claim("reviewer", rev3)
  t.board.requestApproval(rev3.session, waiting.id, "please decide")

  advance()
  const held = t.board.file({ kind: "task", title: "Held work", cites: [s.id] }, "planner")
  const build5 = { session: "s-build-5", model: "openai/gpt-6.2-sol", agent: "builder" }
  t.board.claim("builder", build5)
  t.board.submit(build5.session, held.id, { evidence: PASS, summary: "hold me" })
  const rev4 = { session: "s-rev-4", model: "anthropic/claude-opus-5-5", agent: "reviewer" }
  t.board.claim("reviewer", rev4)
  t.board.verify(rev4.session, held.id, { verdict: "blocked", reason: "needs a product decision" })

  advance()
  const queued = t.board.file({ kind: "task", title: "Queued work", cites: [s.id] }, "planner")
  t.board.tag(queued.id, { add: ["ui"] }, "owner")
  const blocked = t.board.file({ kind: "task", title: "Blocked work", cites: [s.id], dependsOn: [queued.id] }, "planner")
  const html = t.board.file({ kind: "task", title: "Hello <script>alert(1)</script>\u0001", cites: [s.id] }, "planner")

  t.board.note("runner_stopped", { role: "builder", session: "old", outcome: "advanced", reason: "shipped" })
  advance()
  const idleAt = new Date(start + tick * 1000).toISOString()
  t.board.note("runner_stopped", { role: "builder", session: "new", outcome: "idle", reason: "quiet" })
  t.board.note("runner_stopped", { role: "reviewer", session: "r0", outcome: "failed", reason: "boom", cause: { kind: "provider_error", message: "provider said no" } })
  advance()
  t.board.note("runner_stopped", { role: "reviewer", session: "r1", outcome: "limit", reason: "steps" })
  t.board.note("runner_suspended", {
    role: "roadmapper", failures: 3, until: "2026-12-10T18:00:00.000Z", level: 1, reason: "3 failures",
    cause: { kind: "quota", message: "slow down" },
  })

  const viewedAt = new Date(start + tick * 1000 + 5000)
  const models: Record<string, string | undefined> = {
    planner: "anthropic/claude-opus-5-5",
    builder: "openai/gpt-6.2-sol",
    roadmapper: "openai/gpt-6.2-sol",
    releaser: "openai/gpt-6.2-sol",
    challenger: "anthropic/claude-opus-5-5",
  }
  return { t, s, done, review, progress, queued, blocked, waiting, held, html, viewedAt, models, idleAt }
}

test("needs, board and agents match the fixture", () => {
  const fx = rich()
  const result = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models }) as any
  assert.equal(result.version, 1)
  assert.equal(result.now, fx.viewedAt.toISOString())

  assert.deepEqual(result.needs.items.map((item: { id: string }) => item.id), [fx.waiting.id, fx.held.id])
  const waiting = result.needs.items[0]
  const held = result.needs.items[1]
  assert.equal(waiting.title, "Needs a person")
  assert.equal(waiting.kind, "task")
  assert.equal(waiting.decision, "please decide")
  assert.equal(waiting.summary, "please decide")
  assert.deepEqual(waiting.evidence, PASS)
  assert.deepEqual(waiting.submitter, { role: "builder", family: "openai" })
  assert.equal(waiting.reply, `Answer the approval form, or /approve ${fx.waiting.id} approve|reject`)
  assert.equal(waiting.ageSeconds, Math.floor((fx.viewedAt.getTime() - Date.parse(waiting.sinceUtc)) / 1000))
  assert.ok(waiting.sinceUtc < held.sinceUtc)
  assert.equal(held.title, "Held work")
  assert.equal(held.decision, "blocked: needs a product decision")
  assert.equal(held.summary, null)
  assert.equal(held.reply, `Answer the approval form, or /approve ${fx.held.id} approve|reject`)

  const column = (id: string) => result.board.columns.find((item: { id: string }) => item.id === id)
  assert.deepEqual(result.board.columns.map((item: { id: string }) => item.id), [...NAME_LOCK.columns])
  assert.equal(result.board.kind, "task")
  assert.deepEqual(column("queued").cards.map((card: { id: string }) => card.id), [fx.queued.id, fx.blocked.id, fx.html.id])
  assert.deepEqual(column("in_progress").cards.map((card: { id: string }) => card.id), [fx.progress.id])
  assert.deepEqual(column("in_review").cards.map((card: { id: string }) => card.id), [fx.review.id])
  assert.deepEqual(column("needs_you").cards.map((card: { id: string }) => card.id), [fx.waiting.id])
  assert.deepEqual(column("done").cards.map((card: { id: string }) => card.id), [fx.done.id])
  assert.deepEqual(column("held").cards.map((card: { id: string }) => card.id), [fx.held.id])
  assert.deepEqual(column("failed").cards, [])

  const progress = column("in_progress").cards[0]
  const lease = fx.t.board.get(fx.progress.id).run.lease!
  assert.equal(progress.step, "1/2")
  assert.equal(progress.role, "builder")
  assert.deepEqual(progress.lease, { role: "builder", session: "s-build-3", expiresAt: lease.expiresAt })
  assert.equal(progress.blocked, null)
  const review = column("in_review").cards[0]
  assert.equal(review.step, "2/2")
  assert.equal(review.role, "reviewer")
  assert.equal(review.lease.role, "reviewer")
  assert.equal(review.lease.session, "s-rev-2")
  const queued = column("queued").cards[0]
  assert.deepEqual(queued.tags, ["ui"])
  assert.equal(queued.lease, null)
  const blocked = column("queued").cards[1]
  assert.deepEqual(blocked.openDependsOn, [fx.queued.id])
  assert.equal(blocked.blocked, `waiting on ${fx.queued.id}`)
  assert.equal(column("queued").cards[2].title, "Hello <script>alert(1)</script>\u0001")
  assert.equal(column("held").cards[0].blocked, "blocked: needs a product decision")

  const byRole = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, role: "builder" }) as any
  assert.deepEqual(byRole.board.columns.flatMap((item: { cards: { id: string }[] }) => item.cards.map((card) => card.id)).sort(), [fx.queued.id, fx.blocked.id, fx.progress.id, fx.html.id].sort())
  const byTag = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, tag: "ui" }) as any
  assert.deepEqual(byTag.board.columns.flatMap((item: { cards: { id: string }[] }) => item.cards.map((card) => card.id)), [fx.queued.id])
  const specs = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, kind: "spec_row" }) as any
  assert.equal(specs.board.kind, "spec_row")
  assert.deepEqual(specs.board.columns.find((item: { id: string }) => item.id === "done").cards.map((card: { id: string }) => card.id), [fx.s.id])

  const agent = (role: string) => result.agents.roles.find((item: { role: string }) => item.role === role)
  const builder = agent("builder")
  assert.equal(builder.class, "executor")
  assert.equal(builder.family, "openai")
  assert.equal(builder.model, "openai/gpt-6.2-sol")
  assert.equal(builder.state.kind, "waiting")
  assert.equal(builder.state.detail, "quiet 1")
  assert.equal(builder.held.id, fx.progress.id)
  assert.deepEqual(builder.lastExit, { outcome: "advanced", ts: fx.t.board.events.find((event) => event.type === "runner_stopped" && event.data.role === "builder" && event.data.outcome === "advanced")!.ts })
  assert.equal(builder.consecutiveFailures, 0)
  assert.equal(builder.startsToday, 0)
  assert.equal(builder.dailyLimit, 20)
  const reviewer = agent("reviewer")
  assert.equal(reviewer.model, UNREADABLE_MODEL)
  assert.equal(reviewer.family, UNREADABLE_MODEL)
  assert.deepEqual(reviewer.lastExit, { outcome: "failed", ts: fx.t.board.events.find((event) => event.type === "runner_stopped" && event.data.outcome === "failed")!.ts })
  assert.equal(reviewer.held.id, fx.review.id)
  assert.equal(agent("planner").lastExit, null)
  assert.equal(agent("roadmapper").state.kind, "suspended")
  assert.equal(agent("roadmapper").state.detail, "quota")
  assert.equal(agent("roadmapper").state.until, "2026-12-10T18:00:00.000Z")
  assert.equal(fx.idleAt > builder.lastExit.ts, true)
})

test("unknown view is refused with the valid names", () => {
  const t = tmpBoard(() => NOW)
  assert.throws(() => viewsFromBoard(t.board, { now: NOW, view: "nope" }), (error: unknown) => {
    assert.ok(error instanceof BoardError)
    assert.equal(error.code, "unknown_view")
    for (const name of VIEW_NAMES) assert.match(error.message, new RegExp(`\\b${name}\\b`))
    return true
  })
  assert.throws(() => viewsFromBoard(t.board, { now: NOW, view: "record", id: "missing" }), { code: "not_found" })
})

test("views does not mutate state and is deterministic", () => {
  const fx = rich()
  const before = JSON.stringify(fx.t.board.records())
  const runner = JSON.stringify(fx.t.board.runner)
  const events = fx.t.board.events.length
  const log = readFileSync(fx.t.logPath)
  const first = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models })
  const second = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models })
  assert.deepEqual(first, second)
  assert.equal(JSON.stringify(fx.t.board.records()), before)
  assert.equal(JSON.stringify(fx.t.board.runner), runner)
  assert.equal(fx.t.board.events.length, events)
  assert.deepEqual(readFileSync(fx.t.logPath), log)
})

test("empty board, control characters, circular depends_on and bounds", () => {
  const t = tmpBoard(() => NOW)
  const empty = viewsFromBoard(t.board, { now: NOW }) as any
  assert.equal(empty.version, 1)
  assert.deepEqual(empty.needs.items, [])
  assert.equal(empty.board.columns.every((column: { cards: unknown[] }) => column.cards.length === 0), true)
  assert.equal(empty.agents.roles.length, Object.keys(t.board.config.roles).length)

  const title = "Hello <script>alert(1)</script>\u0000\u0001"
  const dirty = fake("H", { title, seq: 1 })
  const shown = views({
    records: [dirty], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW }) as any
  assert.equal(shown.board.columns.find((column: { id: string }) => column.id === "queued").cards[0].title, title)

  const a = fake("A", { links: [{ type: "depends_on", target: "B" }], seq: 1 })
  const b = fake("B", { links: [{ type: "depends_on", target: "A" }], seq: 2 })
  const started = Date.now()
  const cycled = views({
    records: [a, b], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW }) as any
  assert.ok(Date.now() - started < 1000)
  const queued = cycled.board.columns.find((column: { id: string }) => column.id === "queued")
  assert.deepEqual(queued.cards.map((card: { id: string; openDependsOn: string[] }) => [card.id, card.openDependsOn]), [["A", ["B"]], ["B", ["A"]]])

  const waiting = Array.from({ length: 60 }, (_, i) => fake(`N-${String(i).padStart(2, "0")}`, {
    seq: i, run: { pos: 0, phase: "awaiting_approval", loops: 0, pending: { gate: false, summary: "decide" } },
  }))
  const tasks = Array.from({ length: 110 }, (_, i) => fake(`Q-${String(i).padStart(3, "0")}`, { seq: 100 + i }))
  const bounded = views({
    records: [...waiting, ...tasks], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW }) as any
  assert.equal(bounded.needs.items.length, BOUNDS.needs)
  assert.equal(bounded.needs.truncated, true)
  assert.equal(bounded.needs.items[0].id, "N-00")
  const queuedBound = bounded.board.columns.find((column: { id: string }) => column.id === "queued")
  assert.equal(queuedBound.cards.length, BOUNDS.boardColumn)
  assert.equal(queuedBound.truncated, true)
  assert.equal(bounded.truncated, true)

  const huge = fake("BIG", { title: "x".repeat(600_000), run: { pos: 0, phase: "awaiting_approval", loops: 0, pending: { gate: false, summary: "y".repeat(600_000) } } })
  const capped = views({
    records: [huge], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW })
  const encoded = JSON.stringify(capped)
  assert.ok(encoded.length <= BOUNDS.jsonBytes)
  assert.equal(capped.truncated, true)
})

test("overview truncated ignores lists the overview does not return", () => {
  const t = tmpBoard(() => NOW)
  const ideas = Array.from({ length: 201 }, (_, i) => fake(`I-${String(i).padStart(3, "0")}`, { kind: "idea", seq: i }))
  const overview = views({
    records: ideas, history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW }) as any
  assert.equal(overview.roadmap, undefined)
  assert.equal(overview.truncated, undefined)
  assert.deepEqual(Object.keys(overview).sort(), ["agents", "board", "needs", "now", "version"])
  const road = views({
    records: ideas, history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "roadmap" }) as any
  assert.equal(road.roadmap.ideas.length, BOUNDS.roadmap)
  assert.equal(road.roadmap.truncated, true)
  assert.equal(road.truncated, true)
})

test("an expired lease is not held and sits in Queued", () => {
  const start = new Date("2026-12-10T12:00:00.000Z")
  const t = tmpBoard(() => start)
  const { s, task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  const lease = t.board.get(task.id).run.lease!
  const after = new Date(Date.parse(lease.expiresAt))
  const result = viewsFromBoard(t.board, { now: after, models: { builder: "openai/gpt-6.2-sol" } }) as any
  const builder = result.agents.roles.find((item: { role: string }) => item.role === "builder")
  assert.equal(builder.held, null)
  assert.equal(builder.model, "openai/gpt-6.2-sol")
  assert.equal(builder.family, "openai")
  const queued = result.board.columns.find((column: { id: string }) => column.id === "queued")
  const card = queued.cards.find((item: { id: string }) => item.id === task.id)
  assert.ok(card)
  assert.equal(card.lease, null)
  assert.equal(card.blocked, "lease expired")
  assert.equal(result.board.columns.find((column: { id: string }) => column.id === "in_progress").cards.some((item: { id: string }) => item.id === task.id), false)
  assert.ok(s.id)
})

test("roadmap follows part_of and targets", () => {
  const t = tmpBoard(() => NOW)
  const phase = fake("P", { kind: "roadmap_phase", title: "Phase", seq: 1 })
  const byPart = fake("E1", { kind: "epic", title: "By part", seq: 2, links: [{ type: "part_of", target: "P" }] })
  const byTarget = fake("E2", { kind: "epic", title: "By target", seq: 3, links: [{ type: "targets", target: "P" }] })
  const stone = fake("M", { kind: "milestone", title: "Stone", seq: 4, links: [{ type: "targets", target: "E1" }] })
  const done = fake("T", { kind: "task", title: "Done", status: "done", seq: 5, links: [{ type: "part_of", target: "M" }], run: { pos: 2, phase: "done", loops: 0 } })
  const road = views({
    records: [phase, byPart, byTarget, stone, done], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "roadmap" }) as any
  assert.deepEqual(road.roadmap.nodes.map((node: { id: string }) => node.id), ["P"])
  assert.deepEqual(road.roadmap.nodes[0].children.map((node: { id: string }) => node.id), ["E1", "E2"])
  assert.deepEqual(road.roadmap.nodes[0].children[0].children.map((node: { id: string }) => node.id), ["M"])
  assert.equal(road.roadmap.nodes[0].children[0].children[0].percent, 100)
  assert.equal(road.roadmap.nodes[0].date, "non renseigne")
})

test("five hundred records stay bounded", () => {
  const t = tmpBoard(() => NOW)
  const records = Array.from({ length: 500 }, (_, i) => fake(`R-${String(i).padStart(3, "0")}`, {
    seq: i, kind: i % 2 === 0 ? "task" : "idea", title: `row ${i}`,
  }))
  const started = Date.now()
  const result = views({
    records, history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW }) as any
  assert.ok(Date.now() - started < 2000)
  const queued = result.board.columns.find((column: { id: string }) => column.id === "queued")
  assert.equal(queued.cards.length, BOUNDS.boardColumn)
  assert.equal(queued.truncated, true)
  assert.equal(result.truncated, true)
  assert.ok(JSON.stringify(result).length <= BOUNDS.jsonBytes)
  const copy = structuredClone(records)
  views({ records, history: () => undefined, events: [], runner: t.board.runner, config: t.board.config }, { now: NOW })
  assert.deepEqual(records, copy)
})

test("text at a fixed clock is exact for each view", () => {
  const t = tmpBoard(() => NOW)
  const history = () => ({
    created: "2026-12-10T11:00:00.000Z", updated: "2026-12-10T11:00:00.000Z",
    entries: [{ seq: 1, ts: "2026-12-10T11:00:00.000Z", event: "held", reason: "pause" }],
  })
  const held = fake("H-1", {
    title: "Held title", body: "Body text", seq: 1,
    run: { pos: 0, phase: "held", loops: 0, reason: "pause" },
  })
  const input = { records: [held], history, events: [] as { ts: string; type: string; data: Record<string, unknown> }[], runner: t.board.runner, config: { ...t.board.config, roles: { builder: t.board.config.roles.builder! } } }
  const models = { builder: "openai/gpt-6.2-sol" }
  assert.equal(renderViews(views(input, { now: NOW, view: "needs" }), 200), [
    "needs",
    "  H-1  task  3600s  Held title",
  ].join("\n"))
  assert.equal(renderViews(views(input, { now: NOW, view: "board", models }), 200), [
    "board task",
    "  Queued",
    "    (none)",
    "  In progress",
    "    (none)",
    "  In review",
    "    (none)",
    "  Needs you",
    "    (none)",
    "  Done",
    "    (none)",
    "  Held",
    "    H-1  1/2  builder  Held title  pause",
    "  Failed",
    "    (none)",
  ].join("\n"))
  assert.equal(renderViews(views(input, { now: NOW, view: "agents", models }), 200), [
    "agents",
    "  builder  executor  openai  openai/gpt-6.2-sol  waiting  no eligible records  exit none  failures 0  starts 0/20",
  ].join("\n"))
  const failed = fake("H-1", { title: "Held title", status: "failed", seq: 1, run: { pos: 0, phase: "failed", loops: 1, reason: "pause" } })
  const failEvents = [{ ts: "2026-12-10T11:30:00.000Z", type: "runner_stopped", data: { role: "builder", id: "H-1", outcome: "failed", reason: "provider said no", cause: { kind: "provider_error", message: "provider said no" } } }]
  const failedHistory = () => ({
    created: "2026-12-10T11:00:00.000Z", updated: "2026-12-10T11:30:00.000Z",
    entries: [{ seq: 2, ts: "2026-12-10T11:30:00.000Z", event: "failed", reason: "pause" }],
  })
  assert.equal(renderViews(views({ ...input, records: [failed], history: failedHistory, events: failEvents }, { now: NOW, view: "failures" }), 200), [
    "failures",
    "  2026-12-10T11:30:00.000Z  builder  provider_error  H-1  provider said no",
    "  record H-1  pause",
  ].join("\n"))
  const phase = fake("P", { kind: "roadmap_phase", title: "Phase", seq: 1 })
  const epic = fake("E", { kind: "epic", title: "Epic", seq: 2, links: [{ type: "part_of", target: "P" }] })
  const risk = fake("R", { kind: "risk", title: "Risk", seq: 3 })
  const idea = fake("I", { kind: "idea", title: "Idea", seq: 4 })
  assert.equal(renderViews(views({ ...input, records: [phase, epic, risk, idea] }, { now: NOW, view: "roadmap" }), 200), [
    "roadmap",
    "  P  0%  Phase",
    "    E  0%  Epic",
    "  risk R  Risk",
    "  idea I  Idea",
  ].join("\n"))
  const release = fake("REL", { kind: "release", title: "Ship", seq: 1, flow: [] })
  assert.equal(renderViews(views({ ...input, records: [release] }, { now: NOW, view: "release" }), 200), [
    "release",
    "  REL  open  Ship  blockers 0",
  ].join("\n"))
  assert.equal(renderViews(views({ ...input, events: [{ ts: "2026-12-10T11:30:00.000Z", type: "runner_stopped", data: { role: "builder", id: "H-1", outcome: "advanced", reason: "shipped" } }] }, { now: NOW, view: "activity" }), 200), [
    "activity",
    "  2026-12-10T11:30:00.000Z  builder  runner_stopped  H-1  shipped",
  ].join("\n"))
  assert.equal(renderViews(views(input, { now: NOW, view: "record", id: "H-1" }), 200), [
    "H-1  Held title",
    "kind: task  status: open  phase: held  step: 1/2",
    "Body text",
  ].join("\n"))
})

test("view and column names are locked to the contract", () => {
  const contract = readFileSync(new URL("../docs/VIEWS_CONTRACT.md", import.meta.url), "utf8")
  const block = /```names\n([\s\S]*?)```/.exec(contract)
  assert.ok(block)
  const parsed: Record<string, string[]> = {}
  for (const line of block[1]!.trim().split("\n")) {
    const [key, rest] = line.split(": ")
    parsed[key!] = rest!.split(", ")
  }
  assert.deepEqual(parsed, NAME_LOCK)
  for (const [key, value] of Object.entries(BOUNDS)) assert.match(contract, new RegExp(`${key} \\| ${value}`))
})

test("activity mapping, failures and a record view", () => {
  const t = tmpBoard(() => NOW)
  const reason = "r".repeat(180)
  const events = [
    { ts: "2026-12-10T12:00:00.000Z", type: "filed", data: { id: "T-1", title: "Hello" } },
    { ts: "2026-12-10T12:01:00.000Z", type: "runner_stopped", data: { role: "builder", record: "T-1", outcome: "failed", reason, cause: { kind: "provider_error", message: "nope" } } },
    { ts: "2026-12-10T12:02:00.000Z", type: "runner_suspended", data: { role: "builder", reason: "3 failures", cause: { kind: "quota", message: "slow" } } },
  ]
  const failed = fake("T-1", { status: "failed", run: { pos: 1, phase: "failed", loops: 3, reason: "loop_exhausted: clause" } })
  const result = views({
    records: [failed],
    history: () => ({ created: events[0]!.ts, updated: events[1]!.ts, entries: [{ seq: 2, ts: events[1]!.ts, event: "failed", reason: "loop_exhausted: clause" }] }),
    events, runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "activity", n: 1 }) as any
  assert.equal(result.activity.events.length, 1)
  assert.equal(result.activity.truncated, true)
  assert.deepEqual(result.activity.events[0], {
    ts: "2026-12-10T12:02:00.000Z", actor: "builder", verb: "runner_suspended", record: null, detail: "3 failures", untrusted: true,
  })
  const all = views({
    records: [failed],
    history: () => ({ created: events[0]!.ts, updated: events[1]!.ts, entries: [{ seq: 2, ts: events[1]!.ts, event: "failed", reason: "loop_exhausted: clause" }] }),
    events, runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "activity" }) as any
  assert.equal(all.activity.events[0].actor, "owner")
  assert.equal(all.activity.events[0].record, "T-1")
  assert.equal(all.activity.events[0].detail, "Hello")
  assert.equal(all.activity.events[1].detail, reason.slice(0, 120))
  assert.equal(all.activity.events[1].untrusted, true)
  assert.equal(all.activity.events[0].untrusted, undefined)
  assert.equal(all.activity.truncated, true)
  const failures = views({
    records: [failed],
    history: () => ({ created: events[0]!.ts, updated: events[1]!.ts, entries: [{ seq: 2, ts: events[1]!.ts, event: "failed", reason: "loop_exhausted: clause" }] }),
    events, runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "failures" }) as any
  assert.equal(failures.failures.events.length, 2)
  assert.equal(failures.failures.events.every((event: { untrusted: boolean }) => event.untrusted === true), true)
  assert.equal(failures.failures.events[1].untrusted, true)
  assert.equal(failures.failures.events[1].causeKind, "quota")
  assert.equal(failures.failures.records[0].reason, "loop_exhausted: clause")
  const record = views({
    records: [failed],
    history: () => ({ created: events[0]!.ts, updated: events[1]!.ts, entries: [{ seq: 2, ts: events[1]!.ts, event: "failed", reason: "loop_exhausted: clause" }] }),
    events, runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "record", id: "T-1" }) as any
  assert.equal(record.record.id, "T-1")
  assert.equal(record.record.body, "")
  assert.equal(record.record.history.length, 1)
})

test("text render clips to the width and does not interpret a title", () => {
  const t = tmpBoard(() => NOW)
  const result = views({
    records: [fake("T-9", { title: "Hello <b>bold</b> " + "x".repeat(200) })],
    history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "board" })
  const text = renderViews(result, 80)
  assert.match(text, /In progress/)
  assert.match(text, /Queued/)
  assert.equal(text.includes("\u001b"), false)
  for (const row of text.split("\n")) assert.ok([...row].length <= 80, row)
  assert.match(text, /…/)
  assert.match(text, /<b>bold<\/b>/)
})

test("view and status RPC answer and do not write the journal", async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const { Board } = await import("../src/store.ts")
  const { loadConfig } = await import("../src/config.ts")
  const boot = async (lock: boolean) => {
    const p = tmpProject()
    assert.equal(p.cli(["init", p.dir]).code, 0)
    const holder = lock ? Board.open(p.log, loadConfig(join(p.dir, ".board"))) : undefined
    const original = process.env
    process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
    const rpc = new Map<string, (input: unknown) => Promise<unknown>>()
    const ctx = {
      location: { directory: p.dir },
      tool: { transform: (f: Function) => f({ add() {} }), hook() {} },
      rpc: { register: async (_def: unknown, handlers: Record<string, (input: unknown) => Promise<unknown>>) => { for (const [name, fn] of Object.entries(handlers)) rpc.set(name, fn); return { events: { emit: async () => {} } } } },
      shell: { hook() {} }, permission: { hook() {} },
      storage: { get: async () => undefined, set: async () => {} },
      session: { create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
      event: { subscribe: async function* () {} },
      agent: { get: async ({ agentID }: { agentID: string }) => ({ data: { model: { providerID: "openai", id: agentID === "builder" ? "gpt-6.2-sol" : "other" } } }) },
    }
    let close: (() => void) | undefined
    try {
      close = await plugin.setup(ctx)
      const before = readFileSync(p.log)
      const hash = createHash("sha256").update(before).digest("hex")
      const viewed = await rpc.get("view")!({}) as { version?: number; now?: string; error?: string; agents?: { roles: { role: string; model: string; family: string }[] } }
      const opened = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
      try {
        const models: Record<string, string> = {}
        for (const role of Object.keys(opened.config.roles)) models[role] = role === "builder" ? "openai/gpt-6.2-sol" : "openai/other"
        const expected = JSON.parse(JSON.stringify(viewsFromBoard(opened, { now: new Date(viewed.now!), models })))
        assert.deepEqual(viewed, expected)
      } finally { opened.close() }
      const builder = viewed.agents?.roles.find((item) => item.role === "builder")
      assert.equal(builder?.model, "openai/gpt-6.2-sol")
      assert.equal(builder?.family, "openai")
      const other = viewed.agents?.roles.find((item) => item.role === "reviewer")
      assert.equal(other?.model, "openai/other")
      assert.equal(other?.family, "unknown:openai")
      const status = await rpc.get("status")!({}) as { runner?: { state: string } }
      const after = readFileSync(p.log)
      assert.equal(after.length, before.length)
      assert.equal(createHash("sha256").update(after).digest("hex"), hash)
      assert.equal(viewed.version, 1)
      assert.equal(typeof status.runner?.state, "string")
      const refused = await rpc.get("view")!({ view: "nope" }) as { error?: string; message?: string }
      assert.equal(refused.error, "unknown_view")
      assert.match(refused.message ?? "", /needs/)
      return p
    } finally {
      close?.()
      holder?.close()
      process.env = original
      rmSync(p.dir, { recursive: true, force: true })
    }
  }
  await boot(false)
  await boot(true)
})

test("openboard board is read-only, refuses an unknown view and an unknown flag", async () => {
  const outside = tmp()
  const missing: string[] = []
  const refused = await run(["board"], outside, (line) => missing.push(line), (line) => missing.push(line))
  assert.equal(refused, 1)
  assert.match(missing.join("\n"), /No OpenBoard project/)

  const p = tmpProject()
  try {
    assert.equal(p.cli(["init", p.dir]).code, 0)
    const bytes = (path: string) => existsSync(path) ? readFileSync(path) : Buffer.alloc(0)
    const before = bytes(p.log)
    const hash = createHash("sha256").update(before).digest("hex")
    const overview = p.cli(["board", "--json"])
    assert.equal(overview.code, 0, overview.out)
    const json = JSON.parse(overview.out)
    assert.equal(json.version, 1)
    assert.ok(json.needs && json.board && json.agents)
    assert.equal(json.failures, undefined)
    const { Board } = await import("../src/store.ts")
    const { loadConfig } = await import("../src/config.ts")
    const opened = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    try {
      const again = JSON.parse(JSON.stringify(viewsFromBoard(opened, {
        now: new Date(json.now), models: readAgentModels(p.dir, Object.keys(opened.config.roles)),
      })))
      assert.deepEqual(json, again)
      const builder = json.agents.roles.find((item: { role: string }) => item.role === "builder")
      assert.equal(builder.model, "openai/gpt-6.2-sol")
      assert.equal(builder.family, "openai")
    } finally { opened.close() }
    const missingRecord = p.cli(["board", "record", "X-9"])
    assert.equal(missingRecord.code, 1)
    assert.equal(missingRecord.out, p.cli(["show", "X-9"]).out)
    assert.match(missingRecord.out, /No record X-9/)
    const after = bytes(p.log)
    assert.equal(after.length, before.length)
    assert.equal(createHash("sha256").update(after).digest("hex"), hash)
    const bad = p.cli(["board", "nope"])
    assert.notEqual(bad.code, 0)
    assert.match(bad.out, /unknown_view/)
    assert.match(bad.out, /needs, board, agents/)
    const flag = p.cli(["board", "--nope"])
    assert.notEqual(flag.code, 0)
    assert.match(flag.out, /Unknown flag/)
    const text = p.cli(["board"])
    assert.equal(text.code, 0, text.out)
    assert.match(text.out, /needs/)
    assert.match(text.out, /agents/)
    assert.equal(text.out.includes("\u001b"), false)
  } finally {
    rmSync(p.dir, { recursive: true, force: true })
  }
})
