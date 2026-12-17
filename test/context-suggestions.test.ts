import assert from "node:assert/strict"
import http from "node:http"
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { actionFrom } from "../src/actions.ts"
import { run } from "../src/cli.ts"
import { addAgentNote, contextVersion, readContext, readNotes } from "../src/context.ts"
import { pendingSuggestions } from "../src/context-suggestions.ts"
import { contextEditPayload } from "../src/web/app/context-model.ts"
import { loadConfig } from "../src/config.ts"
import { applyItem, drainInbox, type InboxItem } from "../src/inbox.ts"
import type { BoardEvent } from "../src/events.ts"
import { Board, BoardError } from "../src/store.ts"
import { runTool, TOOLS } from "../src/tools.ts"
import { viewsFromBoard } from "../src/views.ts"
import { tmp, tmpBoard, tmpProject } from "./helpers.ts"

function ev(type: string, data: Record<string, unknown>, ts: string, seq = 1): BoardEvent {
  return { seq, ts, type, data, prev: "0", hash: "0" }
}

function suggested(id: string, field: string, extra: Record<string, unknown> = {}, ts = "2026-01-01T00:00:00.000Z") {
  return ev("context_suggested", {
    id, field, from: "old", to: "new", reason: "because", role: "builder", baseVersion: 0, ...extra,
  }, ts)
}

test("pendingSuggestions keeps one row per field and ignores malformed events", () => {
  const focus = suggested("sg-aaaaaaa1", "focus", {}, "2026-01-01T00:00:00.000Z")
  const pitch = suggested("sg-bbbbbbb2", "pitch", { from: "", to: "Ship", task: { id: "T-1", title: "Slice" } }, "2026-01-02T00:00:00.000Z")
  const again = suggested("sg-cccccccc", "focus", { from: "old", to: "newer", reason: "later" }, "2026-01-03T00:00:00.000Z")
  const events = [
    focus,
    ev("context_suggested", { id: "nope", field: "focus", from: "", to: "x", reason: "r", role: "builder", baseVersion: 0 }, "2026-01-01T00:00:01.000Z"),
    ev("context_suggested", { id: "sg-dddddddd", field: "mood", from: "", to: "x", reason: "r", role: "builder", baseVersion: 0 }, "2026-01-01T00:00:02.000Z"),
    ev("context_suggestion_resolved", { id: "sg-aaaaaaa1", outcome: "maybe" }, "2026-01-01T00:00:03.000Z"),
    pitch,
    ev("context_suggestion_resolved", { id: "sg-bbbbbbb2", outcome: "dismissed" }, "2026-01-02T00:00:01.000Z"),
    again,
    ev("context_suggestion_resolved", { id: "sg-aaaaaaa1", outcome: "superseded" }, "2026-01-03T00:00:01.000Z"),
    ev("filed", { id: "T-1" }, "2026-01-04T00:00:00.000Z"),
  ]
  const pending = pendingSuggestions(events)
  assert.deepEqual(pending.map((row) => row.id), ["sg-cccccccc"])
  assert.equal(pending[0]!.field, "focus")
  assert.equal(pending[0]!.to, "newer")
  assert.equal(pending[0]!.at, "2026-01-03T00:00:00.000Z")
  const both = pendingSuggestions([focus, pitch])
  assert.deepEqual(both.map((row) => row.field), ["focus", "pitch"])
  assert.deepEqual(both[1]!.task, { id: "T-1", title: "Slice" })
  const one = pendingSuggestions([focus, pitch, again])
  assert.deepEqual(one.map((row) => `${row.field}:${row.id}`), ["pitch:sg-bbbbbbb2", "focus:sg-cccccccc"])
})

test("pendingSuggestions follows unified refuse, approve, supersede and restore", () => {
  const focus = suggested("sg-aaaaaaa1", "focus")
  const refused = pendingSuggestions([
    focus,
    ev("suggestion.refused", { id: "sg-aaaaaaa1", note: "no" }, "2026-01-01T00:00:01.000Z"),
  ])
  assert.equal(refused.length, 0)
  const restored = pendingSuggestions([
    focus,
    ev("suggestion.refused", { id: "sg-aaaaaaa1" }, "2026-01-01T00:00:01.000Z"),
    ev("suggestion.restored", { id: "sg-aaaaaaa1" }, "2026-01-01T00:00:02.000Z"),
  ])
  assert.deepEqual(restored.map((row) => row.id), ["sg-aaaaaaa1"])
  const approved = pendingSuggestions([
    focus,
    ev("suggestion.approved", { id: "sg-aaaaaaa1", finalText: "Later" }, "2026-01-01T00:00:03.000Z"),
  ])
  assert.equal(approved.length, 0)
  const superseded = pendingSuggestions([
    focus,
    ev("suggestion.superseded", { id: "sg-aaaaaaa1", by: "sg-bbbbbbb2" }, "2026-01-01T00:00:04.000Z"),
  ])
  assert.equal(superseded.length, 0)
  const stayed = pendingSuggestions([
    focus,
    ev("suggestion.approved", { id: "sg-aaaaaaa1" }, "2026-01-01T00:00:03.000Z"),
    ev("suggestion.restored", { id: "sg-aaaaaaa1" }, "2026-01-01T00:00:05.000Z"),
  ])
  assert.equal(stayed.length, 0)
})

function opened() {
  const t = tmpBoard()
  t.board.close()
  const root = tmp()
  const boardDir = join(root, ".board")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  cpSync(join(t.dir, "b"), boardDir, { recursive: true })
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  return { root, boardDir, board }
}

function tool() {
  return TOOLS.find((item) => item.name === "board_context_suggest")!
}

function runSuggest(board: Board, agent: string, input: unknown, card?: string) {
  return JSON.parse(runTool(tool(), board, { agent, session: "s", model: "m", ...(card ? { card } : {}) }, input).text) as {
    id?: string
    field?: string
    state?: string
    error?: string
    message?: string
  }
}

test("board_context_suggest writes nothing, supersedes one field, and refuses no_change", async () => {
  const held = opened()
  const { board, boardDir } = held
  try {
    writeFileSync(join(boardDir, "context.yaml"), "focus: Keep\nstage: MVP\n")
    const before = readFileSync(join(boardDir, "context.yaml"), "utf8")
    const task = board.file({ kind: "task", title: "Context" }, "owner")
    assert.ok(runSuggest(board, "owner", { field: "focus", value: "Next", reason: "done" }).error)
    assert.ok(runSuggest(board, "primary", { field: "focus", value: "Next", reason: "done" }).error)
    assert.equal(runSuggest(board, "builder", { field: "focus", value: "Keep", reason: "same" }).error, "no_change")
    assert.equal(runSuggest(board, "builder", { field: "stage", value: "Beta", reason: "no" }).error, "invalid")
    assert.equal(runSuggest(board, "builder", { field: "pitch", value: "p".repeat(151), reason: "long" }).error, "too_large")
    assert.ok(runSuggest(board, "builder", { field: "focus", value: "Next", reason: "" }).error)
    assert.ok(runSuggest(board, "builder", { field: "focus", value: "Next", reason: "r".repeat(301) }).error)
    const first = runSuggest(board, "builder", { field: "focus", value: "Next", reason: "the work moved" }, task.id)
    assert.equal(first.error, undefined)
    assert.equal(first.state, "pending")
    assert.match(first.id ?? "", /^sg-[0-9a-f]{8}$/)
    const pendingFirst = pendingSuggestions(board.events)
    assert.deepEqual(pendingFirst[0]!.task, { id: task.id, title: "Context" })
    const second = runSuggest(board, "builder", { field: "focus", value: "Later", reason: "narrower" })
    assert.equal(second.state, "pending")
    const pending = pendingSuggestions(board.events)
    assert.deepEqual(pending.map((row) => row.id), [second.id])
    assert.equal(board.events.some((event) => event.type === "context_suggestion_resolved" && event.data.id === first.id && event.data.outcome === "superseded"), true)
    assert.equal(readFileSync(join(boardDir, "context.yaml"), "utf8"), before)
    assert.equal(TOOLS.some((item) => item.name === "board_context_propose"), false)
    const { sessionContext } = await import("../src/context.ts")
    assert.match(sessionContext(boardDir), /board_context_suggest/)
  } finally { board.close() }
})

function ownerItem(action: string, args: Record<string, unknown>, id = "c".repeat(16)): InboxItem {
  return { version: 1, id, created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action, args }
}

test("approve changes one field and version; a stale edit writes nothing; dismiss drops the row", () => {
  const { board, boardDir } = opened()
  try {
    writeFileSync(join(boardDir, "context.yaml"), "focus: Keep\npitch: Stay\n")
    const made = runSuggest(board, "builder", { field: "focus", value: "Ship the notes", reason: "notes landed" })
    const id = made.id!
    assert.equal("error" in actionFrom({ action: "context_suggestion_approve", id }), false)
    assert.equal("error" in actionFrom({ action: "context_suggestion_dismiss", id }), false)
    assert.equal("error" in actionFrom({ action: "context_suggestion_approve" }), true)
    assert.equal("error" in actionFrom({ action: "context_edit", baseVersion: 0, fields: { pitch: "X" } }), false)
    applyItem(board, ownerItem("context_suggestion_approve", { id }))
    assert.equal(readContext(boardDir).focus, "Ship the notes")
    assert.equal(readContext(boardDir).pitch, "Stay")
    const meta = contextVersion(boardDir)
    assert.equal(meta.version, 1)
    assert.equal(meta.savedBy, `suggestion ${id}`)
    assert.equal(pendingSuggestions(board.events).length, 0)
    assert.equal(board.events.some((event) => event.type === "context_suggestion_resolved" && event.data.outcome === "approved"), true)
    assert.throws(() => applyItem(board, ownerItem("context_suggestion_approve", { id }, "d".repeat(16))), (error: unknown) => error instanceof BoardError && error.code === "unknown_suggestion")
    const other = runSuggest(board, "reviewer", { field: "guidance", value: "Be brief", reason: "too long" })
    const beforeDismiss = readFileSync(join(boardDir, "context.yaml"), "utf8")
    applyItem(board, ownerItem("context_suggestion_dismiss", { id: other.id }, "e".repeat(16)))
    assert.equal(readContext(boardDir).guidance, undefined)
    assert.equal(readFileSync(join(boardDir, "context.yaml"), "utf8"), beforeDismiss)
    assert.equal(board.events.some((event) => event.type === "context_suggestion_resolved" && event.data.id === other.id && event.data.outcome === "dismissed"), true)
    const stale = readFileSync(join(boardDir, "context.yaml"), "utf8")
    assert.throws(() => applyItem(board, ownerItem("context_edit", { baseVersion: 0, fields: { pitch: "Nope" } }, "f".repeat(16))), (error: unknown) => error instanceof BoardError && error.code === "context_stale" && error.next === "reload")
    assert.equal(readFileSync(join(boardDir, "context.yaml"), "utf8"), stale)
    applyItem(board, ownerItem("context_edit", { baseVersion: 1, fields: { pitch: "Open" } }, "a".repeat(16)))
    assert.equal(readContext(boardDir).pitch, "Open")
    assert.equal(readContext(boardDir).focus, "Ship the notes")
    assert.equal(contextVersion(boardDir).version, 2)
    assert.equal(contextVersion(boardDir).savedBy, "you")
  } finally { board.close() }
})

test("approve still applies after the field changed", () => {
  const { board, boardDir } = opened()
  try {
    writeFileSync(join(boardDir, "context.yaml"), "focus: Keep\n")
    const made = runSuggest(board, "builder", { field: "focus", value: "Later", reason: "shifted" })
    applyItem(board, ownerItem("context_edit", { baseVersion: 0, fields: { focus: "Mid" } }))
    assert.equal(readContext(boardDir).focus, "Mid")
    applyItem(board, ownerItem("context_suggestion_approve", { id: made.id }, "b".repeat(16)))
    assert.equal(readContext(boardDir).focus, "Later")
    assert.equal(contextVersion(boardDir).savedBy, `suggestion ${made.id}`)
    assert.equal(contextVersion(boardDir).version, 2)
  } finally { board.close() }
})

test("a sixth note becomes a suggestion and approval swaps the oldest", () => {
  const { board, boardDir } = opened()
  try {
    const note = TOOLS.find((item) => item.name === "board_note")!
    const add = (title: string, text: string) => JSON.parse(runTool(note, board, { agent: "builder", session: "s", model: "m" }, { title, text }).text) as { error?: string; id?: string; state?: string }
    for (let i = 0; i < 5; i++) assert.equal(add(`n${i}`, `body ${i}`).error, undefined)
    const oldest = readNotes(boardDir)[0]!
    const sixth = add("sixth", "the new note")
    assert.equal(sixth.error, undefined)
    assert.equal(sixth.state, "pending")
    assert.equal(readNotes(boardDir).length, 5)
    const row = pendingSuggestions(board.events).find((item) => item.field === "note")
    assert.ok(row)
    assert.equal(row!.from, oldest.text)
    assert.equal(row!.to, "the new note")
    const versionBefore = contextVersion(boardDir).version
    applyItem(board, ownerItem("context_suggestion_approve", { id: row!.id }))
    const notes = readNotes(boardDir)
    assert.equal(notes.length, 5)
    assert.equal(notes.some((item) => item.text === oldest.text), false)
    assert.equal(notes.some((item) => item.text === "the new note" && item.title === "sixth"), true)
    assert.equal(contextVersion(boardDir).version, versionBefore + 1)
    assert.equal(contextVersion(boardDir).savedBy, `suggestion ${row!.id}`)
  } finally { board.close() }
})

test("suggestion events do not change replayed records", () => {
  const t = tmpBoard()
  const task = t.board.file({ kind: "task", title: "Plain" }, "owner")
  const before = JSON.parse(JSON.stringify(t.board.records()))
  t.board.note("context_suggested", { id: "sg-abc12345", field: "focus", from: "", to: "Next", reason: "because", role: "builder", baseVersion: 0 })
  t.board.note("context_suggestion_resolved", { id: "sg-abc12345", outcome: "dismissed" })
  assert.deepEqual(JSON.parse(JSON.stringify(t.board.records())), before)
  t.board.close()
  const replayed = t.reopen()
  try {
    assert.deepEqual(JSON.parse(JSON.stringify(replayed.records())), before)
    assert.equal(replayed.get(task.id).title, "Plain")
  } finally { replayed.close() }
})

test("an old context.yaml without version still reads", () => {
  const dir = tmp()
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "context.yaml"), "pitch: Ship\nstage: MVP\n")
  assert.equal(contextVersion(dir).version, 0)
  assert.equal(contextVersion(dir).savedBy, null)
  assert.equal(readContext(dir).pitch, "Ship")
})

test("GET /api/context lists suggestions against the current value", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init", project.dir]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  try {
    writeFileSync(join(project.dir, ".board/context.yaml"), "focus: Now\n")
    board.note("context_suggested", { id: "sg-1234abcd", field: "focus", from: "Then", to: "Later", reason: "shifted", role: "builder", baseVersion: 0, task: { id: "T-3", title: "Deploy" } })
    const needs = viewsFromBoard(board, { view: "needs", now: new Date("2026-06-01T00:00:00.000Z") }).needs as { items: unknown[]; contextSuggestions: { id: string; at: string; task: { id: string }; from: string }[] }
    assert.equal(needs.items.length, 0)
    assert.equal(needs.contextSuggestions.length, 1)
    assert.equal(needs.contextSuggestions[0]!.id, "sg-1234abcd")
    assert.equal(needs.contextSuggestions[0]!.from, "Now")
    assert.deepEqual(needs.contextSuggestions[0]!.task, { id: "T-3", title: "Deploy" })
  } finally { board.close() }
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  try {
    const body = await new Promise<string>((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1", port: web.port, path: "/api/context", method: "GET",
        headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}` },
      }, (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk) => chunks.push(chunk))
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
      })
      req.on("error", reject)
      req.end()
    })
    const parsed = JSON.parse(body) as { version: number; draft: unknown; updatedAt: string | null; suggestions: { id: string; from: string; to: string; role: string }[] }
    assert.equal(parsed.version, 0)
    assert.equal(parsed.draft, null)
    assert.ok(parsed.updatedAt)
    assert.equal(parsed.suggestions[0]!.id, "sg-1234abcd")
    assert.equal(parsed.suggestions[0]!.from, "Now")
    assert.equal(parsed.suggestions[0]!.to, "Later")
    assert.equal(parsed.suggestions[0]!.role, "builder")
  } finally { await web.close() }
})

test("the context form sends context_edit with baseVersion and a stale post is refused", async () => {
  assert.deepEqual(contextEditPayload(3, { pitch: "A", stage: "MVP", focus: "", guidance: "" }), {
    action: "context_edit", baseVersion: 3, fields: { pitch: "A", stage: "MVP", focus: "", guidance: "" },
  })
  const project = tmpProject()
  assert.equal(project.cli(["init", project.dir]).code, 0)
  writeFileSync(join(project.dir, ".board/context.yaml"), "version: 2\nsaved_by: you\nsaved_at: 2026-01-01T00:00:00.000Z\nfocus: Keep\n")
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const post = (payload: unknown) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const raw = JSON.stringify(payload)
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
      headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}`, origin: `http://127.0.0.1:${web.port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(raw)) },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.write(raw)
    req.end()
  })
  try {
    const stale = await post({ action: "context_edit", baseVersion: 1, fields: { focus: "Nope" } })
    assert.equal(stale.status, 409)
    const parsed = JSON.parse(stale.body) as { error: string; next: string }
    assert.equal(parsed.error, "context_stale")
    assert.equal(parsed.next, "reload")
    assert.match(readFileSync(join(project.dir, ".board/context.yaml"), "utf8"), /focus: Keep/)
  } finally { await web.close() }
})

test("context list shows the version, and set, approve and dismiss apply", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init", project.dir]).code, 0)
  writeFileSync(join(project.dir, ".board/context.yaml"), "focus: Keep\n")
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const made = runSuggest(board, "builder", { field: "focus", value: "Ship", reason: "finished the slice" })
  board.close()
  const lines: string[] = []
  const listed = await run(["context"], project.dir, (line) => lines.push(line))
  assert.equal(listed, 0)
  assert.match(lines.join("\n"), /version: 0/)
  assert.match(lines.join("\n"), /focus: Keep/)
  assert.match(lines.join("\n"), new RegExp(`${made.id} focus: "Keep" -> "Ship" \\(builder\\): finished the slice`))
  const acceptLines: string[] = []
  const accepting = run(["context", "approve", made.id!, "--wait", "3"], project.dir, (line) => acceptLines.push(line), (line) => acceptLines.push(line))
  const writer = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  try { await drainInbox(writer, join(project.dir, ".board")) } finally { writer.close() }
  assert.equal(await accepting, 0)
  assert.match(acceptLines.join("\n"), new RegExp(`approved ${made.id}`))
  assert.equal(readContext(join(project.dir, ".board")).focus, "Ship")
  const board2 = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const pitch = runSuggest(board2, "builder", { field: "pitch", value: "One board", reason: "name it" })
  board2.close()
  const dismissLines: string[] = []
  const dismissing = run(["context", "dismiss", pitch.id!, "--wait", "3"], project.dir, (line) => dismissLines.push(line), (line) => dismissLines.push(line))
  const writer2 = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  try { await drainInbox(writer2, join(project.dir, ".board")) } finally { writer2.close() }
  assert.equal(await dismissing, 0)
  assert.match(dismissLines.join("\n"), new RegExp(`dismissed ${pitch.id}`))
  const setLines: string[] = []
  const setting = run(["context", "set", "--pitch", "Open board", "--stage", "Live", "--wait", "3"], project.dir, (line) => setLines.push(line), (line) => setLines.push(line))
  const writer3 = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  try { await drainInbox(writer3, join(project.dir, ".board")) } finally { writer3.close() }
  assert.equal(await setting, 0)
  assert.match(setLines.join("\n"), /saved context/)
  assert.equal(readContext(join(project.dir, ".board")).pitch, "Open board")
  assert.equal(readContext(join(project.dir, ".board")).stage, "Live")
  assert.ok(contextVersion(join(project.dir, ".board")).version >= 2)
  const help = await run(["context", "--help"], project.dir, (line) => lines.push(line))
  assert.equal(help, 0)
  assert.match(lines.join("\n"), /openboard context approve/)
  assert.match(lines.join("\n"), /openboard context dismiss/)
  assert.match(lines.join("\n"), /openboard context set/)
})

test("addAgentNote still refuses a sixth file when called directly", () => {
  const { boardDir, board } = opened()
  try {
    for (let i = 0; i < 5; i++) addAgentNote(boardDir, "builder", `t${i}`, "x")
    assert.throws(() => addAgentNote(boardDir, "builder", "sixth", "y"), /delete one/i)
  } finally { board.close() }
})
