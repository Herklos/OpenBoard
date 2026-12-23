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

function contextRun(board: Board, input: unknown, who: { session?: string; card?: string } = {}) {
  const tool = TOOLS.find((item) => item.name === "board_context_suggest")!
  return JSON.parse(runTool(tool, board, { agent: "builder", session: who.session ?? "s", model: "m", ...(who.card ? { card: who.card } : {}) }, input).text) as { id?: string; ok?: boolean; code?: string; detail?: string; state?: string; match?: { kind?: string; ref?: string; reason?: string }; error?: string }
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
    const made = contextRun(board, { field: "focus", value: "Ship notes", reason: "notes landed" })
    assert.equal(made.error, undefined)
    assert.equal(made.state, "pending")
    assert.match(made.id ?? "", /^sg-[0-9a-f]{8}$/)
    assert.equal(pendingSuggestions(board.events).length, 1)
    assert.equal(board.events.some((event) => event.type === "context_suggested"), true)
    const again = contextRun(board, { field: "focus", value: "Ship the notes view", reason: "narrower" })
    assert.equal(again.state, "pending")
    assert.equal(board.events.some((event) => event.type === "context_suggestion_resolved" && event.data.outcome === "superseded"), true)
  } finally { board.close() }
})

test("scan.start files one hidden task, ignores a second, and records contextBaseVersion", () => {
  const { board, boardDir } = boardOf()
  try {
    const first = applyItem(board, item("scan.start", { target: "rules" })) as { id?: string; ignored?: boolean }
    assert.match(first.id ?? "", /.+/)
    const task = board.get(first.id!)
    assert.equal(task.workflow, "rule-scan")
    const second = applyItem(board, item("scan.start", { target: "rules" }, "e".repeat(16))) as { ignored?: boolean }
    assert.equal(second.ignored, true)
    applyItem(board, item("scan.cancel", { target: "rules" }, "f".repeat(16)))
    assert.equal(board.get(first.id!).run.phase, "cancelled")

    writeFileSync(join(boardDir, "context.yaml"), "pitch: Ship\nversion: 3\n")
    writeFileSync(join(boardDir, "workflows", "context-scan.yaml"), "name: context-scan\napplies_to: task\nflow:\n  - step: planner.investigate\n")
    const started = applyItem(board, item("scan.start", { target: "context" }, "5".repeat(16))) as { id?: string }
    assert.match(started.id ?? "", /.+/)
    const contextTask = board.get(started.id!)
    assert.equal(contextTask.workflow, "context-scan")
    assert.equal(contextTask.fields.scanTarget, "context")
    assert.equal(contextTask.fields.contextBaseVersion, 3)
    assert.notEqual(contextTask.fields.contextMode, "fill")
  } finally { board.close() }
})

test("a noted rule or context suggestion is revised once, supersedes the old row, and keeps the thread", () => {
  const { board } = boardOf()
  try {
    const added = suggest(board, { kind: "add", text: "Keep shell snippets in the docs on fish syntax always", reason: "docs guessed bash" })
    assert.equal(added.ok, true, added.detail)
    applyItem(board, item("suggestion.note", { id: added.id, text: "Say today, not always" }, "1".repeat(16)))
    const ruleTask = board.list().find((record) => record.workflow === "suggestion-revise")
    assert.ok(ruleTask)
    const revised = suggest(board, {
      kind: "add", text: "Keep shell snippets in the docs on fish syntax today", reason: "the note asked for today", revises: added.id,
    }, { session: "rev", card: ruleTask.id })
    assert.equal(revised.ok, true, revised.detail)
    const ruleRows = projectSuggestions(board.events)
    const oldRule = ruleRows.find((row) => row.id === added.id)
    const nextRule = ruleRows.find((row) => row.id === revised.id)
    assert.equal(oldRule?.status, "superseded")
    assert.equal(oldRule?.supersededBy, revised.id)
    assert.equal(nextRule?.status, "pending")
    assert.equal(nextRule?.revises, added.id)
    assert.equal(nextRule?.thread.some((entry) => entry.by === "owner" && entry.text === "Say today, not always"), true)

    const made = contextRun(board, { field: "focus", value: "Ship the notes view to the owner later this week", reason: "notes landed" })
    assert.equal(made.error, undefined)
    assert.equal(made.state, "pending")
    applyItem(board, item("suggestion.note", { id: made.id, text: "Say month, not week" }, "2".repeat(16)))
    const contextTask = board.list().find((record) => record.workflow === "suggestion-revise" && record.run.phase !== "cancelled" && record.run.phase !== "done")
    assert.ok(contextTask)
    const revisedContext = contextRun(board, {
      field: "focus", value: "Ship the notes view to the owner later this month", reason: "the note asked for month", revises: made.id,
    }, { session: "rev-ctx", card: contextTask.id })
    assert.equal(revisedContext.error, undefined, revisedContext.detail)
    assert.equal(revisedContext.state, "pending")
    const contextRows = projectSuggestions(board.events)
    const oldContext = contextRows.find((row) => row.id === made.id)
    const nextContext = contextRows.find((row) => row.id === revisedContext.id)
    assert.equal(oldContext?.status, "superseded")
    assert.equal(oldContext?.supersededBy, revisedContext.id)
    assert.equal(nextContext?.status, "pending")
    assert.equal(nextContext?.thread.some((entry) => entry.by === "owner" && entry.text === "Say month, not week"), true)
  } finally { board.close() }
})

test("a context suggestion that repeats a refusal returns refused_before with the reason", () => {
  const { board } = boardOf()
  try {
    const made = contextRun(board, { field: "focus", value: "Ship the notes view", reason: "notes landed" })
    assert.equal(made.error, undefined)
    applyItem(board, item("suggestion.refuse", { id: made.id, note: "not the focus" }, "3".repeat(16)))
    const again = contextRun(board, { field: "guidance", value: "Ship the notes view", reason: "still the plan" }, { session: "s2" })
    assert.equal(again.ok, false)
    assert.equal(again.code, "refused_before")
    assert.equal(again.match?.reason, "not the focus")
  } finally { board.close() }
})

test("refusing or approving an sg- context suggestion drops it from pending lists", () => {
  const { board, boardDir } = boardOf()
  try {
    writeFileSync(join(boardDir, "context.yaml"), "focus: Now\n")
    const refused = contextRun(board, { field: "focus", value: "Ship notes", reason: "notes landed" })
    assert.equal(refused.error, undefined)
    applyItem(board, item("suggestion.refuse", { id: refused.id, note: "not now" }, "5".repeat(16)))
    const approved = contextRun(board, { field: "pitch", value: "A short pitch for the board", reason: "pitch was empty" })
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

test("suggestion.cancel_revision and an abandoned revise task revert to pending", () => {
  const { board } = boardOf()
  try {
    const added = suggest(board, { kind: "add", text: "Name exported helpers in camel case", reason: "the repo mixes styles" })
    assert.equal(added.ok, true, added.detail)
    applyItem(board, item("suggestion.note", { id: added.id, text: "Mention the file name" }, "7".repeat(16)))
    const task = board.list().find((record) => record.workflow === "suggestion-revise")
    assert.ok(task)
    const cancelled = applyItem(board, item("suggestion.cancel_revision", { id: added.id }, "8".repeat(16))) as { id?: string; status?: string }
    assert.equal(cancelled.status, "pending")
    assert.equal(board.get(task.id).run.phase, "cancelled")
    const row = projectSuggestions(board.events, board).find((entry) => entry.id === added.id)
    assert.equal(row?.status, "pending")
    assert.equal(row?.reviseTask, undefined)

    const ended = suggest(board, { kind: "add", text: "Write commit subjects in the imperative mood today", reason: "because s-cancel" }, { session: "s-cancel" })
    assert.equal(ended.ok, true, ended.detail)
    applyItem(board, item("suggestion.note", { id: ended.id, text: "Shorten it" }, "a".repeat(16)))
    const reviseTask = board.list().find((record) => record.workflow === "suggestion-revise" && record.run.phase !== "cancelled" && record.run.phase !== "done" && record.run.phase !== "failed")
    assert.ok(reviseTask)
    board.cancel(reviseTask.id, "gone")
    assert.equal(board.get(reviseTask.id).run.phase, "cancelled")
    const endedRow = projectSuggestions(board.events, board).find((entry) => entry.id === ended.id)
    assert.equal(endedRow?.status, "pending")
    assert.equal(endedRow?.thread.at(-1)?.text, "Couldn't revise this suggestion.")
  } finally { board.close() }
})

test("invalid, unknown_rule, full and duplicate are returned without writing", () => {
  const { board, boardDir } = boardOf()
  try {
    const kind = suggest(board, { kind: "retire", text: "Nope", reason: "because" })
    assert.equal(kind.ok, false)
    assert.equal(kind.code, "invalid")
    assert.match(kind.detail ?? "", /kind/)
    const missing = suggest(board, { kind: "change", reason: "because the rule is stale" })
    assert.equal(missing.code, "invalid")
    assert.match(missing.detail ?? "", /id/)
    const text = suggest(board, { kind: "add", text: "line\nbreak", reason: "because" })
    assert.equal(text.code, "invalid")
    assert.match(text.detail ?? "", /text/)
    const reason = suggest(board, { kind: "add", text: "A distinct local rule about naming files", reason: "" })
    assert.equal(reason.code, "invalid")
    assert.match(reason.detail ?? "", /reason/)
    const evidence = suggest(board, { kind: "add", text: "A distinct local rule about naming files", reason: "because the tree is mixed", evidence: [""] })
    assert.equal(evidence.code, "invalid")
    assert.match(evidence.detail ?? "", /evidence/)
    assert.equal(projectSuggestions(board.events).length, 0)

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

  const { board: filled } = boardOf()
  try {
    for (let n = 0; n < 6; n++) {
      filled.note("suggestion.created", {
        id: `S-${String(n + 1).padStart(4, "0")}`, target: "context", kind: "set", ref: `seed-${n}`,
        to: `Seeded context suggestion number ${n} about shipping`, reason: `seed ${n}`, session: `seed-${n}`, source: "session",
      })
    }
    const contextFull = contextRun(filled, { field: "focus", value: "Ship the billing page next", reason: "billing is next" })
    assert.equal(contextFull.ok, false)
    assert.equal(contextFull.code, "full")
  } finally { filled.close() }

  const { board: open, boardDir: dir } = boardOf()
  try {
    const copied = contextRun(open, { field: "focus", value: "Do not weaken, delete, skip or loosen a test to make it pass.", reason: "tests were loosened" })
    assert.equal(copied.ok, false)
    assert.equal(copied.code, "duplicate")
    assert.equal(copied.match?.kind, "rule")
    assert.equal(copied.match?.ref, "OB5")
    writeFileSync(join(dir, "rules.yaml"), "- id: L9\n  status: declined\n  text: Decline the nightly budget report for this repo\n")
    const declined = contextRun(open, { field: "guidance", value: "Decline the nightly budget report for this repo", reason: "it was declined" }, { session: "s2" })
    assert.equal(declined.code, "duplicate")
    assert.equal(declined.match?.ref, "L9")
  } finally { open.close() }
})
