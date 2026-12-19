process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, approvedSpecAndTask, tmp, tmpBoard } from "../helpers.ts"
import { loadRoutingConfig, parseRoutingConfig } from "../../src/routing/config.ts"
import { autoEscalateRule } from "../../src/routing/rules.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import type { BoardRecord } from "../../src/store.ts"

test("routing config defaults to planner_first and ignores unknown keys", () => {
  assert.deepEqual(parseRoutingConfig(undefined), { questions: "planner_first", timeout_minutes: 30 })
  assert.deepEqual(parseRoutingConfig({}), { questions: "planner_first", timeout_minutes: 30 })
  assert.deepEqual(parseRoutingConfig({ extra: true, questions: "planner_first", timeout_minutes: 15 }), {
    questions: "planner_first", timeout_minutes: 15,
  })
  const dir = tmp()
  assert.deepEqual(loadRoutingConfig(dir), { questions: "planner_first", timeout_minutes: 30 })
  writeFileSync(join(dir, "config.yaml"), "runner:\n  enabled: false\n")
  assert.deepEqual(loadRoutingConfig(dir), { questions: "planner_first", timeout_minutes: 30 })
  writeFileSync(join(dir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 12.5\n  other: 1\n")
  assert.deepEqual(loadRoutingConfig(dir), { questions: "planner_first", timeout_minutes: 12.5 })
})

test("invalid routing values fall back to defaults and set error", () => {
  const badQuestions = parseRoutingConfig({ questions: "auto", timeout_minutes: 10 })
  assert.equal(badQuestions.questions, "planner_first")
  assert.equal(badQuestions.timeout_minutes, 10)
  assert.match(badQuestions.error ?? "", /questions/)

  const badTimeout = parseRoutingConfig({ questions: "owner", timeout_minutes: 0 })
  assert.equal(badTimeout.timeout_minutes, 30)
  assert.match(badTimeout.error ?? "", /timeout_minutes/)
  for (const timeout_minutes of [-5, Number.NaN, Number.POSITIVE_INFINITY, "30"]) {
    const parsed = parseRoutingConfig({ timeout_minutes })
    assert.equal(parsed.timeout_minutes, 30)
    assert.match(parsed.error ?? "", /timeout_minutes/)
  }

  const both = parseRoutingConfig({ questions: "both", timeout_minutes: -1 })
  assert.equal(both.questions, "planner_first")
  assert.equal(both.timeout_minutes, 30)
  assert.match(both.error ?? "", /questions/)
  assert.match(both.error ?? "", /timeout_minutes/)
  assert.match(parseRoutingConfig("nope").error ?? "", /routing/)

  const dir = tmp()
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "config.yaml"), "routing:\n  questions: later\n  timeout_minutes: -2\n")
  const loaded = loadRoutingConfig(dir)
  assert.equal(loaded.questions, "planner_first")
  assert.equal(loaded.timeout_minutes, 30)
  assert.match(loaded.error ?? "", /questions/)
})

function question(partial: { topic?: string; question?: string; ref?: number }) {
  return {
    id: "T-1", ref: partial.ref ?? 1, question: partial.question ?? "How should this retry?",
    askedBy: "builder", at: "2026-01-01T00:00:00.000Z", state: "open" as const,
    ...(partial.topic ? { topic: partial.topic } : {}),
  }
}

function card(partial: Partial<BoardRecord> & { id: string }): BoardRecord {
  return {
    kind: "task", title: partial.id, body: "", status: "open", workflow: "task",
    cites: [], links: [], tags: [], fields: {}, seq: 1,
    run: { pos: 0, phase: "queued", loops: 0 },
    ...partial,
  }
}

test("R1 escalates a product question and a technical question passes", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const product = autoEscalateRule(t.board, join(t.dir, "b"), task, question({ topic: "product", question: "Ship this?" }))
  assert.equal(product?.rule, "tagged_product")
  assert.match(product?.why ?? "", /product/)
  assert.equal(autoEscalateRule(t.board, join(t.dir, "b"), task, question({ topic: "technical" })), undefined)
  t.board.close()
})

test("R3 keep_rule matches the card or a record it cites or links", () => {
  const keep = [{ kind: "decision", field: "impact", equals: "architecture" }]
  const decision = card({ id: "D-1", kind: "decision", fields: { impact: "architecture" } })
  const board = {
    config: { approvals: { delegate: [], keep } },
    events: [] as { type: string; data: Record<string, unknown> }[],
    get: (id: string) => {
      if (id === "D-1") return decision
      throw new Error("missing")
    },
    records: () => [decision],
  }
  const onCard = card({ id: "D-2", kind: "decision", fields: { impact: "architecture" } })
  assert.equal(autoEscalateRule(board as never, "/none", onCard, question({}))?.rule, "keep_rule")
  const citing = card({ id: "T-1", cites: ["D-1"] })
  assert.equal(autoEscalateRule(board as never, "/none", citing, question({}))?.rule, "keep_rule")
  const linking = card({ id: "T-2", links: [{ type: "related_to", target: "D-1" }] })
  assert.equal(autoEscalateRule(board as never, "/none", linking, question({}))?.rule, "keep_rule")
  const plain = card({ id: "T-3", kind: "task", fields: { impact: "architecture" } })
  assert.equal(autoEscalateRule(board as never, "/none", plain, question({})), undefined)
})

test("R3 rule_cited matches a non-declined rule id and R5 counts planner answers", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const dir = join(t.dir, "b")
  const cited = autoEscalateRule(t.board, dir, task, question({ question: "Does ob7 allow a token here?" }))
  assert.equal(cited?.rule, "rule_cited")
  assert.match(cited?.why ?? "", /OB7/)
  assert.equal(autoEscalateRule(t.board, dir, task, question({ question: "See OB70 instead." })), undefined)
  writeFileSync(join(dir, "rules.yaml"), "- id: OB7\n  status: declined\n")
  assert.equal(autoEscalateRule(t.board, dir, task, question({ question: "Does OB7 allow a token here?" })), undefined)

  const events = [
    { seq: 1, type: "block", data: { id: task.id, kind: "question", cause: "One?" } },
    { seq: 2, type: "unblock", data: { id: task.id, ref: 1, note: "a", answeredBy: "planner", routed: "planner" } },
    { seq: 3, type: "block", data: { id: task.id, kind: "question", cause: "Two?" } },
    { seq: 4, type: "unblock", data: { id: task.id, ref: 3, note: "b", answeredBy: "planner" } },
    { seq: 5, type: "block", data: { id: task.id, kind: "question", cause: "Three?" } },
  ]
  const hit = foldQuestions(events, task.id).find((item) => item.ref === 5)!
  assert.equal(autoEscalateRule({ ...t.board, events } as never, dir, task, hit)?.rule, "loop_guard")
  const productFirst = autoEscalateRule({ ...t.board, events } as never, dir, task, { ...hit, topic: "product" })
  assert.equal(productFirst?.rule, "tagged_product")
  t.board.close()
})
