import assert from "node:assert/strict"
import http from "node:http"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import type { Config } from "../src/config.ts"
import { Board } from "../src/store.ts"
import type { BoardRecord } from "../src/store.ts"
import { hashSearch, readBoardQuery, resolveRoute, withBoardQuery, type RouteRow } from "../src/web/app/route.ts"
import { stepChip, stepTitle } from "../src/text.ts"
import { A, readyTask, tmpBoard, tmpProject } from "./helpers.ts"

const NOW = new Date("2026-12-16T12:00:00.000Z")
const roles = {
  planner: { class: "manager" },
  builder: { class: "executor" },
  reviewer: { class: "validator" },
} as Config["roles"]
const config = { roles } as Config

function rec(patch: Partial<BoardRecord> & { flow?: BoardRecord["flow"]; run?: Partial<BoardRecord["run"]> }): BoardRecord {
  const { run, ...rest } = patch
  return {
    id: "T-1", kind: "task", title: "Work", body: "", status: "open", workflow: "coding-task",
    flow: [{ step: "builder.implement" }], cites: [], links: [], tags: [], fields: {},
    seq: 1, run: { pos: 0, phase: "queued", loops: 0, ...run }, ...rest,
  }
}

test("stageOf places each column and keeps a blocked card in its step column", async () => {
  const { stageOf } = await import("../src/board-stage.ts")
  assert.equal(stageOf(rec({ flow: [{ step: "planner.draft_spec" }] }), config, NOW), "draft")
  assert.equal(stageOf(rec({}), config, NOW), "ready")
  assert.equal(stageOf(rec({
    run: { phase: "leased", lease: { session: "s", role: "builder", model: "m", family: "openai", expiresAt: "2026-12-16T13:00:00.000Z" } },
  }), config, NOW), "running")
  assert.equal(stageOf(rec({
    flow: [{ step: "reviewer.verify" }],
    run: { phase: "leased", lease: { session: "s", role: "reviewer", model: "m", family: "anthropic", expiresAt: "2026-12-16T11:00:00.000Z" } },
  }), config, NOW), "review")
  assert.equal(stageOf(rec({ flow: [{ step: "reviewer.verify" }] }), config, NOW), "review")
  assert.equal(stageOf(rec({ run: { phase: "awaiting_approval", pending: { gate: true, summary: "approve" } } }), config, NOW), "needs_you")
  assert.equal(stageOf(rec({ run: { phase: "awaiting_approval", pending: { gate: false, summary: "which one?" } } }), config, NOW), "needs_you")
  assert.equal(stageOf(rec({ run: { phase: "held", reason: "pause" } }), config, NOW), "needs_you")
  assert.equal(stageOf(rec({}), config, NOW, { ownerBlock: true }), "needs_you")
  assert.equal(stageOf(rec({}), config, NOW, { budgetStop: true }), "needs_you")
  assert.equal(stageOf(rec({ flow: [{ step: "planner.draft_spec" }] }), config, NOW, { budgetStop: true }), "draft")
  assert.equal(stageOf(rec({ links: [{ type: "depends_on", target: "T-9" }] }), config, NOW), "ready")
  assert.equal(stageOf(rec({
    flow: [{ step: "planner.draft_spec" }],
    run: { phase: "leased", lease: { session: "s", role: "planner", model: "m", family: "anthropic", expiresAt: "2026-12-16T13:00:00.000Z" } },
  }), config, NOW), "running")
  assert.equal(stageOf(rec({ status: "done", run: { phase: "done" } }), config, NOW, { doneAt: "2026-12-14T12:00:00.000Z" }), "done")
  assert.equal(stageOf(rec({ status: "done", run: { phase: "done" } }), config, NOW, { doneAt: "2026-12-01T12:00:00.000Z" }), null)
  assert.equal(stageOf(rec({ status: "done", run: { phase: "done" } }), config, NOW), null)
  assert.equal(stageOf(rec({ status: "done", run: { phase: "done" } }), config, NOW, { doneAt: "" }), null)
  assert.equal(stageOf(rec({ status: "failed", run: { phase: "failed" } }), config, NOW), "failed")
  assert.equal(stageOf(rec({ status: "cancelled", run: { phase: "cancelled" } }), config, NOW), "cancelled")
})

test("a card's since is when it entered its stage", async () => {
  let t = Date.parse("2026-12-16T12:00:00.000Z")
  const fx = tmpBoard(() => new Date(t))
  const id = readyTask({ board: fx.board } as never, "Work")
  t = Date.parse("2026-12-16T13:00:00.000Z")
  const claimed = fx.board.claim("builder", A, id)
  assert.equal("record" in claimed, true)
  const entered = new Date(t).toISOString()
  t = Date.parse("2026-12-16T13:10:00.000Z")
  fx.board.logDecision(A.session, id, "noted a detail")
  const { boardTab } = await import("../src/board-stage.ts")
  const tab = boardTab(fx.board, { now: new Date(t) })
  const card = tab.columns.flatMap((column) => column.cards).find((item) => item.id === id)
  assert.equal(card?.since, entered)
  assert.notEqual(card?.since, fx.board.history(id).updated)
})

test("an expired lease that was not recorded shows the same reason as the board view", async () => {
  let now = new Date("2026-12-16T12:00:00.000Z")
  const fx = tmpBoard(() => now)
  const id = readyTask({ board: fx.board } as never, "Work")
  fx.board.claim("builder", A, id)
  fx.board.close()
  now = new Date("2026-12-16T13:00:00.000Z")
  const ro = Board.openReadOnly(fx.logPath, fx.board.config, () => now)
  ro.sweep()
  assert.equal(ro.get(id).run.leaseExpired, true)
  const { boardTab } = await import("../src/board-stage.ts")
  const card = boardTab(ro, { now }).columns.flatMap((column) => column.cards).find((item) => item.id === id)
  assert.equal(card?.reason, "lease expired (not yet recorded)")
  ro.close()
})

test("step names on a card are sentence case and a chip that repeats the state is omitted", () => {
  assert.equal(stepTitle("planner.draft_spec"), "Draft spec")
  assert.equal(stepTitle("critique"), "Critique")
  assert.equal(stepChip("planner.draft_spec", "Draft"), "Draft spec")
  assert.equal(stepChip("planner.draft", "Draft"), "")
  assert.equal(stepChip("reviewer.critique", "Review"), "Critique")
})

test("GET /api/board returns stages, scope counts and search, and a read-only token can read it", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(project.dir + "/.board"))
  const feature = readyTask({ board } as never, "Ship the ledger")
  const spec = board.records().find((record) => record.kind === "spec_row")!
  const bug = board.file({ kind: "task", title: "Crash on save", cites: [spec.id], fields: { type: "bug" } }, "owner")
  const deploy = board.file({ kind: "task", title: "Ship production", cites: [spec.id], fields: { type: "deploy" } }, "owner")
  const signal = board.file({ kind: "decision", title: "A signal", }, "owner")
  const blocked = board.file({ kind: "task", title: "After ship", cites: [spec.id], links: [{ type: "depends_on", target: feature }] }, "owner")
  const dropped = board.file({ kind: "task", title: "Drop me", cites: [spec.id] }, "owner")
  board.cancel(dropped.id, "nope")
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  const call = (path: string, authorization?: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path, method: "GET", headers: { host: `127.0.0.1:${web.port}`, ...(authorization ? { authorization } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    assert.equal((await call("/api/board")).status, 401)
    const all = JSON.parse((await call("/api/board", `Bearer ${web.token}`)).body) as {
      columns: { stage: string; cards: { id: string; kind: string; type: string; title: string; stage: string; badges: { kind: string; text: string }[]; cost: unknown }[] }[]
      offscreen: { failed: number; cancelled: number }
      counts: { all: number; features: number; bugs: number; ops: number }
      total: number
    }
    assert.deepEqual(all.columns.map((column) => column.stage), ["draft", "ready", "running", "review", "needs_you", "done"])
    const ids = all.columns.flatMap((column) => column.cards.map((card) => card.id))
    assert.equal(ids.includes(feature), true)
    assert.equal(ids.includes(bug.id), true)
    assert.equal(ids.includes(deploy.id), true)
    assert.equal(ids.includes(blocked.id), true)
    assert.equal(ids.includes(signal.id), false)
    const featureCard = all.columns.flatMap((column) => column.cards).find((card) => card.id === feature)!
    assert.equal(featureCard.type, "Feature")
    assert.equal(featureCard.cost, null)
    const bugCard = all.columns.flatMap((column) => column.cards).find((card) => card.id === bug.id)!
    assert.equal(bugCard.type, "Bug")
    assert.equal(bugCard.stage, "ready")
    const blockedCard = all.columns.flatMap((column) => column.cards).find((card) => card.id === blocked.id)!
    assert.equal(blockedCard.stage, "ready")
    assert.equal(blockedCard.badges.some((badge) => badge.kind === "blocked" && badge.text.includes(feature)), true)
    assert.equal(all.offscreen.cancelled >= 1, true)
    assert.equal(all.offscreen.failed, 0)
    assert.equal(all.counts.bugs >= 1, true)
    assert.equal(all.counts.ops >= 1, true)
    assert.equal(all.counts.features >= 1, true)
    assert.equal(all.counts.all > all.counts.features, true)
    const bugs = JSON.parse((await call("/api/board?scope=bugs", `Bearer ${web.token}`)).body) as { columns: { cards: { id: string }[] }[]; counts: { bugs: number } }
    const bugIds = bugs.columns.flatMap((column) => column.cards.map((card) => card.id))
    assert.deepEqual(bugIds, [bug.id])
    assert.equal(bugs.counts.bugs, all.counts.bugs)
    const found = JSON.parse((await call(`/api/board?q=${encodeURIComponent(bug.id)}`, `Bearer ${web.token}`)).body) as { columns: { cards: { id: string }[] }[]; total: number }
    assert.deepEqual(found.columns.flatMap((column) => column.cards.map((card) => card.id)), [bug.id])
    assert.equal(found.total > 1, true)
    const claim = boardOpenClaim(project)
    claim.claim("builder", A, feature)
    claim.close()
    const running = JSON.parse((await call("/api/board?scope=features", `Bearer ${web.token}`)).body) as { columns: { stage: string; cards: { id: string }[] }[] }
    assert.equal(running.columns.find((column) => column.stage === "running")!.cards.some((card) => card.id === feature), true)
  } finally {
    await web.close()
  }
})

function boardOpenClaim(project: { log: string; dir: string }) {
  return Board.open(project.log, loadConfig(project.dir + "/.board"))
}

const rows: RouteRow[] = [
  { name: "engineering", screens: [{ id: "board", title: "Board", builtin: "board", kind: "task" }] },
]

test("a board link keeps scope and q and still opens the board", () => {
  assert.equal(readBoardQuery("#/board?scope=ops&q=ship").scope, "ops")
  assert.equal(readBoardQuery("#/board?scope=ops&q=ship").q, "ship")
  assert.equal(readBoardQuery("#domain=engineering&dscreen=board&scope=bugs&q=T-6").q, "T-6")
  assert.equal(hashSearch("#/board?scope=ops&card=T-1").params.get("card"), "T-1")
  const route = resolveRoute("#/board?scope=ops&q=ship&card=T-1", rows, null)
  assert.equal(route.key, "board")
  assert.equal(route.domain, "engineering")
  assert.equal(withBoardQuery("#domain=engineering&dscreen=board", "ops", "T-6"), "#domain=engineering&dscreen=board&scope=ops&q=T-6")
  assert.equal(withBoardQuery("#/board?scope=ops&q=ship&card=T-1", "all", ""), "#/board?card=T-1")
})
