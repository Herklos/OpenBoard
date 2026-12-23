import assert from "node:assert/strict"
import { test } from "node:test"
import type { Config } from "../src/config.ts"
import type { Board, BoardRecord } from "../src/store.ts"
import { A, doneTask, readyTask, tmpBoard } from "./helpers.ts"

const NOW = new Date("2026-12-16T12:00:00.000Z")
const roles = {
  planner: { class: "manager" },
  roadmapper: { class: "manager" },
  builder: { class: "executor" },
  reviewer: { class: "validator" },
} as Config["roles"]

function rec(patch: Partial<BoardRecord> & { run?: Partial<BoardRecord["run"]> } = {}): BoardRecord {
  const { run, ...rest } = patch
  return {
    id: "T-1", kind: "task", title: "Work", body: "", status: "open", workflow: "coding-task",
    flow: [{ step: "builder.implement" }], cites: ["S-1"], links: [], tags: [], fields: {},
    seq: 1, run: { pos: 0, phase: "queued", loops: 0, ...run }, ...rest,
  }
}

function boardOf(records: BoardRecord[], events: { type: string; ts?: string; data: Record<string, unknown> }[] = [], config: Partial<Config> = {}): Board {
  return {
    records: () => records,
    events,
    config: { roles, ...config },
    history: () => ({ created: "2026-12-16T10:00:00.000Z", updated: "2026-12-16T11:00:00.000Z", entries: [] }),
  } as unknown as Board
}

async function cards(records: BoardRecord[], events: { type: string; ts?: string; data: Record<string, unknown> }[] = [], config: Partial<Config> = {}) {
  const { boardTab } = await import("../src/board-stage.ts")
  const tab = boardTab(boardOf(records, events, config), { now: NOW })
  return [...tab.columns, ...tab.offscreen.columns].flatMap((column) => column.cards)
}

test("a ready task shows queued progress and keeps the old card fields", async () => {
  const t = tmpBoard(() => NOW)
  const id = readyTask(t, "Ship the ledger")
  const { boardTab } = await import("../src/board-stage.ts")
  const card = boardTab(t.board, { now: NOW }).columns.flatMap((column) => column.cards).find((item) => item.id === id)!
  assert.equal(card.stage, "ready")
  assert.equal(card.state, "Ready")
  assert.equal(card.type, "Feature")
  assert.equal(card.who, "builder")
  assert.equal(card.cost, null)
  assert.equal(card.untrusted, true)
  assert.deepEqual(card.badges, [])
  assert.equal(card.reason, undefined)
  assert.deepEqual(card.steps, { done: 0, total: 2, current: "builder.implement" })
  assert.equal(card.attention, undefined)
  assert.deepEqual(card.progress, { mode: "steps", steps: ["queued", "todo"], current: 0, stepName: "Implement" })
  assert.deepEqual(card.whoLine, { role: "builder", verb: "queued", since: card.since, live: false })
})

test("a card blocked by another card names that card and hides progress", async () => {
  const found = await cards([
    rec({ id: "T-3", title: "Filter chips" }),
    rec({ id: "T-1", title: "After chips", links: [{ type: "depends_on", target: "T-3" }] }),
  ])
  const card = found.find((item) => item.id === "T-1")!
  assert.equal(card.progress, undefined)
  assert.deepEqual(card.attention, {
    tone: "blocked", code: "blocked_by", text: "Blocked by T-3 Filter chips. Starts when it is done.",
  })
  assert.equal(card.badges.some((badge) => badge.kind === "blocked"), true)
  assert.equal(card.whoLine.verb, "blocked")
})

test("a task with no approved spec warns and hides progress", async () => {
  const [card] = await cards([rec({
    cites: [],
    flow: [{ step: "builder.implement", requires: ["spec_rows_approved"] }],
  })])
  assert.equal(card!.progress, undefined)
  assert.deepEqual(card!.attention, {
    tone: "warn", code: "no_spec", text: "No spec yet. Add one so the builder knows when it is done.",
    action: { verb: "open", label: "Add spec", oneTap: false },
  })
  assert.equal(card!.whoLine.verb, "filed")
})

test("a running lease marks the current step and a live footer", async () => {
  const [card] = await cards([rec({
    run: { phase: "leased", lease: { session: "s", role: "builder", model: "m", family: "openai", expiresAt: "2026-12-16T13:00:00.000Z" } },
  })])
  assert.equal(card!.attention, undefined)
  assert.deepEqual(card!.progress, { mode: "steps", steps: ["run"], current: 0, stepName: "Implement" })
  assert.deepEqual(card!.whoLine, { role: "builder", verb: "running", since: card!.since, live: true })
  assert.equal(card!.who, "builder")
})

test("a review loop names the step and the loop count", async () => {
  const [card] = await cards([rec({
    flow: [
      { step: "builder.implement" },
      { step: "reviewer.critique", on_reject: "builder.implement", max_loops: 3 },
    ],
    run: {
      pos: 1, loops: 2, phase: "leased",
      lease: { session: "s", role: "reviewer", model: "m", family: "anthropic", expiresAt: "2026-12-16T13:00:00.000Z" },
    },
  })])
  assert.deepEqual(card!.progress, {
    mode: "steps", steps: ["done", "run"], current: 1, stepName: "Critique", loop: { n: 2, max: 3 },
  })
  assert.equal(card!.attention, undefined)
})

test("a needs-you question uses the question, the recommended option and the other count", async () => {
  const [card] = await cards([rec({
    run: {
      phase: "awaiting_approval",
      pending: {
        gate: false,
        summary: "Quoted bar (S-2): Builder evidence...",
        reason: {
          summary: "Which chip?",
          options: [{ id: "keep", label: "Keep", recommended: true }, { id: "drop", label: "Drop" }],
        },
      },
    },
  })])
  assert.equal(card!.progress?.steps[0], "wait")
  assert.deepEqual(card!.attention, {
    tone: "needs", code: "question", text: "Which chip?",
    action: { verb: "choose", label: "Keep", oneTap: true },
    moreOptions: 1,
  })
  assert.equal(JSON.stringify(card!.attention).includes("Quoted bar"), false)
})

test("a question that is not a short question becomes the role sentence", async () => {
  const [card] = await cards([rec({
    run: { phase: "awaiting_approval", pending: { gate: false, reason: { summary: "Choose the fallback" } } },
  })])
  assert.equal(card!.attention?.text, "builder has a question.")
  assert.equal(card!.attention?.action, undefined)
})

test("pending evidence text never becomes the card sentence", async () => {
  const summary = "Quoted bar (S-2): Builder evidence..."
  const ready = await cards([rec({
    run: {
      phase: "awaiting_approval",
      pending: { gate: true, summary },
      last: { session: "s", role: "builder", model: "m", family: "openai", evidence: { check: "ping", exit_code: 0 } },
    },
  })])
  assert.equal(ready[0]!.attention?.text, "Evidence ready: ping passed (exit 0). Approve to finish.")
  assert.deepEqual(ready[0]!.attention?.action, { verb: "approve", label: "Approve", oneTap: true })
  assert.equal(JSON.stringify(ready[0]!.attention).includes(summary), false)
  const bare = await cards([rec({
    run: { phase: "awaiting_approval", pending: { gate: true, summary } },
  })])
  assert.equal(bare[0]!.attention?.text, "Waiting for your answer.")
  assert.equal(JSON.stringify(bare[0]!.attention).includes(summary), false)
})

test("an epic plan and a deploy approval open the drawer", async () => {
  const epic = rec({
    id: "E-1", kind: "epic", title: "Filter", workflow: "roadmap-change", fields: { budget: 12 },
    flow: [{ gate: "human.approve" }],
    run: { phase: "awaiting_approval", pending: { gate: true, summary: "Quoted bar (S-2): Builder evidence..." } },
  })
  const task = rec({ id: "T-2", title: "Chips", links: [{ type: "part_of", target: "E-1" }] })
  const done = rec({ id: "T-4", title: "Done child", status: "done", links: [{ type: "part_of", target: "E-1" }] })
  const plan = (await cards([epic, task, done])).find((item) => item.id === "E-1")!
  assert.equal(plan!.attention?.code, "approve_plan")
  assert.equal(plan!.attention?.text, "2 tasks planned · budget $12.")
  assert.deepEqual(plan!.attention?.action, { verb: "open", label: "Review plan", oneTap: false })
  assert.deepEqual(plan!.progress, { mode: "children", done: 1, total: 2 })
  assert.deepEqual(plan!.cost, { usd: 0, budgetUsd: 12 })
  const [deploy] = await cards([rec({
    fields: { type: "deploy" }, workflow: "deploy-release", flow: [{ gate: "human.approve" }],
    run: { phase: "awaiting_approval", pending: { gate: true, summary: "ship it" } },
  })])
  assert.deepEqual(deploy!.attention?.action, { verb: "open", label: "Review deploy", oneTap: false })
  assert.equal(deploy!.attention?.oneTap, undefined)
  assert.equal(deploy!.attention?.text, "Waiting for your answer.")
})

test("a failed step limit is the card sentence and offers retry", async () => {
  const [card] = await cards([
    rec({ run: { phase: "failed" }, status: "failed", flow: [{ step: "reviewer.verify" }, { step: "reviewer.critique" }] }),
  ], [{
    type: "runner_stopped", ts: NOW.toISOString(),
    data: { record: "T-1", role: "reviewer", reason: "step_limit", limit: 30 },
  }])
  assert.equal(card!.stage, "failed")
  assert.equal(card!.progress?.steps[0], "fail")
  assert.deepEqual(card!.attention, {
    tone: "fail", code: "step_limit", text: "Reviewer hit the 30-step limit without a verdict.",
    action: { verb: "requeue", label: "Retry", oneTap: true },
  })
  assert.equal(card!.whoLine.verb, "failed")
})

test("a failed card with no known cause uses the fail fallback", async () => {
  const [card] = await cards([rec({ run: { phase: "failed" }, status: "failed" })])
  assert.equal(card!.attention?.tone, "fail")
  assert.equal(card!.attention?.text, "Stopped. Open to see why.")
})

test("done hides progress and a merged card says merged", async () => {
  const t = tmpBoard(() => NOW)
  const id = doneTask(t, "Shipped")
  const { boardTab } = await import("../src/board-stage.ts")
  const card = boardTab(t.board, { now: NOW }).columns.flatMap((column) => column.cards).find((item) => item.id === id)!
  assert.equal(card.stage, "done")
  assert.equal(card.progress, undefined)
  assert.equal(card.attention, undefined)
  assert.equal(card.whoLine.verb, "done")
  const [merged] = await cards([rec({
    status: "done",
    run: { phase: "done", last: { session: "s", role: "builder", model: "m", family: "openai", commit: "abc1234" } },
  })])
  assert.equal(merged!.whoLine.verb, "merged")
  assert.equal(merged!.progress, undefined)
})

test("a draft child of a draft epic has no progress and names its parent", async () => {
  const epic = rec({ id: "E-6", kind: "epic", title: "Board", workflow: "roadmap-change", flow: [{ step: "roadmapper.draft" }] })
  const child = rec({
    id: "T-8", title: "Later", flow: [{ step: "planner.draft_spec" }],
    links: [{ type: "part_of", target: "E-6" }],
  })
  const found = await cards([epic, child])
  const card = found.find((item) => item.id === "T-8")!
  assert.equal(card.stage, "draft")
  assert.equal(card.progress, undefined)
  assert.equal(card.attention, undefined)
  assert.deepEqual(card.ctx?.parent, { id: "E-6", title: "Board", kind: "epic" })
})

test("a series and its run carry cadence, run number and the next time", async () => {
  const series = rec({ id: "T-1", title: "Sweep", repeat: { every: "7d" } })
  const run = rec({ id: "T-2", title: "Sweep run" })
  const found = await cards([series, run], [
    { type: "filed", ts: "2026-12-16T09:00:00.000Z", data: { id: "T-2", repeat: { from: "T-1" } } },
  ])
  const parent = found.find((item) => item.id === "T-1")!
  const child = found.find((item) => item.id === "T-2")!
  assert.equal(parent.repeat?.cadence, "weekly")
  assert.equal(parent.repeat?.run, 1)
  assert.equal(parent.repeat?.nextAt, "2026-12-23T09:00:00.000Z")
  assert.deepEqual(child.repeat, { cadence: "weekly", run: 1, nextAt: parent.repeat?.nextAt })
})

test("attention keeps one row, failed over needs over blocked over warning", async () => {
  const blocker = rec({ id: "T-9", title: "Other" })
  const failed = rec({
    id: "T-1", status: "failed", cites: [],
    flow: [{ step: "builder.implement", requires: ["spec_rows_approved"] }],
    links: [{ type: "depends_on", target: "T-9" }],
    run: { phase: "failed" },
  })
  const asking = rec({
    id: "T-2",
    links: [{ type: "depends_on", target: "T-9" }],
    run: { phase: "awaiting_approval", pending: { gate: false, reason: { summary: "Ship it?" } } },
  })
  const stopped = rec({
    id: "T-3",
    links: [{ type: "depends_on", target: "T-9" }],
    cites: [],
    flow: [{ step: "builder.implement", requires: ["spec_rows_approved"] }],
  })
  const found = await cards([blocker, failed, asking, stopped], [], { usage: { warn: {}, stop: { cost: 2 } } })
  assert.equal(found.find((item) => item.id === "T-1")!.attention?.tone, "fail")
  assert.equal(found.find((item) => item.id === "T-2")!.attention?.tone, "needs")
  assert.equal(found.find((item) => item.id === "T-3")!.attention?.code, "blocked_by")
  const budget = await cards([
    rec({ id: "T-5", links: [{ type: "depends_on", target: "T-9" }] }),
    blocker,
  ], [
    { type: "runner_usage_stopped", ts: NOW.toISOString(), data: { key: "cost", limit: 2, used: 3 } },
  ], { usage: { warn: {}, stop: { cost: 2 } } })
  const hit = budget.find((item) => item.id === "T-5")!
  assert.equal(hit.attention?.code, "budget")
  assert.equal(hit.attention?.tone, "needs")
  assert.match(hit.attention?.text ?? "", /^Budget reached: \$3 of \$2\. \d+ task paused\.$/)
})

test("specs and epics count part_of children and acceptance checks", async () => {
  const spec = rec({
    id: "S-1", kind: "spec_row", title: "Spec", workflow: "spec-change",
    flow: [{ step: "reviewer.critique" }],
    fields: { acceptance: [{ id: "a", text: "a", state: "pass" }, { id: "b", text: "b", state: "pass" }, { id: "c", text: "c", state: "fail" }] },
  })
  const children = [
    rec({ id: "T-1", status: "done", links: [{ type: "part_of", target: "S-1" }] }),
    rec({ id: "T-2", links: [{ type: "part_of", target: "S-1" }] }),
    rec({ id: "T-3", links: [{ type: "targets", target: "S-1" }] }),
  ]
  const found = await cards([spec, ...children])
  assert.deepEqual(found.find((item) => item.id === "S-1")!.progress, {
    mode: "children", done: 1, total: 2, checks: { done: 2, total: 3 },
  })
})

test("missing title, type and parent fall back without inventing context", async () => {
  const [card] = await cards([rec({ title: "", fields: {}, cites: ["S-1"] })])
  assert.equal(card!.title, "T-1")
  assert.equal(card!.type, "Feature")
  assert.equal(card!.ctx, undefined)
  const parent = rec({ id: "E-1", kind: "epic", title: "", workflow: "roadmap-change", flow: [{ step: "builder.implement" }] })
  const child = rec({ id: "T-2", links: [{ type: "part_of", target: "E-1" }, { type: "ships_in", target: "M-1" }], tags: ["area:billing"] })
  const release = rec({ id: "M-1", kind: "milestone", title: "December", workflow: "roadmap-change", flow: [{ step: "reviewer.verify" }] })
  const found = await cards([parent, child, release])
  const row = found.find((item) => item.id === "T-2")!
  assert.deepEqual(row.ctx, {
    area: { name: "billing" },
    parent: { id: "E-1", title: "E-1", kind: "epic" },
    release: { name: "December" },
  })
  assert.equal(row.area, "billing")
  assert.deepEqual(row.crumb, { epic: "E-1" })
})

test("a lost lease and a provider pause use their sentences", async () => {
  const [lost] = await cards([rec({
    run: {
      phase: "queued", leaseExpired: true,
      lease: { session: "s", role: "builder", model: "openai/m", family: "openai", expiresAt: "2026-12-16T11:00:00.000Z" },
    },
  })])
  assert.equal(lost!.attention?.code, "lease_lost")
  assert.equal(lost!.attention?.text, "builder stopped responding. Requeued.")
  const [down] = await cards([rec()], [
    { type: "runner_stopped", ts: "2026-12-16T11:00:00.000Z", data: { record: "T-1", role: "builder", reason: "error", cause: { provider: "openai", status: 503 } } },
    { type: "runner_provider_paused", ts: "2026-12-16T11:30:00.000Z", data: { provider: "openai", until: "2026-12-16T13:05:00.000Z" } },
  ])
  assert.equal(down!.attention?.code, "provider_down")
  assert.equal(down!.attention?.text, "Openai requests are failing. Retrying at 13:05.")
})

test("a task progress adds subtasks and a partial cost stays partial", async () => {
  const child = rec({ id: "T-2", status: "done", links: [{ type: "part_of", target: "T-1" }] })
  const open = rec({ id: "T-3", links: [{ type: "part_of", target: "T-1" }] })
  const found = await cards([rec(), child, open], [
    { type: "runner_stopped", ts: NOW.toISOString(), data: { record: "T-1", role: "builder", diag: {} } },
    { type: "runner_stopped", ts: NOW.toISOString(), data: { record: "T-1", role: "builder", diag: { cost: 1.5 } } },
  ])
  const card = found.find((item) => item.id === "T-1")!
  assert.deepEqual(card.progress?.subtasks, { done: 1, total: 2 })
  assert.equal(card.cost?.partial, true)
})
