import assert from "node:assert/strict"
import http from "node:http"
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { actionFrom } from "../src/actions.ts"
import { run } from "../src/cli.ts"
import { readContext } from "../src/context.ts"
import { pendingProposals, refuseIfTooMany } from "../src/context-proposals.ts"
import { loadConfig } from "../src/config.ts"
import { applyItem, drainInbox, type InboxItem } from "../src/inbox.ts"
import { Board, BoardError, type BoardEvent } from "../src/store.ts"
import { runTool, TOOLS } from "../src/tools.ts"
import { viewsFromBoard } from "../src/views.ts"
import { tmp, tmpBoard, tmpProject } from "./helpers.ts"

function ev(type: string, data: Record<string, unknown>, ts: string, seq = 1): BoardEvent {
  return { seq, ts, type, data, prev: "0", hash: "0" }
}

function proposed(id: string, field: string, extra: Record<string, unknown> = {}, ts = "2026-01-01T00:00:00.000Z") {
  return ev("context_proposed", { id, field, current: "old", proposed: "new", reason: "because", by: "builder", ...extra }, ts)
}

test("pendingProposals keeps proposed rows, drops resolved ones, and ignores malformed events", () => {
  const focus = proposed("cp-aaaaaaa1", "focus", {}, "2026-01-01T00:00:00.000Z")
  const pitch = proposed("cp-bbbbbbb2", "pitch", { current: "", proposed: "Ship", task: "T-1" }, "2026-01-02T00:00:00.000Z")
  const again = proposed("cp-cccccccc", "focus", { current: "old", proposed: "newer", reason: "later" }, "2026-01-03T00:00:00.000Z")
  const events = [
    focus,
    ev("context_proposed", { id: "nope", field: "focus", current: "", proposed: "x", reason: "r", by: "builder" }, "2026-01-01T00:00:01.000Z"),
    ev("context_proposed", { id: "cp-dddddddd", field: "mood", current: "", proposed: "x", reason: "r", by: "builder" }, "2026-01-01T00:00:02.000Z"),
    ev("context_proposal_resolved", { id: "cp-aaaaaaa1", outcome: "maybe" }, "2026-01-01T00:00:03.000Z"),
    pitch,
    ev("context_proposal_resolved", { id: "cp-bbbbbbb2", outcome: "dismissed" }, "2026-01-02T00:00:01.000Z"),
    again,
    ev("context_proposal_resolved", { id: "cp-aaaaaaa1", outcome: "superseded" }, "2026-01-03T00:00:01.000Z"),
    ev("filed", { id: "T-1" }, "2026-01-04T00:00:00.000Z"),
  ]
  const pending = pendingProposals(events)
  assert.deepEqual(pending.map((row) => row.id), ["cp-cccccccc"])
  assert.equal(pending[0]!.field, "focus")
  assert.equal(pending[0]!.proposed, "newer")
  assert.equal(pending[0]!.at, "2026-01-03T00:00:00.000Z")
  const both = pendingProposals([focus, pitch])
  assert.deepEqual(both.map((row) => row.field), ["focus", "pitch"])
  assert.equal(both[1]!.task, "T-1")
  const one = pendingProposals([focus, pitch, again])
  assert.deepEqual(one.map((row) => `${row.field}:${row.id}`), ["pitch:cp-bbbbbbb2", "focus:cp-cccccccc"])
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
  return TOOLS.find((item) => item.name === "board_context_propose")!
}

function runPropose(board: Board, agent: string, input: unknown) {
  return JSON.parse(runTool(tool(), board, { agent, session: "s", model: "m" }, input).text) as {
    id?: string
    field?: string
    state?: string
    error?: string
    message?: string
    next?: string
  }
}

test("board_context_propose is agent-only, validates, supersedes, and does not write context.yaml", async () => {
  const held = opened()
  const { board, boardDir } = held
  try {
    writeFileSync(join(boardDir, "context.yaml"), "focus: Keep\nstage: MVP\n")
    const before = readFileSync(join(boardDir, "context.yaml"), "utf8")
    const task = board.file({ kind: "task", title: "Context" }, "owner")
    assert.ok(runPropose(board, "owner", { field: "focus", proposed: "Next", reason: "done" }).error)
    assert.ok(runPropose(board, "primary", { field: "focus", proposed: "Next", reason: "done" }).error)
    assert.equal(runPropose(board, "builder", { field: "focus", proposed: "Keep", reason: "same" }).error, "no_change")
    assert.equal(runPropose(board, "builder", { field: "stage", proposed: "Beta", reason: "no" }).error, "invalid")
    assert.equal(runPropose(board, "builder", { field: "pitch", proposed: "p".repeat(151), reason: "long" }).error, "too_large")
    assert.ok(runPropose(board, "builder", { field: "focus", proposed: "Next", reason: "" }).error)
    assert.ok(runPropose(board, "builder", { field: "focus", proposed: "Next", reason: "r".repeat(301) }).error)
    assert.ok(runPropose(board, "builder", { field: "focus", proposed: "Next", reason: "because", task: "T-99" }).error)
    const first = runPropose(board, "builder", { field: "focus", proposed: "Next", reason: "the work moved", task: task.id })
    assert.equal(first.error, undefined)
    assert.equal(first.state, "pending")
    assert.match(first.id ?? "", /^cp-[0-9a-f]{8}$/)
    const second = runPropose(board, "builder", { field: "focus", proposed: "Later", reason: "narrower" })
    assert.equal(second.state, "pending")
    const pending = pendingProposals(board.events)
    assert.deepEqual(pending.map((row) => row.id), [second.id])
    assert.equal(pending[0]!.current, "Keep")
    assert.equal(board.events.some((event) => event.type === "context_proposal_resolved" && event.data.id === first.id && event.data.outcome === "superseded"), true)
    assert.equal(readFileSync(join(boardDir, "context.yaml"), "utf8"), before)
    assert.throws(() => refuseIfTooMany(6), (error: unknown) => error instanceof BoardError && error.code === "too_many_proposals" && error.next === "Ask the owner to accept or dismiss one.")
    assert.equal(existsSync(join(boardDir, "context.yaml")), true)
    const { sessionContext } = await import("../src/context.ts")
    const text = sessionContext(boardDir)
    assert.match(text, /board_context_propose/)
    assert.match(text, /the owner decides/)
  } finally { board.close() }
})

function ownerItem(action: string, args: Record<string, unknown>, id = "c".repeat(16)): InboxItem {
  return { version: 1, id, created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action, args }
}

test("accept writes context.yaml and resolves; dismiss and unknown ids do not", () => {
  const { board, boardDir } = opened()
  try {
    writeFileSync(join(boardDir, "context.yaml"), "focus: Keep\n")
    const made = runPropose(board, "builder", { field: "focus", proposed: "Ship the notes", reason: "notes landed" })
    const id = made.id!
    assert.equal("error" in actionFrom({ action: "context_accept", id }), false)
    assert.equal("error" in actionFrom({ action: "context_dismiss", id }), false)
    assert.equal("error" in actionFrom({ action: "context_accept" }), true)
    applyItem(board, ownerItem("context_accept", { id, value: "Ship the edited notes" }))
    assert.equal(readContext(boardDir).focus, "Ship the edited notes")
    assert.equal(pendingProposals(board.events).length, 0)
    const resolved = board.events.filter((event) => event.type === "context_proposal_resolved")
    assert.equal(resolved.at(-1)!.data.outcome, "accepted")
    assert.equal(resolved.at(-1)!.data.value, "Ship the edited notes")
    assert.equal(board.events.some((event) => event.type === "inbox_applied" && event.data.action === "context_accept"), true)
    assert.throws(() => applyItem(board, ownerItem("context_accept", { id }, "d".repeat(16))), /not_found/)
    const other = runPropose(board, "reviewer", { field: "pitch", proposed: "A board", reason: "pitch was empty" })
    applyItem(board, ownerItem("context_dismiss", { id: other.id }, "e".repeat(16)))
    assert.equal(readContext(boardDir).pitch, undefined)
    assert.equal(board.events.some((event) => event.type === "context_proposal_resolved" && event.data.id === other.id && event.data.outcome === "dismissed"), true)
    assert.equal(board.events.some((event) => event.type === "inbox_applied" && event.data.action === "context_dismiss"), true)
    assert.throws(() => applyItem(board, ownerItem("context_dismiss", { id: other.id }, "f".repeat(16))), /not_found/)
  } finally { board.close() }
})

test("context proposal events do not change replayed records", () => {
  const t = tmpBoard()
  const task = t.board.file({ kind: "task", title: "Plain" }, "owner")
  const before = JSON.parse(JSON.stringify(t.board.records()))
  t.board.note("context_proposed", { id: "cp-abc12345", field: "focus", current: "", proposed: "Next", reason: "because", by: "builder" })
  t.board.note("context_proposal_resolved", { id: "cp-abc12345", outcome: "dismissed" })
  assert.deepEqual(JSON.parse(JSON.stringify(t.board.records())), before)
  t.board.close()
  const replayed = t.reopen()
  try {
    assert.deepEqual(JSON.parse(JSON.stringify(replayed.records())), before)
    assert.equal(replayed.get(task.id).title, "Plain")
    const stripped = replayed.events.filter((event) => event.type !== "context_proposed" && event.type !== "context_proposal_resolved")
    assert.equal(stripped.length, replayed.events.length - 2)
  } finally { replayed.close() }
})

test("GET /api/context and the needs view list pending proposals", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init", project.dir]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  try {
    writeFileSync(join(project.dir, ".board/context.yaml"), "focus: Now\n")
    board.note("context_proposed", { id: "cp-1234abcd", field: "focus", current: "Now", proposed: "Later", reason: "shifted", by: "builder", task: "T-3" })
    const needs = viewsFromBoard(board, { view: "needs", now: new Date("2026-06-01T00:00:00.000Z") }).needs as { items: unknown[]; contextProposals: { id: string; at: string; task: string }[] }
    assert.equal(needs.items.length, 0)
    assert.equal(needs.contextProposals.length, 1)
    assert.equal(needs.contextProposals[0]!.id, "cp-1234abcd")
    assert.equal(needs.contextProposals[0]!.task, "T-3")
    assert.ok(needs.contextProposals[0]!.at)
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
    const parsed = JSON.parse(body) as { focus: string; proposals: { id: string; field: string; current: string; proposed: string; reason: string; by: string; task: string }[] }
    assert.equal(parsed.focus, "Now")
    assert.equal(parsed.proposals[0]!.id, "cp-1234abcd")
    assert.equal(parsed.proposals[0]!.proposed, "Later")
    assert.equal(parsed.proposals[0]!.by, "builder")
  } finally { await web.close() }
})

test("context list, accept, dismiss and set print a sentence", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init", project.dir]).code, 0)
  writeFileSync(join(project.dir, ".board/context.yaml"), "focus: Keep\n")
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const made = runPropose(board, "builder", { field: "focus", proposed: "Ship", reason: "finished the slice", task: board.file({ kind: "task", title: "Slice" }, "owner").id })
  board.close()
  const lines: string[] = []
  const listed = await run(["context"], project.dir, (line) => lines.push(line))
  assert.equal(listed, 0)
  assert.match(lines.join("\n"), /focus: Keep/)
  assert.match(lines.join("\n"), new RegExp(`${made.id} focus: "Keep" -> "Ship" \\(builder, T-\\d+\\): finished the slice`))
  const listedAs = await run(["context", "list"], project.dir, () => {})
  assert.equal(listedAs, 0)
  const acceptLines: string[] = []
  const accepting = run(["context", "accept", made.id!, "--wait", "3"], project.dir, (line) => acceptLines.push(line), (line) => acceptLines.push(line))
  const writer = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  try { await drainInbox(writer, join(project.dir, ".board")) } finally { writer.close() }
  assert.equal(await accepting, 0)
  assert.match(acceptLines.join("\n"), new RegExp(`accepted ${made.id}`))
  const board2 = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const pitch = runPropose(board2, "builder", { field: "pitch", proposed: "One board", reason: "name it" })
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
  const help = await run(["context", "--help"], project.dir, (line) => lines.push(line))
  assert.equal(help, 0)
  assert.match(lines.join("\n"), /openboard context accept/)
  assert.match(lines.join("\n"), /openboard context dismiss/)
  assert.match(lines.join("\n"), /openboard context set/)
})
