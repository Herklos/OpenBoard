import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { actionFrom } from "../../src/actions.ts"
import { loadConfig } from "../../src/config.ts"
import { contextFieldValue } from "../../src/context.ts"
import { contextNeeds } from "../../src/context/needs.ts"
import { contextPayload } from "../../src/context/page.ts"
import { pendingSuggestions } from "../../src/context-suggestions.ts"
import { applyItem, type InboxItem } from "../../src/inbox.ts"
import { readRules, rulesVersionNum } from "../../src/rules.ts"
import { Board } from "../../src/store.ts"
import { runTool, TOOLS } from "../../src/tools.ts"
import { projectSuggestions } from "../../src/suggestions/store.ts"
import { tmpBoard } from "../helpers.ts"

function boardOf() {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  for (const name of ["rule-scan", "suggestion-revise"]) {
    writeFileSync(join(boardDir, "workflows", `${name}.yaml`), `name: ${name}\napplies_to: task\nflow:\n  - step: planner.investigate\n`)
  }
  t.board.close()
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  return { boardDir, board }
}

function ruleTool() {
  return TOOLS.find((item) => item.name === "board_rule_suggest")!
}

function suggest(board: Board, input: unknown, who: { agent?: string; session?: string; card?: string } = {}) {
  const text = runTool(ruleTool(), board, { agent: who.agent ?? "builder", session: who.session ?? "s", model: "m", ...(who.card ? { card: who.card } : {}) }, input).text
  return JSON.parse(text) as { ok?: boolean; id?: string; status?: string; code?: string; detail?: string; match?: { kind: string; ref: string }; error?: string }
}

function item(action: string, args: Record<string, unknown>, id = "c".repeat(16)): InboxItem {
  return { version: 1, id, created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action, args }
}

test("a worker can add one rule suggestion and cannot decline or add a second", () => {
  const { board, boardDir } = boardOf()
  try {
    const description = ruleTool().description
    assert.match(description, /Suggest a rule when/)
    assert.match(description, /Stay quiet/)
    const added = suggest(board, { kind: "add", text: "Docs shell snippets use fish", reason: "C-1 and C-2 both guessed bash" })
    assert.equal(added.ok, true)
    assert.equal(added.status, "pending")
    assert.match(added.id ?? "", /^S-\d{4}$/)
    const declined = suggest(board, { kind: "decline", id: "OB9", reason: "we batch chores" })
    assert.equal(declined.ok, false)
    assert.equal(declined.code, "not_allowed")
    const second = suggest(board, { kind: "add", text: "A different local rule about commits", reason: "another card" })
    assert.equal(second.ok, false)
    assert.equal(second.code, "limit")
    assert.equal(rulesVersionNum(boardDir), 0)
    const row = projectSuggestions(board.events).find((item) => item.id === added.id)
    assert.equal(row?.target, "rule")
    assert.equal(row?.kind, "add")
    assert.equal(row?.status, "pending")
    assert.equal(row?.source, "session")
  } finally { board.close() }
})

test("approve allocates the next L id, bumps the numeric version, and a stale expect writes nothing", () => {
  const { board, boardDir } = boardOf()
  try {
    writeFileSync(join(boardDir, "rules.yaml"), "- id: L1\n  status: added\n  text: Already local\n")
    const added = suggest(board, { kind: "add", text: "Name files in kebab case", reason: "the repo already does" })
    assert.equal(added.ok, true)
    const before = rulesVersionNum(boardDir)
    assert.equal("error" in actionFrom({ action: "suggestion.approve", id: added.id, expect: { target: "rule", version: before } }), false)
    applyItem(board, item("suggestion.approve", { id: added.id, expect: { target: "rule", version: before - 1 } }, "a".repeat(16)))
  } catch (error) {
    assert.equal((error as { code?: string }).code, "stale")
  }
  const { board: live, boardDir: dir } = boardOf()
  try {
    writeFileSync(join(dir, "rules.yaml"), "- id: L1\n  status: added\n  text: Already local\n")
    const added = suggest(live, { kind: "add", text: "Name files in kebab case", reason: "the repo already does" })
    const version = rulesVersionNum(dir)
    applyItem(live, item("suggestion.approve", { id: added.id, expect: { target: "rule", version } }))
    assert.equal(rulesVersionNum(dir), version + 1)
    const created = readRules(dir).rules.find((rule) => rule.text === "Name files in kebab case")
    assert.equal(created?.id, "L2")
    assert.equal(created?.status, "added")
    const row = projectSuggestions(live.events).find((item) => item.id === added.id)
    assert.equal(row?.status, "approved")
    assert.equal(row?.decided?.newId, "L2")
  } finally { live.close() }
})

test("duplicate and refused_before come back from the tool", () => {
  const { board, boardDir } = boardOf()
  try {
    writeFileSync(join(boardDir, "rules.yaml"), "- id: L1\n  status: added\n  text: Shell snippets in docs use fish syntax\n")
    const dup = suggest(board, { kind: "add", text: "Shell snippets in docs use fish syntax", reason: "seen in the docs" })
    assert.equal(dup.ok, false)
    assert.equal(dup.code, "duplicate")
    assert.equal(dup.match?.kind, "rule")
    const fresh = suggest(board, { kind: "add", text: "Prefer board tools over editing the journal", reason: "two cards wrote events" }, { session: "s2" })
    assert.equal(fresh.ok, true)
    applyItem(board, item("suggestion.refuse", { id: fresh.id, note: "too broad" }, "b".repeat(16)))
    const again = suggest(board, { kind: "add", text: "Prefer board tools over editing the journal", reason: "still true" }, { session: "s3" })
    assert.equal(again.code, "refused_before")
    assert.match(again.detail ?? "", /too broad/)
    applyItem(board, item("suggestion.restore", { id: fresh.id }, "d".repeat(16)))
    const restored = projectSuggestions(board.events).find((item) => item.id === fresh.id)
    assert.equal(restored?.status, "pending")
    const after = suggest(board, { kind: "add", text: "Prefer board tools over editing the journal", reason: "still true" }, { session: "s4" })
    assert.equal(after.code, "duplicate")
  } finally { board.close() }
})

test("a newer pending change supersedes and a revising row is busy", () => {
  const { board, boardDir } = boardOf()
  try {
    const task = board.file({ kind: "task", title: "Scan", workflow: "rule-scan" }, "owner")
    board.claim("planner", { session: "scan", model: "m", agent: "planner" }, task.id)
    const who = { agent: "planner", session: "scan", card: task.id }
    const first = suggest(board, { kind: "change", id: "OB5", text: "Do not weaken a test to make a card pass", reason: "send-back on C-9" }, who)
    assert.equal(first.ok, true)
    const second = suggest(board, { kind: "change", id: "OB5", text: "Do not weaken a test; move a flake to a new card", reason: "clearer" }, who)
    assert.equal(second.ok, true)
    const rows = projectSuggestions(board.events)
    assert.equal(rows.find((row) => row.id === first.id)?.status, "superseded")
    assert.equal(rows.find((row) => row.id === second.id)?.status, "pending")
    applyItem(board, item("suggestion.note", { id: second.id, text: "Keep the original clause" }))
    const revising = projectSuggestions(board.events).find((row) => row.id === second.id)
    assert.equal(revising?.status, "revising")
    const open = board.list().find((record) => record.workflow === "suggestion-revise")
    assert.ok(open)
    const busy = suggest(board, { kind: "change", id: "OB5", text: "Do not weaken a test or skip it", reason: "while revising" }, who)
    assert.equal(busy.code, "busy")
    assert.equal(rulesVersionNum(boardDir), 0)
  } finally { board.close() }
})

test("scan may decline and stops after five rule suggestions", () => {
  const { board } = boardOf()
  try {
    const task = board.file({ kind: "task", title: "Scan", workflow: "rule-scan" }, "owner")
    board.claim("planner", { session: "scan", model: "m", agent: "planner" }, task.id)
    const who = { agent: "planner", session: "scan", card: task.id }
    const declined = suggest(board, { kind: "decline", id: "OB9", reason: "chores are batched on this repo" }, who)
    assert.equal(declined.ok, true)
    assert.equal(declined.status, "pending")
    for (let n = 0; n < 4; n++) {
      const made = suggest(board, { kind: "add", text: `Scan rule number ${n} about layout`, reason: `cards C-${n}` }, who)
      assert.equal(made.ok, true, made.detail)
    }
    const extra = suggest(board, { kind: "add", text: "A sixth scan rule about budgets", reason: "over the cap" }, who)
    assert.equal(extra.code, "limit")
  } finally { board.close() }
})

test("legacy context suggestions still use sg- ids and context_suggested", () => {
  const { board } = boardOf()
  try {
    const tool = TOOLS.find((item) => item.name === "board_context_suggest")!
    const run = (input: unknown) => JSON.parse(runTool(tool, board, { agent: "builder", session: "s", model: "m" }, input).text) as { id?: string; state?: string; error?: string }
    const made = run({ field: "focus", value: "Ship notes", reason: "notes landed" })
    assert.equal(made.error, undefined)
    assert.equal(made.state, "pending")
    assert.match(made.id ?? "", /^sg-[0-9a-f]{8}$/)
    assert.equal(pendingSuggestions(board.events).length, 1)
    assert.equal(board.events.some((event) => event.type === "context_suggested"), true)
    const again = run({ field: "focus", value: "Ship the notes view", reason: "narrower" })
    assert.equal(again.state, "pending")
    assert.equal(board.events.some((event) => event.type === "context_suggestion_resolved" && event.data.outcome === "superseded"), true)
  } finally { board.close() }
})

test("scan.start files one hidden task and a second start is ignored", () => {
  const { board } = boardOf()
  try {
    const first = applyItem(board, item("scan.start", { target: "rules" })) as { id?: string; ignored?: boolean }
    assert.match(first.id ?? "", /.+/)
    const task = board.get(first.id!)
    assert.equal(task.workflow, "rule-scan")
    const second = applyItem(board, item("scan.start", { target: "rules" }, "e".repeat(16))) as { ignored?: boolean }
    assert.equal(second.ignored, true)
    applyItem(board, item("scan.cancel", { target: "rules" }, "f".repeat(16)))
    assert.equal(board.get(first.id!).run.phase, "cancelled")
  } finally { board.close() }
})

test("a noted rule suggestion is revised once, supersedes the old row, and keeps the thread", () => {
  const { board } = boardOf()
  try {
    const added = suggest(board, { kind: "add", text: "Keep shell snippets in the docs on fish syntax always", reason: "docs guessed bash" })
    assert.equal(added.ok, true, added.detail)
    applyItem(board, item("suggestion.note", { id: added.id, text: "Say today, not always" }, "1".repeat(16)))
    const task = board.list().find((record) => record.workflow === "suggestion-revise")
    assert.ok(task)
    const revised = suggest(board, {
      kind: "add", text: "Keep shell snippets in the docs on fish syntax today", reason: "the note asked for today", revises: added.id,
    }, { session: "rev", card: task.id })
    assert.equal(revised.ok, true, revised.detail)
    const rows = projectSuggestions(board.events)
    const old = rows.find((row) => row.id === added.id)
    const next = rows.find((row) => row.id === revised.id)
    assert.equal(old?.status, "superseded")
    assert.equal(old?.supersededBy, revised.id)
    assert.equal(next?.status, "pending")
    assert.equal(next?.revises, added.id)
    assert.equal(next?.thread.some((entry) => entry.by === "owner" && entry.text === "Say today, not always"), true)
  } finally { board.close() }
})

test("a noted context suggestion is revised once, supersedes the old row, and keeps the thread", () => {
  const { board } = boardOf()
  try {
    const tool = TOOLS.find((item) => item.name === "board_context_suggest")!
    const run = (input: unknown, who: { session?: string; card?: string } = {}) => JSON.parse(runTool(tool, board, { agent: "builder", session: who.session ?? "s", model: "m", ...(who.card ? { card: who.card } : {}) }, input).text) as { id?: string; state?: string; ok?: boolean; code?: string; detail?: string; error?: string }
    const made = run({ field: "focus", value: "Ship the notes view to the owner later this week", reason: "notes landed" })
    assert.equal(made.error, undefined)
    assert.equal(made.state, "pending")
    applyItem(board, item("suggestion.note", { id: made.id, text: "Say month, not week" }, "2".repeat(16)))
    const task = board.list().find((record) => record.workflow === "suggestion-revise")
    assert.ok(task)
    const revised = run({
      field: "focus", value: "Ship the notes view to the owner later this month", reason: "the note asked for month", revises: made.id,
    }, { session: "rev", card: task.id })
    assert.equal(revised.error, undefined, revised.detail)
    assert.equal(revised.state, "pending")
    const rows = projectSuggestions(board.events)
    const old = rows.find((row) => row.id === made.id)
    const next = rows.find((row) => row.id === revised.id)
    assert.equal(old?.status, "superseded")
    assert.equal(old?.supersededBy, revised.id)
    assert.equal(next?.status, "pending")
    assert.equal(next?.thread.some((entry) => entry.by === "owner" && entry.text === "Say month, not week"), true)
  } finally { board.close() }
})

test("a context suggestion that repeats a refusal returns refused_before with the reason", () => {
  const { board } = boardOf()
  try {
    const tool = TOOLS.find((item) => item.name === "board_context_suggest")!
    const run = (input: unknown, session = "s") => JSON.parse(runTool(tool, board, { agent: "builder", session, model: "m" }, input).text) as { id?: string; ok?: boolean; code?: string; match?: { reason?: string }; error?: string }
    const made = run({ field: "focus", value: "Ship the notes view", reason: "notes landed" })
    assert.equal(made.error, undefined)
    applyItem(board, item("suggestion.refuse", { id: made.id, note: "not the focus" }, "3".repeat(16)))
    const again = run({ field: "guidance", value: "Ship the notes view", reason: "still the plan" }, "s2")
    assert.equal(again.ok, false)
    assert.equal(again.code, "refused_before")
    assert.equal(again.match?.reason, "not the focus")
  } finally { board.close() }
})

test("a rule scan lists send-backs from the last 30 days with their rule ids", () => {
  const { board } = boardOf()
  try {
    const card = board.file({ kind: "task", title: "Chore", workflow: "chore" }, "owner")
    const evidence = { check: "npm test", exit_code: 0 }
    for (let n = 0; n < 3; n++) {
      board.claim("builder", { session: "sb", model: "m", agent: "builder" }, card.id)
      board.submit("sb", card.id, { evidence })
      board.claim("reviewer", { session: "sr", model: "m", agent: "reviewer" }, card.id)
      board.verify("sr", card.id, { verdict: "reject", reason: "the clause is unmet", rule: "OB4" })
    }
    board.requeue(card.id, "Retry after OB5")
    const started = applyItem(board, item("scan.start", { target: "rules" }, "4".repeat(16))) as { id: string }
    const body = board.get(started.id).body
    assert.match(body, /Send-backs:/)
    assert.match(body, new RegExp(`${card.id} requeued: Retry after OB5`))
    assert.match(body, new RegExp(`${card.id} advanced OB4: the clause is unmet`))
    assert.match(body, new RegExp(`${card.id} held OB4`))
  } finally { board.close() }
})

test("unknown_rule and full are returned without writing", () => {
  const { board, boardDir } = boardOf()
  try {
    mkdirSync(boardDir, { recursive: true })
    const unknown = suggest(board, { kind: "change", id: "NOPE", text: "Not a rule", reason: "missing" })
    assert.equal(unknown.code, "unknown_rule")
    for (let n = 0; n < 10; n++) {
      const made = suggest(board, { kind: "add", text: `Pending rule ${n} is distinct`, reason: `because ${n}` }, { session: `sess-${n}` })
      assert.equal(made.ok, true, made.detail)
    }
    const full = suggest(board, { kind: "add", text: "One more pending rule", reason: "cap" }, { session: "sess-x" })
    assert.equal(full.code, "full")
  } finally { board.close() }
})

test("a rule change on a card sent back citing that rule is flagged", () => {
  const { board } = boardOf()
  try {
    const cited = board.file({ kind: "task", title: "Cited", workflow: "chore" }, "owner")
    const quiet = board.file({ kind: "task", title: "Quiet", workflow: "chore" }, "owner")
    board.note("requeued", { id: cited.id, note: "Retry after OB5" })
    board.note("held", { id: quiet.id, rule: "OB4", reason: "a different rule" })
    const hit = suggest(board, { kind: "change", id: "OB5", text: "Never weaken a test just to close a card today", reason: "the send-back named this rule" }, { session: "s-hit", card: cited.id })
    assert.equal(hit.ok, true, hit.detail)
    const otherRule = suggest(board, { kind: "change", id: "OB4", text: "Evidence must name the command that was run here", reason: "this card was sent back on OB5" }, { session: "s-miss", card: cited.id })
    assert.equal(otherRule.ok, true, otherRule.detail)
    const otherCard = suggest(board, { kind: "change", id: "OB5", text: "Do not edit a test so the card goes green", reason: "this card cited OB4" }, { session: "s-other", card: quiet.id })
    assert.equal(otherCard.ok, true, otherCard.detail)
    const rows = projectSuggestions(board.events)
    assert.deepEqual(rows.find((row) => row.id === hit.id)?.flags, ["sent_back_citing_ref"])
    assert.deepEqual(rows.find((row) => row.id === otherRule.id)?.flags, [])
    assert.deepEqual(rows.find((row) => row.id === otherCard.id)?.flags, [])
  } finally { board.close() }
})

test("refusing or approving an sg- context suggestion drops it from pending lists", () => {
  const { board, boardDir } = boardOf()
  try {
    writeFileSync(join(boardDir, "context.yaml"), "focus: Now\n")
    const tool = TOOLS.find((item) => item.name === "board_context_suggest")!
    const run = (input: unknown) => JSON.parse(runTool(tool, board, { agent: "builder", session: "s", model: "m" }, input).text) as { id?: string; error?: string }
    const refused = run({ field: "focus", value: "Ship notes", reason: "notes landed" })
    assert.equal(refused.error, undefined)
    applyItem(board, item("suggestion.refuse", { id: refused.id, note: "not now" }, "5".repeat(16)))
    const approved = run({ field: "pitch", value: "A short pitch for the board", reason: "pitch was empty" })
    assert.equal(approved.error, undefined)
    applyItem(board, item("suggestion.approve", { id: approved.id, finalText: "A shorter pitch" }, "6".repeat(16)))
    assert.equal(contextFieldValue(boardDir, "pitch"), "A shorter pitch")
    assert.equal(pendingSuggestions(board.events).some((row) => row.id === refused.id || row.id === approved.id), false)
    assert.equal(contextNeeds(board.events, boardDir, undefined).contextSuggestions.some((row) => row.id === refused.id || row.id === approved.id), false)
    const payload = contextPayload(boardDir, board.logPath, loadConfig(boardDir))
    assert.equal(payload.suggestions.some((row) => row.id === refused.id || row.id === approved.id), false)
    assert.equal(board.events.some((event) => event.type === "suggestion.refused" && event.data.id === refused.id), true)
    assert.equal(board.events.some((event) => event.type === "context_suggestion_resolved" && event.data.id === refused.id && event.data.outcome === "dismissed"), true)
    assert.equal(board.events.some((event) => event.type === "suggestion.approved" && event.data.id === approved.id && event.data.finalText === "A shorter pitch"), true)
    assert.equal(board.events.some((event) => event.type === "context_suggestion_resolved" && event.data.id === approved.id && event.data.outcome === "approved"), true)
  } finally { board.close() }
})
