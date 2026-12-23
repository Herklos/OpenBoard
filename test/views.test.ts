import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { approvedSpecAndTask, A, B, PASS, tmp, tmpBoard, tmpProject } from "./helpers.ts"
import { BoardError, historyActorOf, type BoardRecord } from "../src/store.ts"
import { renderViews as sharedRender } from "../clients/shared/render.ts"
import { actorOf, BOUNDS, NAME_LOCK, UNREADABLE_MODEL, VIEW_NAMES, renderViews, views, viewsFromBoard, viewsStatusFacts } from "../src/views.ts"
import { statusData } from "../src/status.ts"
import { BoardRpc } from "../src/rpc.ts"
import { readAgentModels } from "../src/agent-models.ts"
import { run } from "../src/cli.ts"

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
  advance()
  t.board.note("runner_refused", { role: "builder", reason: "sandbox unavailable", cause: { kind: "sandbox", message: "sandbox unavailable" } })

  const rel = t.board.file({ kind: "release", title: "vNext", workflow: "release-prepare" }, "releaser")
  t.board.link(done.id, { type: "ships_in", target: rel.id }, "owner")
  t.board.link(queued.id, { type: "ships_in", target: rel.id }, "owner")
  const phase = t.board.file({ kind: "roadmap_phase", title: "Phase 1", workflow: "roadmap-change" }, "roadmapper")
  const epic = t.board.file({ kind: "epic", title: "Epic A", workflow: "roadmap-change" }, "roadmapper")
  const milestone = t.board.file({ kind: "milestone", title: "M1", workflow: "roadmap-change" }, "roadmapper")
  t.board.link(epic.id, { type: "part_of", target: phase.id }, "owner")
  t.board.link(milestone.id, { type: "part_of", target: epic.id }, "owner")
  t.board.link(done.id, { type: "part_of", target: milestone.id }, "owner")

  const viewedAt = new Date(start + tick * 1000 + 5000)
  const models: Record<string, string | undefined> = {
    planner: "anthropic/claude-opus-5-5",
    builder: "openai/gpt-6.2-sol",
    roadmapper: "openai/gpt-6.2-sol",
    releaser: "openai/gpt-6.2-sol",
    challenger: "anthropic/claude-opus-5-5",
  }
  return { t, s, done, review, progress, queued, blocked, waiting, held, html, viewedAt, models, idleAt, rel, phase, epic, milestone }
}

test("needs, board and agents match the fixture", () => {
  const fx = rich()
  const result = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models }) as any
  assert.equal(result.version, 1)
  assert.equal(result.now, fx.viewedAt.toISOString())

  assert.deepEqual(result.needs.items.map((item: { id: string }) => item.id), ["provider:openai", "runner:roadmapper", fx.waiting.id, fx.held.id])
  const guidance = result.needs.items[0]
  const waiting = result.needs.items[2]
  const held = result.needs.items[3]
  assert.equal(waiting.title, "Needs a person")
  assert.equal(waiting.kind, "task")
  assert.equal(waiting.decision, "please decide")
  assert.equal(waiting.summary, "please decide")
  assert.deepEqual(waiting.evidence, PASS)
  assert.deepEqual(waiting.submitter, { role: "builder", family: "openai" })
  assert.equal(waiting.reply, `Requeue with /requeue ${fx.waiting.id} "…" or openboard requeue ${fx.waiting.id}`)
  assert.ok([...waiting.reply].length <= BOUNDS.detail, waiting.reply)
  assert.deepEqual(waiting.commands, [`/requeue ${fx.waiting.id} "…"`, `openboard requeue ${fx.waiting.id}`])
  assert.equal(waiting.gate, false)
  assert.equal(waiting.requeueable, true)
  assert.equal(waiting.ageSeconds, Math.floor((fx.viewedAt.getTime() - Date.parse(waiting.sinceUtc)) / 1000))
  assert.ok(waiting.sinceUtc < held.sinceUtc)
  assert.equal(held.title, "Held work")
  assert.equal(held.decision, "blocked: needs a product decision")
  assert.equal(held.summary, null)
  assert.equal(held.gate, false)
  assert.equal(held.requeueable, true)
  assert.equal(held.reply, `Requeue with /requeue ${fx.held.id} "…" or openboard requeue ${fx.held.id}`)
  assert.deepEqual(held.commands, [`/requeue ${fx.held.id} "…"`, `openboard requeue ${fx.held.id}`])
  assert.ok([...held.reply].length <= BOUNDS.detail, held.reply)
  assert.equal(guidance.kind, "runner")
  assert.match(guidance.title, /^openai: credentials unknown; last failure quota at .+ \(roles roadmapper\); wait and retry$/)
  assert.equal(guidance.summary, guidance.title)
  assert.equal(guidance.decision, guidance.title)
  assert.deepEqual(guidance.commands, [])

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
  const lines = statusData(fx.t.board, viewsStatusFacts(fx.t.board, { now: fx.viewedAt, models: fx.models })).roles
  assert.equal(builder.state.kind, "waiting")
  assert.equal(builder.state.detail, lines.find((item) => item.role === "builder")!.line)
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
  assert.equal(agent("roadmapper").state.detail, lines.find((item) => item.role === "roadmapper")!.line)
  assert.equal(agent("roadmapper").state.until, "2026-12-10T18:00:00.000Z")
  assert.equal(fx.idleAt > builder.lastExit.ts, true)
})

test("rich board release, roadmap and failures are exact, including runner_refused", () => {
  const fx = rich()
  const release = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "release" }) as any
  assert.deepEqual(release.release.releases, [{
    id: fx.rel.id,
    title: "vNext",
    status: "open",
    phase: "queued",
    ships: [
      { id: fx.done.id, title: fx.t.board.get(fx.done.id).title, status: "done", phase: "done" },
      { id: fx.queued.id, title: "Queued work", status: "open", phase: "queued" },
    ],
    blockers: [{ id: fx.queued.id, why: "not done" }],
    checklist: [
      { step: "releaser.draft", state: "current" },
      { step: "releaser.check", state: "pending" },
      { step: "challenger.review", state: "pending" },
      { step: "human.approve", state: "pending" },
    ],
  }])
  const road = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "roadmap" }) as any
  assert.equal(road.roadmap.nodes.length, 1)
  const phase = road.roadmap.nodes[0]
  assert.equal(phase.id, fx.phase.id)
  assert.equal(phase.title, "Phase 1")
  assert.equal(phase.kind, "roadmap_phase")
  assert.equal(phase.percent, 0)
  assert.equal(phase.date, "non renseigné")
  assert.equal("priority" in phase, false)
  assert.equal(phase.children.length, 1)
  assert.equal(phase.children[0].id, fx.epic.id)
  assert.equal(phase.children[0].acceptance, "non renseigné")
  assert.equal("priority" in phase.children[0], false)
  assert.equal("acceptance" in phase.children[0].children[0], false)
  assert.equal(phase.children[0].title, "Epic A")
  assert.equal(phase.children[0].percent, 0)
  assert.equal(phase.children[0].children.length, 1)
  assert.equal(phase.children[0].children[0].id, fx.milestone.id)
  assert.equal(phase.children[0].children[0].title, "M1")
  assert.equal(phase.children[0].children[0].kind, "milestone")
  assert.equal(phase.children[0].children[0].percent, 100)
  assert.deepEqual(phase.children[0].children[0].counts, { open: 0, approved: 0, done: 1, held: 0, failed: 0 })
  const failures = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "failures" }) as any
  const refusedEvent = fx.t.board.events.find((event) => event.type === "runner_refused")!
  const refused = failures.failures.events.find((event: { causeKind: string }) => event.causeKind === "sandbox")
  assert.deepEqual(refused, {
    ts: refusedEvent.ts, role: "builder", causeKind: "sandbox", message: "sandbox unavailable", untrusted: true, record: null,
  })
  const stopped = fx.t.board.events.find((event) => event.type === "runner_stopped" && event.data.outcome === "failed")!
  const suspended = fx.t.board.events.find((event) => event.type === "runner_suspended")!
  assert.deepEqual(failures.failures.events.map((event: { ts: string }) => event.ts), [stopped.ts, suspended.ts, refusedEvent.ts])
  assert.equal(failures.failures.events[0].message, "provider said no")
  assert.equal(failures.failures.events[1].causeKind, "quota")
  assert.equal(failures.failures.events[1].message, "slow down")
})

test("runner_refused is its own failure row", () => {
  const t = tmpBoard(() => NOW)
  t.board.note("runner_refused", { role: "releaser", reason: "no sandbox", cause: { kind: "sandbox", message: "refused by policy" } })
  const result = viewsFromBoard(t.board, { now: NOW, view: "failures" }) as any
  assert.equal(result.failures.events.length, 1)
  assert.deepEqual(result.failures.events[0], {
    ts: t.board.events.at(-1)!.ts,
    role: "releaser",
    causeKind: "sandbox",
    message: "refused by policy",
    untrusted: true,
    record: null,
  })
})

test("agent lines match statusData for a person, the same family, and ready work", () => {
  const t = tmpBoard(() => NOW)
  const { s, task: waiting } = approvedSpecAndTask(t)
  const builder = { session: "s-b", model: "openai/gpt-6.2-sol", agent: "builder" }
  t.board.claim("builder", builder)
  t.board.submit(builder.session, waiting.id, { evidence: PASS, summary: "done" })
  const sameFamily = t.board.file({ kind: "task", title: "Same family", cites: [s.id] }, "planner")
  const builder2 = { session: "s-b2", model: "openai/gpt-6.2-sol", agent: "builder" }
  t.board.claim("builder", builder2)
  t.board.submit(builder2.session, sameFamily.id, { evidence: PASS, summary: "done" })
  const reviewer = { session: "s-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" }
  t.board.claim("reviewer", reviewer)
  t.board.requestApproval(reviewer.session, waiting.id, "please decide")
  const ready = t.board.file({ kind: "task", title: "Ready later", cites: [s.id] }, "planner")
  t.board.config.runner.triggers = [{ kind: "idea" }]
  const models = { builder: "openai/gpt-6.2-sol", reviewer: "openai/gpt-6.2-sol" }
  const opts = { now: NOW, models }
  const data = statusData(t.board, viewsStatusFacts(t.board, opts))
  const result = viewsFromBoard(t.board, opts) as any
  for (const role of data.roles) {
    const agent = result.agents.roles.find((item: { role: string }) => item.role === role.role)
    assert.equal(agent.state.detail, role.line, role.role)
  }
  const line = (role: string) => data.roles.find((item) => item.role === role)!.line
  assert.equal(line("planner"), `waiting: records need a person (${waiting.id})`)
  const planner = t.board.config.roles.planner!
  const writes = planner.writes
  planner.writes = writes.filter((kind) => kind !== "task")
  assert.equal(statusData(t.board, viewsStatusFacts(t.board, opts)).roles.find((item) => item.role === "planner")!.line, "waiting: no eligible records")
  planner.writes = writes
  assert.equal(line("reviewer"), "blocked: same family as the work (openai)")
  assert.equal(line("builder"), "waiting: 1 ready, not started automatically (no trigger matches)")
  assert.equal(ready.run.phase, "queued")
  const stopped = viewsFromBoard(t.board, { ...opts, stopFile: true }) as any
  const stoppedData = statusData(t.board, viewsStatusFacts(t.board, { ...opts, stopFile: true }))
  for (const role of stoppedData.roles) {
    assert.equal(role.line, "stopped: stop file")
    assert.equal(stopped.agents.roles.find((item: { role: string }) => item.role === role.role).state.detail, role.line)
    assert.equal(stopped.agents.roles.find((item: { role: string }) => item.role === role.role).state.kind, "stopped")
  }
})

test("fitJson does not mutate a 600kb evidence blob", () => {
  const t = tmpBoard(() => NOW)
  const note = "e".repeat(600_000)
  assert.ok(note.length >= 600_000)
  const evidence = { note }
  const record = fake("BIG", {
    run: { pos: 1, phase: "awaiting_approval", loops: 0, pending: { gate: false, summary: "decide" }, last: { role: "builder", family: "openai", session: "s", model: "openai/gpt", evidence } },
  })
  const input = { records: [record], history: () => undefined, events: [] as { ts: string; type: string; data: Record<string, unknown> }[], runner: t.board.runner, config: t.board.config }
  const before = structuredClone(input.records)
  const result = views(input, { now: NOW, view: "needs" }) as any
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= BOUNDS.jsonBytes)
  assert.equal(result.truncated, true)
  assert.deepEqual(input.records, before)
  assert.equal(evidence.note.length, 600_000)
  assert.equal(before[0]!.run.last!.evidence.note.length, 600_000)
})

test("jsonBytes counts UTF-8 bytes of multi-byte evidence", () => {
  const t = tmpBoard(() => NOW)
  const note = "é".repeat(150_000) + "你".repeat(150_000)
  assert.equal(note.length, 300_000)
  assert.ok(Buffer.byteLength(note) > BOUNDS.jsonBytes)
  assert.ok(note.length < BOUNDS.jsonBytes)
  const evidence = { note }
  const record = fake("BIG", {
    run: { pos: 1, phase: "awaiting_approval", loops: 0, pending: { gate: false, summary: "decide" }, last: { role: "builder", family: "openai", session: "s", model: "openai/gpt", evidence } },
  })
  const result = views({
    records: [record], history: () => undefined, events: [] as { ts: string; type: string; data: Record<string, unknown> }[], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "needs" }) as any
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= BOUNDS.jsonBytes)
  assert.equal(result.truncated, true)
  assert.equal(evidence.note, note)
})

test("record view includes the lease model and the last submission model", () => {
  const t = tmpBoard(() => NOW)
  const record = fake("T", {
    run: {
      pos: 0, phase: "leased", loops: 0,
      lease: { role: "builder", session: "s-1", model: "openai/gpt-6.2-sol", family: "openai", expiresAt: "2026-12-10T13:00:00.000Z" },
      last: { role: "reviewer", family: "anthropic", session: "s-0", model: "anthropic/claude-opus-5-5", summary: "shipped", commit: "abc" },
    },
  })
  const result = views({
    records: [record], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "record", id: "T" }) as any
  assert.equal(result.record.lease.model, "openai/gpt-6.2-sol")
  assert.equal(result.record.lease.role, "builder")
  assert.equal(result.record.last.model, "anthropic/claude-opus-5-5")
  assert.equal(result.record.last.summary, "shipped")
})

test("a human gate pending without summary keeps last.summary and an explicit decision", () => {
  const t = tmpBoard(() => NOW)
  const record = fake("G", {
    run: {
      pos: 1, phase: "awaiting_approval", loops: 0,
      pending: { gate: true },
      last: { role: "builder", family: "openai", session: "s", model: "openai/gpt", summary: "submitted work" },
    },
  })
  const item = (views({
    records: [record], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "needs" }) as any).needs.items[0]
  assert.equal(item.summary, "submitted work")
  assert.equal(item.decision, "approve or reject")
})

test("needs marks provider text untrusted", () => {
  const fx = rich()
  const result = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models }) as any
  assert.equal(result.needs.items.every((item: { untrusted: boolean }) => item.untrusted === true), true)
  const card = result.board.columns.flatMap((column: { cards: { untrusted?: boolean }[] }) => column.cards)
  assert.equal(card.every((item: { untrusted?: boolean }) => item.untrusted === true), true)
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
  assert.ok(Buffer.byteLength(JSON.stringify(capped)) <= BOUNDS.jsonBytes)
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
  assert.equal(road.roadmap.nodes[0].date, "non renseigné")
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
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= BOUNDS.jsonBytes)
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
    "  2026-12-10T11:30:00.000Z  Runner  runner_stopped  H-1  shipped",
  ].join("\n"))
  assert.equal(renderViews(views(input, { now: NOW, view: "record", id: "H-1" }), 200), [
    "H-1  Held title",
    "kind: task  status: open  phase: held  step: 1/2",
    "reason: pause",
    "Body text",
    "history:",
    "  2026-12-10T11:00:00.000Z held pause",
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
  assert.match(contract, /`usage_stopped` \(a journaled hard stop from `usage\.stop`, the same source as `views\.needs\.usageStop` and `observe\.ts` `waitingReason`\)/)
  assert.doesNotMatch(contract, /`usage_stopped` \(a `runner\.stop` file that starts with `usage`\)/)
  assert.match(contract, /sets that check to `warn`, never `fail`\. and `release` \(release pace from `release` records:/)
  assert.doesNotMatch(contract, /never `fail` and `release`/)
  assert.match(contract, /`mostlyRole` \(the busiest role among agent roles only, so `owner` is left out/)
  assert.doesNotMatch(contract, /`mostlyRole` \(the same role as `mostActiveRole`\)/)
  assert.match(contract, /`events` is set to the folded count only when the row has tools and `eventCount` is greater than 1/)
  assert.doesNotMatch(contract, /`events` is the folded count and is omitted when that count is 1/)
})

test("actorOf labels owner via, runner_*, system events and by/lease/last roles", () => {
  assert.equal(actorOf("filed", { by: { role: "owner" }, via: "web" }), "You (web)")
  assert.equal(actorOf("approved", { by: { role: "owner" }, via: "cli" }), "You (cli)")
  assert.equal(actorOf("requeued", { by: { role: "owner" } }), "You")
  assert.equal(actorOf("filed", { actor: "owner", via: "web" }), "You (web)")
  assert.equal(actorOf("filed", { actor: { role: "owner" }, via: "cli" }), "You (cli)")
  assert.equal(actorOf("filed", { actor: "owner" }), "You")
  assert.equal(actorOf("claimed", { lease: { role: "builder" } }), "builder")
  assert.equal(actorOf("submitted", { last: { role: "reviewer" } }), "reviewer")
  assert.equal(actorOf("runner_stopped", { role: "builder" }), "Runner")
  assert.equal(actorOf("inbox_applied", { by: { role: "owner" }, via: "cli" }), "System")
  assert.equal(actorOf("server_started", {}), "System")
  assert.equal(actorOf("filed", { id: "T-1", title: "Hello" }), "System")
})

test("historyActorOf shares record-history by/lease/last rules with activity", () => {
  assert.deepEqual(historyActorOf("filed", { by: { role: "owner", via: "cli" } }, undefined), { role: "owner" })
  assert.deepEqual(
    historyActorOf("claimed", { lease: { role: "builder", model: "m", family: "f" } }, undefined),
    { role: "builder", model: "m", family: "f" },
  )
  assert.deepEqual(historyActorOf("held", { id: "T-1" }, { role: "builder" }), { role: "builder" })
  assert.deepEqual(
    historyActorOf("advanced", { last: { role: "builder", summary: "done" } }, { role: "reviewer" }),
    { role: "builder" },
  )
  assert.deepEqual(historyActorOf("advanced", { id: "T-1" }, { role: "reviewer" }), { role: "reviewer" })
  assert.deepEqual(historyActorOf("released", { id: "T-1" }, { role: "builder" }), { role: "builder" })
  assert.deepEqual(historyActorOf("requeued", { id: "T-1" }, { role: "builder" }), { role: "owner" })
  assert.equal(historyActorOf("server_started", {}, undefined), undefined)
  assert.equal(actorOf("held", { id: "T-1" }, { role: "builder" }), "builder")
  const viewsSrc = readFileSync(new URL("../src/views.ts", import.meta.url), "utf8")
  assert.match(viewsSrc, /historyActorOf\(/)
  assert.doesNotMatch(viewsSrc, /leases\.set\([^,]+,\s*role\)/)
})

test("activity role=owner matches owner-authored You rows", () => {
  const t = tmpBoard(() => NOW)
  const events = [
    { ts: "2026-12-10T12:00:00.000Z", type: "filed", data: { id: "T-1", title: "Hello", by: { role: "owner" }, via: "web" } },
    { ts: "2026-12-10T12:01:00.000Z", type: "approved", data: { id: "T-1", by: { role: "owner" }, via: "cli" } },
    { ts: "2026-12-10T12:02:00.000Z", type: "claimed", data: { id: "T-1", lease: { role: "builder", session: "s1", model: "m", family: "f" } } },
    { ts: "2026-12-10T12:03:00.000Z", type: "requeued", data: { id: "T-1", via: "cli" } },
  ]
  const owner = views({
    records: [],
    history: () => undefined,
    events,
    runner: t.board.runner,
    config: t.board.config,
  }, { now: NOW, view: "activity", role: "owner" }) as { activity: { events: { verb: string; actor: string; record: string | null }[] } }
  const verbs = owner.activity.events.map((row) => row.verb)
  assert.deepEqual(verbs, ["filed", "approved", "requeued"])
  assert.equal(owner.activity.events[0]!.actor, "You (web)")
  assert.equal(owner.activity.events[1]!.actor, "You (cli)")
  assert.equal(owner.activity.events[2]!.actor, "You (cli)")
  const builders = views({
    records: [],
    history: () => undefined,
    events,
    runner: t.board.runner,
    config: t.board.config,
  }, { now: NOW, view: "activity", role: "builder" }) as { activity: { events: { verb: string; actor: string }[] } }
  assert.deepEqual(builders.activity.events.map((row) => row.verb), ["claimed"])
})

test("activity id filter uses emitted record including result.id", () => {
  const t = tmpBoard(() => NOW)
  const events = [
    { ts: "2026-12-10T12:00:00.000Z", type: "filed", data: { id: "T-1", title: "Hello", by: { role: "owner" }, via: "cli" } },
    { ts: "2026-12-10T12:01:00.000Z", type: "inbox_applied", data: { item: "i1", action: "file", result: { id: "T-1" }, by: { role: "owner" }, via: "cli" } },
    { ts: "2026-12-10T12:02:00.000Z", type: "inbox_applied", data: { item: "i2", action: "file", result: { id: "T-2" }, by: { role: "owner" }, via: "cli" } },
    { ts: "2026-12-10T12:03:00.000Z", type: "filed", data: { id: "T-2", title: "Other", by: { role: "owner" }, via: "cli" } },
  ]
  const filtered = views({
    records: [fake("T-1", { title: "Hello" }), fake("T-2", { title: "Other" })],
    history: () => undefined,
    events,
    runner: t.board.runner,
    config: t.board.config,
  }, { now: NOW, view: "activity", id: "T-1" }) as { activity: { events: { verb: string; record: string | null; title?: string }[] } }
  assert.deepEqual(filtered.activity.events.map((row) => [row.verb, row.record]), [
    ["filed", "T-1"],
    ["inbox_applied", "T-1"],
  ])
  assert.equal(filtered.activity.events[1]!.title, "Hello")
})

test("activity attributes claimed, advanced, submitted and held to the lease role", () => {
  const lease = { role: "builder", session: "s1", agent: "builder", model: "m", family: "f", expiresAt: "2099-01-01T00:00:00.000Z" }
  const events = [
    { ts: "2026-12-10T12:00:00.000Z", type: "filed", data: { id: "T-1", title: "Hello", by: { role: "owner" }, via: "cli" } },
    { ts: "2026-12-10T12:01:00.000Z", type: "claimed", data: { id: "T-1", lease } },
    { ts: "2026-12-10T12:02:00.000Z", type: "advanced", data: { id: "T-1", pos: 1, phase: "queued", last: { role: "builder", session: "s1", model: "m", family: "f", summary: "done" } } },
    { ts: "2026-12-10T12:03:00.000Z", type: "claimed", data: { id: "T-1", lease: { ...lease, role: "reviewer", session: "s2" } } },
    { ts: "2026-12-10T12:04:00.000Z", type: "advanced", data: { id: "T-1", pos: 2, phase: "done", status: "done" } },
    { ts: "2026-12-10T12:05:00.000Z", type: "claimed", data: { id: "T-2", lease } },
    { ts: "2026-12-10T12:06:00.000Z", type: "held", data: { id: "T-2", phase: "held", reason: "blocked: wait" } },
  ]
  const t = tmpBoard(() => NOW)
  const result = views({
    records: [],
    history: () => undefined,
    events,
    runner: t.board.runner,
    config: t.board.config,
  }, { now: NOW, view: "activity" }) as { activity: { events: { verb: string; actor: string; record: string | null }[] } }
  const rows = result.activity.events
  assert.equal(rows.find((row) => row.verb === "claimed" && row.record === "T-1" && row.actor === "builder")?.actor, "builder")
  assert.equal(rows.find((row) => row.verb === "advanced" && row.record === "T-1" && row.actor === "builder")?.actor, "builder")
  assert.equal(rows.find((row) => row.verb === "advanced" && row.record === "T-1" && row.actor === "reviewer")?.actor, "reviewer")
  assert.equal(rows.find((row) => row.verb === "held" && row.record === "T-2")?.actor, "builder")
  const agents = rows.filter((row) => row.actor === "builder" || row.actor === "reviewer")
  assert.equal(agents.length >= 4, true)
  const narrow = views({
    records: [],
    history: () => undefined,
    events,
    runner: t.board.runner,
    config: t.board.config,
  }, { now: NOW, view: "activity", n: 2 }) as { activity: { events: { verb: string; actor: string }[]; truncated?: boolean } }
  assert.equal(narrow.activity.truncated, true)
  assert.equal(narrow.activity.events.length, 2)
  assert.equal(narrow.activity.events[0]!.actor, "builder")
  assert.equal(narrow.activity.events[0]!.verb, "claimed")
  assert.equal(narrow.activity.events[1]!.actor, "builder")
  assert.equal(narrow.activity.events[1]!.verb, "held")
})

test("activity detail names a recovered config reload", () => {
  const t = tmpBoard(() => NOW)
  const events = [
    { ts: "2026-12-10T12:00:00.000Z", type: "config_reloaded", data: { changed: [], recovered: true } },
    { ts: "2026-12-10T12:01:00.000Z", type: "config_reloaded", data: { changed: ["roles", "workflows"] } },
  ]
  const result = views({
    records: [],
    history: () => ({ created: events[0]!.ts, updated: events[1]!.ts, entries: [] }),
    events, runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "activity" }) as { activity: { events: { actor: string; verb: string; detail: string; untrusted?: boolean }[] } }
  assert.equal(result.activity.events[0]!.actor, "System")
  assert.equal(result.activity.events[0]!.verb, "config_reloaded")
  assert.equal(result.activity.events[0]!.detail, "config reloaded: recovered (no changes)")
  assert.equal(result.activity.events[0]!.untrusted, undefined)
  assert.equal(result.activity.events[1]!.detail, "config reloaded: roles, workflows")
  assert.equal(result.activity.events[1]!.untrusted, undefined)
})

test("activity details keep a whole emoji at the 120-unit cutoff", () => {
  const t = tmpBoard(() => NOW)
  const detail = `${"a".repeat(119)}😀z`
  const events = [
    { ts: "2026-12-10T12:00:00.000Z", type: "runner_stopped", data: { role: "builder", outcome: "failed", reason: detail } },
  ]
  const result = views({
    records: [], history: () => null, events, runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "activity" }) as { activity: { events: { detail: string }[] } }
  const shown = result.activity.events[0]!.detail
  assert.equal(shown.isWellFormed(), true)
  assert.equal(shown.includes("😀"), false)
  assert.equal(shown, "a".repeat(119))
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
    ts: "2026-12-10T12:02:00.000Z", actor: "Runner", verb: "runner_suspended", record: null, domain: null, detail: "3 failures", untrusted: true,
  })
  const all = views({
    records: [failed],
    history: () => ({ created: events[0]!.ts, updated: events[1]!.ts, entries: [{ seq: 2, ts: events[1]!.ts, event: "failed", reason: "loop_exhausted: clause" }] }),
    events, runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "activity" }) as any
  assert.equal(all.activity.events[0].actor, "System")
  assert.equal(all.activity.events[0].record, "T-1")
  assert.equal(all.activity.events[0].title, "Hello")
  assert.equal(all.activity.events[0].detail, "Hello")
  assert.equal(all.activity.events[1].actor, "Runner")
  assert.equal(all.activity.events[1].detail, reason.slice(0, 120))
  assert.equal(all.activity.events[1].untrusted, true)
  assert.equal(all.activity.events[0].untrusted, true)
  assert.equal(all.activity.truncated, undefined)
  assert.equal(all.activity.detailTruncated, true)
  assert.equal(all.truncated, undefined)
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
  assert.deepEqual(record.record.neighbors, [])
})

test("a record view names each linked card", () => {
  const t = tmpBoard(() => NOW)
  const spec = t.board.file({ kind: "spec_row", title: "Add shout" }, "planner")
  t.board.claim("planner", { session: "s", model: "openai/gpt", agent: "planner" }, spec.id)
  t.board.submit("s", spec.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "r", model: "anthropic/claude", agent: "reviewer" }, spec.id)
  t.board.verify("r", spec.id, { verdict: "accept" })
  t.board.decide(spec.id, "approve")
  const task = t.board.file({ kind: "task", title: "Do it", cites: [spec.id] }, "planner")
  const view = viewsFromBoard(t.board, { now: NOW, view: "record", id: task.id }) as { record: { neighbors: { id: string; title?: string; status?: string }[] } }
  assert.equal(view.record.neighbors[0]?.id, spec.id)
  assert.equal(view.record.neighbors[0]?.title, "Add shout")
  assert.equal(view.record.neighbors[0]?.status, "approved")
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

test("viewsFromBoard and readonly status do not expire a lease", () => {
  let now = new Date("2026-12-10T12:00:00.000Z")
  const t = tmpBoard(() => now)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  now = new Date("2026-12-10T20:00:00.000Z")
  t.board.config.runner.triggers = [{ kind: "idea" }]
  const before = readFileSync(t.logPath)
  const hash = createHash("sha256").update(before).digest("hex")
  const events = t.board.events.length
  viewsFromBoard(t.board, { now, models: { builder: "openai/gpt-6.2-sol" } })
  statusData(t.board, viewsStatusFacts(t.board, { now, models: { builder: "openai/gpt-6.2-sol" } }))
  assert.equal(t.board.get(task.id).run.phase, "leased")
  assert.equal(t.board.events.some((event) => event.type === "lease_expired"), false)
  assert.equal(t.board.events.length, events)
  const after = readFileSync(t.logPath)
  assert.equal(after.length, before.length)
  assert.equal(createHash("sha256").update(after).digest("hex"), hash)
})

test("view and status RPC answer and do not write the journal", async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const { Board } = await import("../src/store.ts")
  const { loadConfig } = await import("../src/config.ts")
  const boot = async (lock: boolean) => {
    const p = tmpProject()
    assert.equal(p.cli(["init", p.dir]).code, 0)
    const config = loadConfig(join(p.dir, ".board"))
    const seeded = lock ? Board.open(p.log, config) : Board.open(p.log, config, () => new Date("2020-01-01T00:00:00.000Z"))
    seeded.note("runner_stopped", { role: "builder", outcome: "advanced", reason: "shipped" })
    seeded.note("runner_refused", { role: "builder", reason: "no sandbox", cause: { kind: "sandbox", message: "no sandbox" } })
    if (!lock) {
      const { task } = approvedSpecAndTask({ board: seeded } as ReturnType<typeof tmpBoard>)
      seeded.claim("builder", A)
      assert.equal(seeded.get(task.id).run.phase, "leased")
    }
    seeded.close()
    if (!lock) writeFileSync(join(p.dir, ".board", "config.yaml"), readFileSync(join(p.dir, ".board", "config.yaml"), "utf8")
      .replace(/enabled:\s*true/, "enabled: false")
      .replace(
        /require_configured_model: true\n/,
        "require_configured_model: true\n  triggers:\n    - kind: idea\n",
      ))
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
      assert.equal((BoardRpc.methods.view.input.properties as { type?: { type: string } }).type?.type, "string")
      const viewed = await rpc.get("view")!({}) as { version?: number; now?: string; error?: string; agents?: { roles: { role: string; model: string; family: string; state: { detail: string } }[] } }
      const opened = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
      opened.sweep()
      try {
        const models: Record<string, string> = {}
        for (const role of Object.keys(opened.config.roles)) models[role] = role === "builder" ? "openai/gpt-6.2-sol" : "openai/other"
        const expected = JSON.parse(JSON.stringify(viewsFromBoard(opened, { now: new Date(viewed.now!), models })))
        assert.deepEqual(viewed, expected)
      } finally { opened.close() }
      const afterView = readFileSync(p.log)
      assert.equal(afterView.length, before.length)
      assert.equal(createHash("sha256").update(afterView).digest("hex"), hash)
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
      writeFileSync(join(p.dir, ".board", "runner.stop"), "")
      const stopped = await rpc.get("view")!({ view: "agents" }) as { agents?: { roles: { role: string; state: { kind: string; detail: string } }[] } }
      assert.equal(stopped.agents?.roles.find((role) => role.role === "primary")?.state.kind, "interactive")
      assert.equal(stopped.agents?.roles.filter((role) => role.role !== "primary").every((role) => role.state.kind === "stopped" && role.state.detail === "stopped: stop file"), true)
      const activity = await rpc.get("view")!({ view: "activity", type: "runner_refused" }) as { now?: string; activity?: { events: { verb: string }[] } }
      const again = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
      again.sweep()
      try {
        const models: Record<string, string> = {}
        for (const role of Object.keys(again.config.roles)) models[role] = role === "builder" ? "openai/gpt-6.2-sol" : "openai/other"
        const expected = JSON.parse(JSON.stringify(viewsFromBoard(again, { now: new Date(activity.now!), models, view: "activity", type: "runner_refused", stopFile: true })))
        assert.deepEqual(activity, expected)
      } finally { again.close() }
      assert.equal(activity.activity?.events.length, 1)
      assert.equal(activity.activity?.events[0]?.verb, "runner_refused")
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
      assert.equal(builder.model, "xai/grok-4.7")
      assert.equal(builder.family, "xai")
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
    writeFileSync(join(p.dir, ".board", "runner.stop"), "")
    const stopped = p.cli(["board", "agents", "--json"])
    assert.equal(stopped.code, 0, stopped.out)
    const stoppedJson = JSON.parse(stopped.out)
    assert.equal(stoppedJson.agents.roles.every((role: { role: string; state: { detail: string } }) => role.state.detail === (role.role === "primary" ? "Primary · chat" : "stopped: stop file")), true)
    const status = p.cli(["status"])
    assert.match(status.out, /builder: stopped: stop file/)
  } finally {
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("failures.records is capped at the documented bound", () => {
  const t = tmpBoard(() => NOW)
  const records = Array.from({ length: 100 }, (_, i) => fake(`F-${String(i).padStart(3, "0")}`, {
    status: "failed", seq: i + 1, run: { pos: 0, phase: "failed", loops: 1, reason: "no" },
  }))
  const result = views({
    records, history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "failures" }) as any
  assert.equal(result.failures.records.length, BOUNDS.failures)
  assert.equal(result.failures.records[0].id, "F-000")
  assert.equal(result.failures.records[BOUNDS.failures - 1].id, `F-${String(BOUNDS.failures - 1).padStart(3, "0")}`)
  assert.equal(result.failures.truncated, true)
  assert.equal(result.truncated, true)
})

test("a saturated failures view caps events and failed records", () => {
  const t = tmpBoard(() => NOW)
  const records = Array.from({ length: 25 }, (_, i) => fake(`S-${String(i).padStart(2, "0")}`, {
    status: "failed", seq: i + 1, run: { pos: 0, phase: "failed", loops: 1 },
  }))
  const events = Array.from({ length: 25 }, (_, i) => ({
    ts: `2026-12-10T11:${String(i).padStart(2, "0")}:00.000Z`,
    type: "runner_stopped",
    data: { role: "builder", outcome: "failed", cause: { kind: "provider_error", message: "no" } },
  }))
  const result = views({
    records, history: () => undefined, events, runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "failures" }) as any
  assert.equal(result.failures.events.length, BOUNDS.failures)
  assert.equal(result.failures.records.length, BOUNDS.failures)
  assert.equal(result.failures.truncated, true)
  assert.equal(result.truncated, true)
})

test("mutating a views result does not change board state under the JSON bound", () => {
  const t = tmpBoard(() => NOW)
  const evidence = { note: "keep", nested: { n: 1 } }
  const entry = { seq: 1, ts: "2026-12-10T11:00:00.000Z", event: "rejected", reason: "no", evidence: { blob: "x" } }
  const record = fake("T", {
    run: {
      pos: 1, phase: "awaiting_approval", loops: 0,
      pending: { gate: false, summary: "decide" },
      last: { role: "builder", family: "openai", session: "s", model: "openai/gpt", evidence },
    },
  })
  const history = { created: "2026-12-10T11:00:00.000Z", updated: "2026-12-10T11:00:00.000Z", entries: [entry] }
  const input = { records: [record], history: () => history, events: [] as { ts: string; type: string; data: Record<string, unknown> }[], runner: t.board.runner, config: t.board.config }
  const needs = views(input, { now: NOW, view: "needs" }) as any
  assert.ok(Buffer.byteLength(JSON.stringify(needs)) <= BOUNDS.jsonBytes)
  assert.equal(needs.truncated, undefined)
  needs.needs.items[0].evidence.note = "changed"
  needs.needs.items[0].evidence.nested.n = 9
  assert.equal(evidence.note, "keep")
  assert.equal(evidence.nested.n, 1)
  const detail = views(input, { now: NOW, view: "record", id: "T" }) as any
  assert.ok(Buffer.byteLength(JSON.stringify(detail)) <= BOUNDS.jsonBytes)
  assert.equal(detail.truncated, undefined)
  detail.record.history[0].reason = "changed"
  detail.record.history[0].evidence.blob = "y"
  detail.record.last.evidence.note = "z"
  assert.equal(entry.reason, "no")
  assert.equal((entry.evidence as { blob: string }).blob, "x")
  assert.equal(evidence.note, "keep")
})

test("renderViews replaces LF, TAB and ESC in a title, a detail and a message", () => {
  const t = tmpBoard(() => NOW)
  const dirty = "Good\n\t\u001b[31mboard failed"
  const clean = "Good\uFFFD\uFFFD\uFFFDboard failed"
  const title = renderViews(views({
    records: [fake("H", { title: dirty, seq: 1 })],
    history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "board" }), 200)
  assert.equal(title, [
    "board task",
    "  Queued",
    `    H  1/2  builder  ${clean}`,
    "  In progress",
    "    (none)",
    "  In review",
    "    (none)",
    "  Needs you",
    "    (none)",
    "  Done",
    "    (none)",
    "  Held",
    "    (none)",
    "  Failed",
    "    (none)",
  ].join("\n"))
  const detail = renderViews(views({
    records: [], history: () => undefined,
    events: [{ ts: "2026-12-10T11:30:00.000Z", type: "runner_stopped", data: { role: "builder", outcome: "advanced", reason: dirty } }],
    runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "activity" }), 200)
  assert.equal(detail, [
    "activity",
    `  2026-12-10T11:30:00.000Z  Runner  runner_stopped  -  ${clean}`,
  ].join("\n"))
  const message = renderViews(views({
    records: [], history: () => undefined,
    events: [{ ts: "2026-12-10T11:30:00.000Z", type: "runner_stopped", data: { role: "builder", outcome: "failed", cause: { kind: "provider_error", message: dirty } } }],
    runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "failures" }), 200)
  assert.equal(message, [
    "failures",
    `  2026-12-10T11:30:00.000Z  builder  provider_error  -  ${clean}`,
  ].join("\n"))
  const extra = "A\u007f\u0085B"
  const marked = renderViews(views({
    records: [fake("H", { title: extra, seq: 1 })],
    history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "board" }), 200)
  assert.match(marked, /A\uFFFD\uFFFDB/)
})

test("board record text shows step, cites, lease, pending, verdict, reason and at most 20 history lines", () => {
  const t = tmpBoard(() => NOW)
  const entries = Array.from({ length: 21 }, (_, i) => ({
    seq: i + 1,
    ts: `2026-12-10T11:${String(i).padStart(2, "0")}:00.000Z`,
    event: i === 20 ? "rejected" : "submitted",
    by: { role: "reviewer" },
    reason: "nope",
  }))
  const record = fake("R-1", {
    title: "Detail", body: "Body", cites: ["S-1"], seq: 1,
    run: {
      pos: 0, phase: "leased", loops: 0, reason: "because",
      pending: { gate: true, summary: "please decide" },
      lease: { role: "builder", session: "s-1", model: "openai/gpt", family: "openai", expiresAt: "2026-12-10T13:00:00.000Z" },
    },
  })
  const text = renderViews(views({
    records: [record],
    history: () => ({ created: entries[0]!.ts, updated: entries[20]!.ts, entries }),
    events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "record", id: "R-1" }), 200)
  const history = entries.slice(1).map((entry) => `  ${entry.ts} ${entry.event === "rejected" ? "verify" : "submit"} reviewer nope`)
  assert.equal(text, [
    "R-1  Detail",
    "kind: task  status: open  phase: leased  step: 1/2",
    "cites: S-1",
    "lease: builder s-1 until 2026-12-10T13:00:00.000Z",
    "reason: because",
    "pending: please decide",
    "last verdict: reject by reviewer — nope",
    "Body",
    "history:",
    "  …",
    ...history,
  ].join("\n"))
})

test("a queued card shows recorded worktree or submitted commit without git", () => {
  const t = tmpBoard(() => NOW)
  const tree = fake("T-1", { title: "Queued with tree", seq: 1 })
  const committed = fake("T-2", {
    title: "Queued with commit", seq: 2,
    run: {
      pos: 0, phase: "queued", loops: 0,
      last: { session: "s", role: "builder", model: "openai/gpt-6.2-sol", family: "openai", commit: "abcdef1234567890", summary: "did it" },
    },
  })
  const empty = fake("T-3", { title: "Plain queued", seq: 3 })
  const runner = {
    ...t.board.runner,
    worktrees: {
      "T-1": { path: "/tmp/proj.worktrees/T-1", branch: "board/T-1-slug", base: "main", head: "deadbeef" },
    },
  }
  const result = views({
    records: [tree, committed, empty], history: () => undefined, events: [], runner, config: t.board.config,
  }, { now: NOW, view: "board" }) as any
  const cards = result.board.columns.find((column: { id: string }) => column.id === "queued").cards
  assert.deepEqual(cards.map((card: { id: string }) => card.id), ["T-1", "T-2", "T-3"])
  assert.deepEqual(cards[0].work, { branch: "board/T-1-slug", worktree: "/tmp/proj.worktrees/T-1", commit: null })
  assert.deepEqual(cards[1].work, { branch: null, worktree: null, commit: "abcdef1" })
  assert.equal(cards[2].work, null)
  const text = renderViews(result, 200)
  assert.match(text, /T-1  1\/2  builder  Queued with tree  work: board\/T-1-slug/)
  assert.match(text, /T-2  1\/2  builder  Queued with commit  work: commit abcdef1/)
  assert.match(text, /T-3  1\/2  builder  Plain queued\n/)
})

test("renderViews replaces control characters and terminal escapes", () => {
  const t = tmpBoard(() => NOW)
  const title = "Go\u001b[31m\rStop"
  const dirty = fake("H", { title, seq: 1 })
  const shown = renderViews(views({
    records: [dirty], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "board" }), 200)
  assert.equal(shown, [
    "board task",
    "  Queued",
    "    H  1/2  builder  Go\uFFFD\uFFFDStop",
    "  In progress",
    "    (none)",
    "  In review",
    "    (none)",
    "  Needs you",
    "    (none)",
    "  Done",
    "    (none)",
    "  Held",
    "    (none)",
    "  Failed",
    "    (none)",
  ].join("\n"))
})

test("shared render of the rich board fits 60, 80 and 120", () => {
  const fx = rich()
  const names = ["needs", "board", "agents", "failures", "roadmap", "release", "activity", "record"] as const
  for (const width of [60, 80, 120]) {
    for (const view of names) {
      const json = viewsFromBoard(fx.t.board, {
        now: fx.viewedAt, models: fx.models, view, id: view === "record" ? fx.waiting.id : undefined,
      })
      const text = sharedRender(json, width)
      assert.equal(text, renderViews(json, width))
      for (const row of text.split("\n")) assert.ok([...row].length <= width, `${view} ${width} ${row}`)
    }
  }
  const needs = sharedRender(viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "needs" }), 120)
  assert.match(needs, new RegExp(`  ${fx.waiting.id}  task  \\d+s  Needs a person`))
  assert.match(needs, new RegExp(`  ${fx.held.id}  task  \\d+s  Held work`))
  assert.match(needs, /provider:openai  runner  \d+s  openai: credentials unknown; last failure quota at .+ \(roles roadmapper\); wait a…/)
  const board = sharedRender(viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "board" }), 120)
  assert.match(board, /Queued/)
  assert.match(board, /Needs you/)
  assert.match(board, new RegExp(fx.queued.id))
  const failures = sharedRender(viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "failures" }), 120)
  assert.match(failures, /provider said no/)
  assert.match(failures, /sandbox unavailable/)
  const road = sharedRender(viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "roadmap" }), 120)
  assert.match(road, /Phase 1/)
  assert.match(road, /Epic A/)
  assert.match(road, /M1/)
  const release = sharedRender(viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "release" }), 120)
  assert.match(release, /vNext/)
  assert.match(release, /blockers 1/)
})

test("shared render of an empty board is exact", () => {
  const t = tmpBoard(() => NOW)
  const empty = views({
    records: [], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "board" })
  const text = sharedRender(empty, 80)
  assert.equal(text, [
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
    "    (none)",
    "  Failed",
    "    (none)",
  ].join("\n"))
  assert.equal(empty.truncated, undefined)
})

test("record.decisionFile follows decision_recorded and decision_file_failed", () => {
  const t = tmpBoard(() => NOW)
  const record = fake("D-1", { kind: "decision", title: "Ship" })
  const input = {
    records: [record],
    history: () => undefined,
    runner: t.board.runner,
    config: t.board.config,
  }
  const none = views({ ...input, events: [] }, { now: NOW, view: "record", id: "D-1" }) as { record: { decisionFile?: unknown } }
  assert.equal(none.record.decisionFile, undefined)
  const committed = views({
    ...input,
    events: [{ ts: "2026-12-10T12:00:00.000Z", type: "decision_recorded", data: { id: "D-1", path: "decisions/D-1-ship.md", commit: "abcdef123456" } }],
  }, { now: NOW, view: "record", id: "D-1" }) as { record: { decisionFile?: unknown } }
  assert.deepEqual(committed.record.decisionFile, { state: "committed", path: "decisions/D-1-ship.md", commit: "abcdef123456" })
  const failed = views({
    ...input,
    events: [
      { ts: "2026-12-10T12:00:00.000Z", type: "decision_recorded", data: { id: "D-1", path: "decisions/D-1-ship.md", commit: "abcdef123456" } },
      { ts: "2026-12-10T12:01:00.000Z", type: "decision_file_failed", data: { id: "D-1", path: "decisions/D-1-ship.md", reason: "merge in progress" } },
    ],
  }, { now: NOW, view: "record", id: "D-1" }) as { record: { decisionFile?: unknown } }
  assert.deepEqual(failed.record.decisionFile, { state: "failed", path: "decisions/D-1-ship.md", reason: "merge in progress" })
  const other = views({
    ...input,
    events: [{ ts: "2026-12-10T12:00:00.000Z", type: "decision_recorded", data: { id: "D-2", path: "decisions/D-2.md", commit: "fff" } }],
  }, { now: NOW, view: "record", id: "D-1" }) as { record: { decisionFile?: unknown } }
  assert.equal(other.record.decisionFile, undefined)
})

test("shared render neutralizes a hostile title and marks a cut", () => {
  const t = tmpBoard(() => NOW)
  const hostile = "\u001b[31m<script>alert(1)</script>\n\t" + "Y".repeat(300)
  const json = views({
    records: [fake("HX", { title: hostile, seq: 1 })],
    history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "board" })
  for (const width of [60, 80, 120]) {
    const text = sharedRender(json, width)
    assert.equal(text.includes("\u001b"), false)
    assert.equal(text.includes("\n\t"), false)
    assert.match(text, /<script>alert\(1\)<\/script>/)
    assert.equal(text.split("\n").some((row) => row.endsWith("…") && [...row].length === width), true)
    for (const row of text.split("\n")) assert.ok([...row].length <= width, row)
  }
  const cut = {
    truncated: true,
    board: {
      kind: "task",
      truncated: true,
      columns: [{
        id: "queued",
        truncated: true,
        cards: [{ id: "T-1", title: "Cut", step: "1/2", role: "builder", tags: [], blocked: null, lease: null }],
      }],
    },
  }
  const marked = sharedRender(cut, 80)
  assert.equal(marked, [
    "board task (truncated)",
    "  Queued (truncated)",
    "    T-1  1/2  builder  Cut",
    "(truncated)",
  ].join("\n"))
  assert.equal(cut.truncated, true)
  assert.equal(cut.board.truncated, true)
})

test("a session left open before a restart is not shown as running", () => {
  const t = tmpBoard(() => NOW)
  t.board.note("runner_started", { role: "planner", session: "ses-old", agent: "planner" })
  t.board.note("server_started", { pid: 1, runner: "on", why: "test" })
  t.board.note("runner_started", { role: "reviewer", session: "ses-new", agent: "reviewer" })
  const lines = Object.fromEntries(statusData(t.board, viewsStatusFacts(t.board, { now: NOW })).roles.map((role) => [role.role, role.line]))
  assert.doesNotMatch(lines.planner!, /running/)
  assert.match(lines.reviewer!, /running \(session ses-new/)
})
