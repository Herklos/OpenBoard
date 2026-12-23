import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, rmSync } from "node:fs"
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
const gpt = "openai/gpt-6.2-sol", opus = "anthropic/claude-opus-5-5"
const sess = (agent: string, n: string, model: string) => ({ session: `s-${n}`, model, agent })

function fake(id: string, extra: Partial<BoardRecord> = {}): BoardRecord {
  return {
    id, kind: "task", title: id, body: "", status: "open", workflow: "coding-task",
    flow: [{ step: "builder.implement" }, { step: "reviewer.verify" }],
    cites: [], links: [], tags: [], fields: {}, seq: 1,
    run: { pos: 0, phase: "queued", loops: 0 },
    ...extra, run: { pos: 0, phase: "queued", loops: 0, ...extra.run },
  }
}

function rich() {
  const start = Date.parse("2026-12-10T12:00:00.000Z")
  let tick = 0
  const t = tmpBoard(() => new Date(start + tick * 1000))
  const advance = (seconds = 30) => { tick += seconds }
  const { s, task: done } = approvedSpecAndTask(t)
  advance(); t.board.claim("builder", A)
  t.board.submit(A.session, done.id, { evidence: PASS, summary: "implemented", commit: "abc123" })
  advance(); t.board.claim("reviewer", B); t.board.verify(B.session, done.id, { verdict: "accept" })
  advance()
  const review = t.board.file({ kind: "task", title: "In review", cites: [s.id] }, "planner")
  t.board.claim("builder", sess("builder", "build-2", gpt))
  t.board.submit("s-build-2", review.id, { evidence: PASS, summary: "ready for review" })
  t.board.claim("reviewer", sess("reviewer", "rev-2", opus))
  advance()
  const progress = t.board.file({ kind: "task", title: "In progress", cites: [s.id] }, "planner")
  t.board.claim("builder", sess("builder", "build-3", gpt))
  advance()
  const waiting = t.board.file({ kind: "task", title: "Needs a person", cites: [s.id] }, "planner")
  t.board.claim("builder", sess("builder", "build-4", gpt))
  t.board.submit("s-build-4", waiting.id, { evidence: PASS, summary: "submitted summary" })
  t.board.claim("reviewer", sess("reviewer", "rev-3", opus))
  t.board.requestApproval("s-rev-3", waiting.id, "please decide")
  advance()
  const held = t.board.file({ kind: "task", title: "Held work", cites: [s.id] }, "planner")
  t.board.claim("builder", sess("builder", "build-5", gpt))
  t.board.submit("s-build-5", held.id, { evidence: PASS, summary: "hold me" })
  t.board.claim("reviewer", sess("reviewer", "rev-4", opus))
  t.board.verify("s-rev-4", held.id, { verdict: "blocked", reason: "needs a product decision" })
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
  t.board.note("runner_suspended", { role: "roadmapper", failures: 3, until: "2026-12-10T18:00:00.000Z", level: 1, reason: "3 failures", cause: { kind: "quota", message: "slow down" } })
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
  const models = { planner: opus, builder: gpt, roadmapper: gpt, releaser: gpt, challenger: opus }
  return { t, done, review, progress, queued, blocked, waiting, held, html, viewedAt, models, idleAt, phase }
}

test("needs, board, agents, release, roadmap and failures match the fixture including runner_refused", () => {
  const fx = rich()
  const result = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models }) as any
  assert.equal(result.version, 1)
  assert.equal(result.now, fx.viewedAt.toISOString())
  assert.deepEqual(result.needs.items.map((i: { id: string }) => i.id), ["provider:openai", "runner:roadmapper", fx.waiting.id, fx.held.id])
  const waiting = result.needs.items[2], held = result.needs.items[3], guidance = result.needs.items[0]
  assert.equal(waiting.title, "Needs a person")
  assert.equal(waiting.decision, "please decide")
  assert.deepEqual(waiting.evidence, PASS)
  assert.deepEqual(waiting.submitter, { role: "builder", family: "openai" })
  assert.deepEqual(waiting.commands, [`/requeue ${fx.waiting.id} "…"`, `openboard requeue ${fx.waiting.id}`])
  assert.equal(held.decision, "blocked: needs a product decision")
  assert.equal(held.summary, null)
  assert.equal(guidance.kind, "runner")
  assert.match(guidance.title, /^openai: credentials unknown; last failure quota at .+ \(roles roadmapper\); wait and retry$/)
  assert.equal(result.needs.items.every((i: { untrusted: boolean }) => i.untrusted), true)
  const col = (id: string) => result.board.columns.find((c: { id: string }) => c.id === id)
  const ids = (id: string) => col(id).cards.map((c: { id: string }) => c.id)
  assert.deepEqual(result.board.columns.map((c: { id: string }) => c.id), [...NAME_LOCK.columns])
  assert.deepEqual([ids("queued"), ids("in_progress"), ids("in_review"), ids("needs_you"), ids("done"), ids("held")],
    [[fx.queued.id, fx.blocked.id, fx.html.id], [fx.progress.id], [fx.review.id], [fx.waiting.id], [fx.done.id], [fx.held.id]])
  assert.deepEqual(col("in_progress").cards[0].lease, { role: "builder", session: "s-build-3", expiresAt: fx.t.board.get(fx.progress.id).run.lease!.expiresAt })
  assert.deepEqual(col("queued").cards[0].tags, ["ui"])
  assert.deepEqual(col("queued").cards[1].openDependsOn, [fx.queued.id])
  assert.equal(col("held").cards[0].blocked, "blocked: needs a product decision")
  assert.equal(result.board.columns.flatMap((c: { cards: { untrusted?: boolean }[] }) => c.cards).every((c: { untrusted?: boolean }) => c.untrusted), true)
  const byRole = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, role: "builder" }) as any
  assert.deepEqual(byRole.board.columns.flatMap((c: { cards: { id: string }[] }) => c.cards.map((x) => x.id)).sort(), [fx.queued.id, fx.blocked.id, fx.progress.id, fx.html.id].sort())
  const agent = (role: string) => result.agents.roles.find((r: { role: string }) => r.role === role)
  const lines = statusData(fx.t.board, viewsStatusFacts(fx.t.board, { now: fx.viewedAt, models: fx.models })).roles
  assert.equal(agent("builder").family, "openai")
  assert.equal(agent("builder").state.detail, lines.find((r) => r.role === "builder")!.line)
  assert.equal(agent("builder").held.id, fx.progress.id)
  assert.equal(agent("reviewer").model, UNREADABLE_MODEL)
  assert.equal(agent("roadmapper").state.kind, "suspended")
  assert.ok(fx.idleAt > agent("builder").lastExit.ts)
  const release = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "release" }) as any
  assert.deepEqual(release.release.releases[0].ships.map((s: { id: string }) => s.id), [fx.done.id, fx.queued.id])
  assert.deepEqual(release.release.releases[0].blockers, [{ id: fx.queued.id, why: "not done" }])
  const road = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "roadmap" }) as any
  assert.equal(road.roadmap.nodes[0].id, fx.phase.id)
  assert.equal(road.roadmap.nodes[0].children[0].children[0].percent, 100)
  const failures = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models, view: "failures" }) as any
  const refusedEvent = fx.t.board.events.find((e) => e.type === "runner_refused")!
  assert.deepEqual(failures.failures.events.find((e: { causeKind: string }) => e.causeKind === "sandbox"), {
    ts: refusedEvent.ts, role: "builder", causeKind: "sandbox", message: "sandbox unavailable", untrusted: true, record: null,
  })
  const stopped = fx.t.board.events.find((e) => e.type === "runner_stopped" && e.data.outcome === "failed")!
  const suspended = fx.t.board.events.find((e) => e.type === "runner_suspended")!
  assert.deepEqual(failures.failures.events.map((e: { ts: string }) => e.ts), [stopped.ts, suspended.ts, refusedEvent.ts])
})
test("fitJson and jsonBytes bound multi-byte evidence without mutating input", () => {
  const t = tmpBoard(() => NOW)
  const note = "é".repeat(150_000) + "你".repeat(150_000)
  assert.ok(Buffer.byteLength(note) > BOUNDS.jsonBytes)
  const evidence = { note }
  const record = fake("BIG", { run: { pos: 1, phase: "awaiting_approval", loops: 0, pending: { gate: false, summary: "decide" }, last: { role: "builder", family: "openai", session: "s", model: "openai/gpt", evidence } } })
  const input = { records: [record], history: () => undefined, events: [] as { ts: string; type: string; data: Record<string, unknown> }[], runner: t.board.runner, config: t.board.config }
  const before = structuredClone(input.records)
  const result = views(input, { now: NOW, view: "needs" }) as any
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= BOUNDS.jsonBytes)
  assert.equal(result.truncated, true)
  assert.deepEqual(input.records, before)
  assert.equal(evidence.note, note)
})
test("record lease model and human gate pending keep last.summary", () => {
  const t = tmpBoard(() => NOW)
  const leased = fake("T", {
    run: {
      pos: 0, phase: "leased", loops: 0,
      lease: { role: "builder", session: "s-1", model: gpt, family: "openai", expiresAt: "2026-12-10T13:00:00.000Z" },
      last: { role: "reviewer", family: "anthropic", session: "s-0", model: opus, summary: "shipped", commit: "abc" },
    },
  })
  const record = views({ records: [leased], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config }, { now: NOW, view: "record", id: "T" }) as any
  assert.equal(record.record.lease.model, gpt)
  assert.equal(record.record.last.model, opus)
  assert.equal(record.record.last.summary, "shipped")
  const gated = fake("G", { run: { pos: 1, phase: "awaiting_approval", loops: 0, pending: { gate: true }, last: { role: "builder", family: "openai", session: "s", model: "openai/gpt", summary: "submitted work" } } })
  const item = (views({ records: [gated], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config }, { now: NOW, view: "needs" }) as any).needs.items[0]
  assert.equal(item.summary, "submitted work")
  assert.equal(item.decision, "approve or reject")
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
  const before = JSON.stringify(fx.t.board.records()), runner = JSON.stringify(fx.t.board.runner)
  const events = fx.t.board.events.length, log = readFileSync(fx.t.logPath)
  const first = viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models })
  assert.deepEqual(first, viewsFromBoard(fx.t.board, { now: fx.viewedAt, models: fx.models }))
  assert.equal(JSON.stringify(fx.t.board.records()), before)
  assert.equal(JSON.stringify(fx.t.board.runner), runner)
  assert.equal(fx.t.board.events.length, events)
  assert.deepEqual(readFileSync(fx.t.logPath), log)
})
test("empty board, cycles, overview and large boards stay bounded", () => {
  const t = tmpBoard(() => NOW)
  const empty = viewsFromBoard(t.board, { now: NOW }) as any
  assert.deepEqual(empty.needs.items, [])
  assert.equal(empty.board.columns.every((c: { cards: unknown[] }) => c.cards.length === 0), true)
  const started = Date.now()
  const cycled = views({
    records: [fake("A", { links: [{ type: "depends_on", target: "B" }], seq: 1 }), fake("B", { links: [{ type: "depends_on", target: "A" }], seq: 2 })],
    history: () => undefined, events: [], runner: t.board.runner, config: t.board.config,
  }, { now: NOW }) as any
  assert.ok(Date.now() - started < 1000)
  assert.deepEqual(cycled.board.columns.find((c: { id: string }) => c.id === "queued").cards.map((c: { id: string; openDependsOn: string[] }) => [c.id, c.openDependsOn]), [["A", ["B"]], ["B", ["A"]]])
  const waiting = Array.from({ length: 60 }, (_, i) => fake(`N-${String(i).padStart(2, "0")}`, { seq: i, run: { pos: 0, phase: "awaiting_approval", loops: 0, pending: { gate: false, summary: "decide" } } }))
  const tasks = Array.from({ length: 110 }, (_, i) => fake(`Q-${String(i).padStart(3, "0")}`, { seq: 100 + i }))
  const bounded = views({ records: [...waiting, ...tasks], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config }, { now: NOW }) as any
  assert.equal(bounded.needs.items.length, BOUNDS.needs)
  assert.equal(bounded.board.columns.find((c: { id: string }) => c.id === "queued").cards.length, BOUNDS.boardColumn)
  assert.equal(bounded.truncated, true)
  const ideas = Array.from({ length: 201 }, (_, i) => fake(`I-${String(i).padStart(3, "0")}`, { kind: "idea", seq: i }))
  assert.deepEqual(Object.keys(views({ records: ideas, history: () => undefined, events: [], runner: t.board.runner, config: t.board.config }, { now: NOW }) as any).sort(), ["agents", "board", "needs", "now", "version"])
  assert.equal((views({ records: ideas, history: () => undefined, events: [], runner: t.board.runner, config: t.board.config }, { now: NOW, view: "roadmap" }) as any).roadmap.ideas.length, BOUNDS.roadmap)
  const records = Array.from({ length: 500 }, (_, i) => fake(`R-${String(i).padStart(3, "0")}`, { seq: i, kind: i % 2 === 0 ? "task" : "idea" }))
  const big = views({ records, history: () => undefined, events: [], runner: t.board.runner, config: t.board.config }, { now: NOW }) as any
  assert.equal(big.board.columns.find((c: { id: string }) => c.id === "queued").cards.length, BOUNDS.boardColumn)
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= BOUNDS.jsonBytes)
})
test("expired lease is not held; readonly views do not expire it", () => {
  let now = new Date("2026-12-10T12:00:00.000Z")
  const t = tmpBoard(() => now)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  const after = new Date(Date.parse(t.board.get(task.id).run.lease!.expiresAt))
  const result = viewsFromBoard(t.board, { now: after, models: { builder: gpt } }) as any
  assert.equal(result.agents.roles.find((r: { role: string }) => r.role === "builder").held, null)
  const card = result.board.columns.find((c: { id: string }) => c.id === "queued").cards.find((c: { id: string }) => c.id === task.id)
  assert.equal(card.lease, null)
  assert.equal(card.blocked, "lease expired")
  now = new Date("2026-12-10T20:00:00.000Z")
  const before = readFileSync(t.logPath), hash = createHash("sha256").update(before).digest("hex"), events = t.board.events.length
  viewsFromBoard(t.board, { now, models: { builder: gpt } })
  assert.equal(t.board.get(task.id).run.phase, "leased")
  assert.equal(t.board.events.length, events)
  assert.equal(createHash("sha256").update(readFileSync(t.logPath)).digest("hex"), hash)
})
test("view and status RPC answer and do not write the journal", async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const { Board } = await import("../src/store.ts")
  const { loadConfig } = await import("../src/config.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  seeded.note("runner_refused", { role: "builder", reason: "no sandbox", cause: { kind: "sandbox", message: "no sandbox" } })
  seeded.close()
  const holder = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
  const rpc = new Map<string, (input: unknown) => Promise<unknown>>()
  const ctx = {
    location: { directory: p.dir },
    tool: { transform: (f: Function) => f({ add() {} }), hook() {} },
    rpc: { register: async (_d: unknown, handlers: Record<string, (input: unknown) => Promise<unknown>>) => { for (const [n, fn] of Object.entries(handlers)) rpc.set(n, fn); return { events: { emit: async () => {} } } } },
    shell: { hook() {} }, permission: { hook() {} }, storage: { get: async () => undefined, set: async () => {} },
    session: { create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], prompt: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
    event: { subscribe: async function* () {} },
    agent: { get: async ({ agentID }: { agentID: string }) => ({ data: { model: { providerID: "openai", id: agentID === "builder" ? "gpt-6.2-sol" : "other" } } }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    const before = readFileSync(p.log), hash = createHash("sha256").update(before).digest("hex")
    assert.equal((BoardRpc.methods.view.input.properties as { type?: { type: string } }).type?.type, "string")
    const viewed = await rpc.get("view")!({}) as { version?: number; now?: string; agents?: { roles: { role: string; model: string }[] } }
    const opened = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    try {
      const models: Record<string, string> = {}
      for (const role of Object.keys(opened.config.roles)) models[role] = role === "builder" ? gpt : "openai/other"
      assert.deepEqual(viewed, JSON.parse(JSON.stringify(viewsFromBoard(opened, { now: new Date(viewed.now!), models }))))
    } finally { opened.close() }
    assert.equal(createHash("sha256").update(readFileSync(p.log)).digest("hex"), hash)
    const status = await rpc.get("status")!({}) as { runner?: { state: string } }
    assert.equal(createHash("sha256").update(readFileSync(p.log)).digest("hex"), hash)
    assert.equal(viewed.version, 1)
    assert.equal(typeof status.runner?.state, "string")
    assert.equal(viewed.agents?.roles.find((r) => r.role === "builder")?.model, gpt)
    assert.equal((await rpc.get("view")!({ view: "nope" }) as { error?: string }).error, "unknown_view")
    assert.equal((await rpc.get("view")!({ view: "activity", type: "runner_refused" }) as { activity?: { events: { verb: string }[] } }).activity?.events[0]?.verb, "runner_refused")
  } finally {
    close?.(); holder.close(); process.env = original; rmSync(p.dir, { recursive: true, force: true })
  }
})
test("openboard board is read-only and refuses unknown view or flag", async () => {
  const outside = tmp(), missing: string[] = []
  assert.equal(await run(["board"], outside, (l) => missing.push(l), (l) => missing.push(l)), 1)
  assert.match(missing.join("\n"), /No OpenBoard project/)
  const p = tmpProject()
  try {
    assert.equal(p.cli(["init", p.dir]).code, 0)
    const before = existsSync(p.log) ? readFileSync(p.log) : Buffer.alloc(0)
    const hash = createHash("sha256").update(before).digest("hex")
    const overview = p.cli(["board", "--json"])
    assert.equal(overview.code, 0, overview.out)
    const json = JSON.parse(overview.out)
    assert.equal(json.version, 1)
    assert.ok(json.needs && json.board && json.agents)
    const { Board } = await import("../src/store.ts")
    const { loadConfig } = await import("../src/config.ts")
    const opened = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    try {
      assert.deepEqual(json, JSON.parse(JSON.stringify(viewsFromBoard(opened, { now: new Date(json.now), models: readAgentModels(p.dir, Object.keys(opened.config.roles)) }))))
    } finally { opened.close() }
    assert.equal(createHash("sha256").update(existsSync(p.log) ? readFileSync(p.log) : Buffer.alloc(0)).digest("hex"), hash)
    const bad = p.cli(["board", "nope"])
    assert.notEqual(bad.code, 0)
    assert.match(bad.out, /unknown_view/)
    assert.notEqual(p.cli(["board", "--nope"]).code, 0)
    assert.match(p.cli(["board"]).out, /needs/)
  } finally { rmSync(p.dir, { recursive: true, force: true }) }
})
test("failures events and records are capped", () => {
  const t = tmpBoard(() => NOW)
  const records = Array.from({ length: 100 }, (_, i) => fake(`F-${String(i).padStart(3, "0")}`, { status: "failed", seq: i + 1, run: { pos: 0, phase: "failed", loops: 1, reason: "no" } }))
  const events = Array.from({ length: 25 }, (_, i) => ({ ts: `2026-12-10T11:${String(i).padStart(2, "0")}:00.000Z`, type: "runner_stopped", data: { role: "builder", outcome: "failed", cause: { kind: "provider_error", message: "no" } } }))
  const result = views({ records, history: () => undefined, events, runner: t.board.runner, config: t.board.config }, { now: NOW, view: "failures" }) as any
  assert.equal(result.failures.records.length, BOUNDS.failures)
  assert.equal(result.failures.events.length, BOUNDS.failures)
  assert.equal(result.failures.truncated, true)
  assert.equal(result.truncated, true)
})
test("mutating a views result does not change board state under the JSON bound", () => {
  const t = tmpBoard(() => NOW)
  const evidence = { note: "keep", nested: { n: 1 } }
  const entry = { seq: 1, ts: "2026-12-10T11:00:00.000Z", event: "rejected", reason: "no", evidence: { blob: "x" } }
  const record = fake("T", { run: { pos: 1, phase: "awaiting_approval", loops: 0, pending: { gate: false, summary: "decide" }, last: { role: "builder", family: "openai", session: "s", model: "openai/gpt", evidence } } })
  const input = { records: [record], history: () => ({ created: entry.ts, updated: entry.ts, entries: [entry] }), events: [] as { ts: string; type: string; data: Record<string, unknown> }[], runner: t.board.runner, config: t.board.config }
  const needs = views(input, { now: NOW, view: "needs" }) as any
  assert.ok(Buffer.byteLength(JSON.stringify(needs)) <= BOUNDS.jsonBytes)
  needs.needs.items[0].evidence.note = "changed"; needs.needs.items[0].evidence.nested.n = 9
  assert.equal(evidence.note, "keep"); assert.equal(evidence.nested.n, 1)
  const detail = views(input, { now: NOW, view: "record", id: "T" }) as any
  detail.record.history[0].reason = "changed"; detail.record.last.evidence.note = "z"
  assert.equal(entry.reason, "no"); assert.equal(evidence.note, "keep")
})
test("render neutralizes controls and escapes and clips width", () => {
  const t = tmpBoard(() => NOW)
  const dirty = "Good\n\t\u001b[31mboard\r failed"
  const json = views({ records: [fake("H", { title: dirty + "Y".repeat(200), seq: 1 })], history: () => undefined, events: [], runner: t.board.runner, config: t.board.config }, { now: NOW, view: "board" })
  const text = sharedRender(json, 80)
  assert.equal(text, renderViews(json, 80))
  assert.equal(text.includes("\u001b"), false)
  assert.match(text, /Good\uFFFD\uFFFD\uFFFDboard\uFFFD failed/)
  for (const row of text.split("\n")) assert.ok([...row].length <= 80, row)
  assert.equal(text.split("\n").some((row) => row.endsWith("…")), true)
  assert.match(renderViews(views({
    records: [], history: () => undefined,
    events: [{ ts: "2026-12-10T11:30:00.000Z", type: "runner_stopped", data: { role: "builder", outcome: "failed", cause: { kind: "provider_error", message: dirty } } }],
    runner: t.board.runner, config: t.board.config,
  }, { now: NOW, view: "failures" }), 200), /Good\uFFFD\uFFFD\uFFFDboard\uFFFD failed/)
})
test("a session left open before a restart is not shown as running", () => {
  const t = tmpBoard(() => NOW)
  t.board.note("runner_started", { role: "planner", session: "ses-old", agent: "planner" })
  t.board.note("server_started", { pid: 1, runner: "on", why: "test" })
  t.board.note("runner_started", { role: "reviewer", session: "ses-new", agent: "reviewer" })
  const lines = Object.fromEntries(statusData(t.board, viewsStatusFacts(t.board, { now: NOW })).roles.map((r) => [r.role, r.line]))
  assert.doesNotMatch(lines.planner!, /running/)
  assert.match(lines.reviewer!, /running \(session ses-new/)
})
test("queued card shows worktree or commit without git", () => {
  const t = tmpBoard(() => NOW)
  const committed = fake("T-2", { title: "Queued with commit", seq: 2, run: { pos: 0, phase: "queued", loops: 0, last: { session: "s", role: "builder", model: gpt, family: "openai", commit: "abcdef1234567890", summary: "did it" } } })
  const runner = { ...t.board.runner, worktrees: { "T-1": { path: "/tmp/proj.worktrees/T-1", branch: "board/T-1-slug", base: "main", head: "deadbeef" } } }
  const result = views({ records: [fake("T-1", { title: "Queued with tree", seq: 1 }), committed, fake("T-3", { title: "Plain", seq: 3 })], history: () => undefined, events: [], runner, config: t.board.config }, { now: NOW, view: "board" }) as any
  const cards = result.board.columns.find((c: { id: string }) => c.id === "queued").cards
  assert.deepEqual(cards[0].work, { branch: "board/T-1-slug", worktree: "/tmp/proj.worktrees/T-1", commit: null })
  assert.deepEqual(cards[1].work, { branch: null, worktree: null, commit: "abcdef1" })
  assert.equal(cards[2].work, null)
})
test("activity maps actors and filters; actorOf and historyActorOf agree on lease roles", () => {
  assert.equal(actorOf("filed", { by: { role: "owner" }, via: "web" }), "You (web)")
  assert.equal(actorOf("claimed", { lease: { role: "builder" } }), "builder")
  assert.equal(actorOf("runner_stopped", { role: "builder" }), "Runner")
  assert.equal(actorOf("server_started", {}), "System")
  assert.deepEqual(historyActorOf("claimed", { lease: { role: "builder", model: "m", family: "f" } }, undefined), { role: "builder", model: "m", family: "f" })
  assert.equal(actorOf("held", { id: "T-1" }, { role: "builder" }), "builder")
  const t = tmpBoard(() => NOW)
  const lease = { role: "builder", session: "s1", agent: "builder", model: "m", family: "f", expiresAt: "2099-01-01T00:00:00.000Z" }
  const events = [
    { ts: "2026-12-10T12:00:00.000Z", type: "filed", data: { id: "T-1", title: "Hello", by: { role: "owner" }, via: "web" } },
    { ts: "2026-12-10T12:01:00.000Z", type: "claimed", data: { id: "T-1", lease } },
    { ts: "2026-12-10T12:03:00.000Z", type: "inbox_applied", data: { item: "i1", action: "file", result: { id: "T-1" }, by: { role: "owner" }, via: "cli" } },
  ]
  const owner = views({ records: [], history: () => undefined, events, runner: t.board.runner, config: t.board.config }, { now: NOW, view: "activity", role: "owner" }) as any
  assert.deepEqual(owner.activity.events.map((r: { verb: string }) => r.verb), ["filed", "inbox_applied"])
  const byId = views({ records: [fake("T-1")], history: () => undefined, events, runner: t.board.runner, config: t.board.config }, { now: NOW, view: "activity", id: "T-1" }) as any
  assert.deepEqual(byId.activity.events.map((r: { verb: string; record: string }) => [r.verb, r.record]), [["filed", "T-1"], ["claimed", "T-1"], ["inbox_applied", "T-1"]])
})
