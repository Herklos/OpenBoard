import assert from "node:assert/strict"
import http from "node:http"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { actionFrom } from "../../src/actions.ts"
import { run } from "../../src/cli.ts"
import { contextVersion, readContext } from "../../src/context.ts"
import { pendingDraft } from "../../src/context/draft.ts"
import { loadConfig } from "../../src/config.ts"
import { applyItem, deposit, drainInbox, type InboxItem } from "../../src/inbox.ts"
import type { BoardEvent } from "../../src/events.ts"
import { Board, BoardError } from "../../src/store.ts"
import { runTool, TOOLS } from "../../src/tools.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { tmp, tmpBoard } from "../helpers.ts"

function ev(type: string, data: Record<string, unknown>, ts: string, seq = 1): BoardEvent {
  return { seq, ts, type, data, prev: "0", hash: "0" }
}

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

function ownerItem(action: string, args: Record<string, unknown>, id = "c".repeat(16)): InboxItem {
  return { version: 1, id, created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action, args }
}

function draftTool() {
  return TOOLS.find((item) => item.name === "board_context_draft")!
}

function runDraft(board: Board, agent: string, input: unknown, session = "s-plan") {
  return JSON.parse(runTool(draftTool(), board, { agent, session, model: "anthropic/claude" }, input).text) as {
    id?: string
    error?: string
    message?: string
  }
}

const PLAN = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }

function generate(board: Board, mode: "fill" | "update") {
  return applyItem(board, ownerItem("context_generate", { mode })) as { id: string; phase: string; step: string }
}

test("pendingDraft is the latest draft that was not discarded, saved or superseded", () => {
  const first = ev("context_drafted", {
    id: "dr-aaaaaaa1", task: "T-1", baseVersion: 0,
    fields: { pitch: { value: "One", evidence: [{ label: "README", ref: "README.md" }] } },
  }, "2026-01-01T00:00:00.000Z")
  const second = ev("context_drafted", {
    id: "dr-bbbbbbb2", task: "T-2", baseVersion: 1,
    fields: { focus: { value: "Next", evidence: [{ label: "docs", ref: "docs/DESIGN.md" }] } },
  }, "2026-01-02T00:00:00.000Z")
  assert.equal(pendingDraft([first])?.id, "dr-aaaaaaa1")
  assert.equal(pendingDraft([
    first,
    ev("context_draft_resolved", { id: "dr-aaaaaaa1", outcome: "superseded" }, "2026-01-01T00:00:01.000Z"),
    second,
  ])?.id, "dr-bbbbbbb2")
  assert.equal(pendingDraft([
    second,
    ev("context_draft_resolved", { id: "dr-bbbbbbb2", outcome: "saved" }, "2026-01-03T00:00:00.000Z"),
  ]), undefined)
  assert.equal(pendingDraft([
    second,
    ev("context_draft_resolved", { id: "dr-bbbbbbb2", outcome: "discarded" }, "2026-01-03T00:00:00.000Z"),
  ]), undefined)
  assert.equal(pendingDraft([
    ev("context_drafted", { id: "nope", task: "T-1", baseVersion: 0, fields: {} }, "2026-01-01T00:00:00.000Z"),
    ev("filed", { id: "T-1" }, "2026-01-04T00:00:00.000Z"),
  ]), undefined)
})

test("context_generate files one context-scan task and writes no context", () => {
  const { boardDir, board } = opened()
  try {
    assert.equal(existsSync(join(boardDir, "context.yaml")), false)
    const filed = generate(board, "fill")
    assert.equal(filed.step, "planner.investigate")
    const tasks = board.list().filter((record) => record.workflow === "context-scan")
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0]!.title, "Draft the product context from the repo")
    assert.equal(tasks[0]!.id, filed.id)
    assert.equal(existsSync(join(boardDir, "context.yaml")), false)
    assert.equal(tasks[0]!.fields.contextMode, "fill")
    assert.equal(tasks[0]!.fields.contextBaseVersion, 0)
  } finally { board.close() }
})

test("context_generate refuses scan_open, no_workflow and context_filled", () => {
  const { boardDir, board } = opened()
  try {
    const filed = generate(board, "fill")
    assert.throws(() => generate(board, "update"), (error: BoardError) => error.code === "scan_open" && error.message.includes(filed.id))
    const fresh = opened()
    try {
      writeFileSync(join(fresh.boardDir, "context.yaml"), "pitch: Already\n")
      assert.throws(() => generate(fresh.board, "fill"), (error: BoardError) => error.code === "context_filled" && error.next === "use update")
      rmSync(join(fresh.boardDir, "workflows", "context-scan.yaml"))
    } finally { fresh.board.close() }
    const bare = Board.open(join(fresh.boardDir, "log", "events.ndjson"), loadConfig(fresh.boardDir))
    try {
      assert.throws(() => generate(bare, "fill"), (error: BoardError) =>
        error.code === "no_workflow" && error.next === "openboard domain install engineering --force")
    } finally { bare.close() }
  } finally { board.close() }
})

test("a queued identical context_generate is not filed twice", () => {
  const { boardDir, board } = opened()
  try {
    const first = deposit(boardDir, "context_generate", { mode: "fill" })
    assert.throws(() => deposit(boardDir, "context_generate", { mode: "fill" }), (error: BoardError) => error.code === "scan_open")
    applyItem(board, first.item)
    assert.equal(board.list().filter((record) => record.workflow === "context-scan").length, 1)
  } finally { board.close() }
})

test("board_context_draft is refused outside a context-scan task and never writes context.yaml", () => {
  const { boardDir, board } = opened()
  try {
    const outside = runDraft(board, "planner", { fields: { pitch: { value: "Ship", evidence: [{ label: "README", ref: "README.md" }] } } })
    assert.equal(outside.error, "not_context_scan")
    const spike = board.file({ kind: "task", title: "Look", workflow: "spike" }, "owner")
    board.claim("planner", PLAN, spike.id)
    const held = runDraft(board, "planner", { fields: { pitch: { value: "Ship", evidence: [{ label: "README", ref: "README.md" }] } } })
    assert.equal(held.error, "not_context_scan")
    assert.equal(existsSync(join(boardDir, "context.yaml")), false)
    const owner = runDraft(board, "owner", { fields: {} })
    assert.equal(owner.error, "note_role")
  } finally { board.close() }
})

test("update mode drops a field equal to the current value", () => {
  const { boardDir, board } = opened()
  try {
    writeFileSync(join(boardDir, "context.yaml"), "pitch: Same\nversion: 2\n")
    const filed = generate(board, "update")
    board.claim("planner", PLAN, filed.id)
    const drafted = runDraft(board, "planner", {
      fields: {
        pitch: { value: "Same", evidence: [{ label: "README", ref: "README.md" }] },
        focus: { value: "Next", evidence: [{ label: "commits", ref: "git" }, { label: "README", ref: "README.md" }] },
      },
    })
    assert.match(drafted.id ?? "", /^dr-[0-9a-f]{8}$/)
    const pending = pendingDraft(board.events)
    assert.deepEqual(Object.keys(pending?.fields ?? {}), ["focus"])
    assert.equal(pending?.baseVersion, 2)
    assert.equal(pending?.task, filed.id)
    assert.equal(existsSync(join(boardDir, "context.yaml")) && readFileSync(join(boardDir, "context.yaml"), "utf8").includes("pitch: Same"), true)
    assert.equal(readContext(boardDir).focus, undefined)
  } finally { board.close() }
})

test("GET /api/context returns a generating draft and a ready draft, and recomputes current when stale", async () => {
  const { root, boardDir, board } = opened()
  writeFileSync(join(boardDir, "context.yaml"), "pitch: Old\nversion: 1\n")
  const filed = generate(board, "update")
  board.claim("planner", PLAN, filed.id)
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root, host: "127.0.0.1", port: 0 })
  const get = () => new Promise<Record<string, unknown>>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/context", method: "GET", headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    const generating = await get()
    const draft = generating.draft as { id: string; status: string; baseVersion: number; stale: boolean; fields: object; run: { agent: string; model: string; sources: string[] } }
    assert.equal(draft.status, "generating")
    assert.equal(draft.id, filed.id)
    assert.equal(draft.baseVersion, 1)
    assert.equal(draft.stale, false)
    assert.deepEqual(draft.fields, {})
    assert.equal(draft.run.agent, "planner")
    assert.ok(draft.run.model)
    assert.deepEqual(draft.run.sources, [])
    runDraft(board, "planner", {
      fields: { pitch: { value: "New pitch", evidence: [{ label: "README", ref: "README.md" }, { label: "README", ref: "README.md" }] } },
    })
    writeFileSync(join(boardDir, "context.yaml"), "pitch: Newer\nversion: 4\n")
    const ready = await get()
    const shown = ready.draft as { id: string; status: string; stale: boolean; baseVersion: number; run: { sources: string[] }; fields: { pitch: { value: string; current: string; evidence: { label: string }[] } } }
    assert.equal(shown.status, "ready")
    assert.match(shown.id, /^dr-/)
    assert.equal(shown.baseVersion, 1)
    assert.equal(shown.stale, true)
    assert.equal(shown.fields.pitch.value, "New pitch")
    assert.equal(shown.fields.pitch.current, "Newer")
    assert.deepEqual(shown.run.sources, ["README"])
    const needs = viewsFromBoard(board, { view: "needs", now: new Date(), boardDir }).needs as { contextDraft?: { id: string; count: number } }
    assert.equal(needs.contextDraft?.id, shown.id)
    assert.equal(needs.contextDraft?.count, 1)
    assert.equal(generating.stale, null)
    assert.equal(ready.stale, null)
  } finally {
    await web.close()
    board.close()
  }
})

test("GET /api/context stale is null on a fresh context and names ten cards done after an older save", async () => {
  const { root, boardDir, board } = opened()
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root, host: "127.0.0.1", port: 0 })
  const get = () => new Promise<Record<string, unknown>>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/context", method: "GET", headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    writeFileSync(join(boardDir, "context.yaml"), `pitch: Fresh\nversion: 1\nsaved_at: ${new Date().toISOString()}\n`)
    assert.equal((await get()).stale, null)
    const savedAt = new Date(Date.now() - 40 * 86_400_000).toISOString()
    writeFileSync(join(boardDir, "context.yaml"), `pitch: Old\nversion: 1\nsaved_at: ${savedAt}\n`)
    const scan = board.file({ kind: "task", title: "Draft the product context from the repo", workflow: "context-scan" }, "owner")
    board.claim("planner", PLAN, scan.id)
    board.submit(PLAN.session, scan.id, { summary: "scanned" })
    assert.equal(board.get(scan.id).run.phase, "done")
    for (let i = 0; i < 10; i++) {
      const task = board.file({ kind: "task", title: `Done ${i}`, workflow: "chore" }, "owner")
      const session = `b${i}`
      board.claim("builder", { session, model: "openai/gpt", agent: "builder" }, task.id)
      board.submit(session, task.id, { evidence: { check: "npm test", exit_code: 0 } })
      const review = `r${i}`
      board.claim("reviewer", { session: review, model: "anthropic/claude", agent: "reviewer" }, task.id)
      board.verify(review, task.id, { verdict: "accept" })
    }
    const stale = (await get()).stale as { reason: string }
    assert.equal(stale.reason, "10 cards done since the last save.")
  } finally {
    await web.close()
    board.close()
  }
})

test("context_save writes only accepted and edited fields, once, and refuses stale and empty saves", () => {
  const { boardDir, board } = opened()
  try {
    writeFileSync(join(boardDir, "context.yaml"), "pitch: Old\nfocus: Stay\nversion: 3\n")
    const filed = generate(board, "update")
    board.claim("planner", PLAN, filed.id)
    const drafted = runDraft(board, "planner", {
      fields: {
        pitch: { value: "New", evidence: [{ label: "README", ref: "README.md" }] },
        focus: { value: "Shift", evidence: [{ label: "docs", ref: "docs/" }] },
        guidance: { value: "Be brief", evidence: [{ label: "commits", ref: "git" }] },
      },
    })
    const id = drafted.id!
    assert.throws(() => applyItem(board, ownerItem("context_save", {
      draftId: id, baseVersion: 2, fields: { pitch: { decision: "accepted" } },
    })), (error: BoardError) => error.code === "context_stale")
    assert.match(readFileSync(join(boardDir, "context.yaml"), "utf8"), /pitch: Old/)
    assert.throws(() => applyItem(board, ownerItem("context_save", {
      draftId: id, baseVersion: 3, fields: { pitch: { decision: "rejected" }, focus: { decision: "rejected" } },
    })), (error: BoardError) => error.code === "nothing_to_save")
    applyItem(board, ownerItem("context_save", {
      draftId: id, baseVersion: 3,
      fields: {
        pitch: { decision: "accepted" },
        focus: { decision: "rejected" },
        guidance: { decision: "edited", value: "Edited guidance" },
      },
    }))
    assert.equal(readContext(boardDir).pitch, "New")
    assert.equal(readContext(boardDir).focus, "Stay")
    assert.equal(readContext(boardDir).guidance, "Edited guidance")
    assert.equal(contextVersion(boardDir).version, 4)
    assert.equal(contextVersion(boardDir).savedBy, `draft ${id}`)
    assert.equal(pendingDraft(board.events), undefined)
    assert.equal(board.events.filter((event) => event.type === "context_draft_resolved" && event.data.outcome === "saved").length, 1)
  } finally { board.close() }
})

test("context_draft_discard resolves the draft and context_save without a draft keeps decisions", () => {
  const { boardDir, board } = opened()
  try {
    const filed = generate(board, "fill")
    board.claim("planner", PLAN, filed.id)
    const drafted = runDraft(board, "planner", {
      fields: { pitch: { value: "Drafted", evidence: [{ label: "README", ref: "README.md" }] } },
    })
    applyItem(board, ownerItem("context_draft_discard", { id: drafted.id }))
    assert.equal(pendingDraft(board.events), undefined)
    assert.equal(existsSync(join(boardDir, "context.yaml")), false)
    applyItem(board, ownerItem("context_save", {
      baseVersion: 0,
      fields: { pitch: { decision: "edited", value: "By hand" }, focus: { decision: "rejected" } },
    }))
    assert.equal(readContext(boardDir).pitch, "By hand")
    assert.equal(readContext(boardDir).focus, undefined)
    assert.equal(contextVersion(boardDir).version, 1)
    assert.equal(contextVersion(boardDir).savedBy, "you")
  } finally { board.close() }
})

test("a journal without the new events replays the same records", () => {
  const { boardDir, board } = opened()
  const filed = board.file({ kind: "task", title: "Plain", workflow: "chore" }, "owner")
  const before = board.list().map((record) => ({ id: record.id, phase: record.run.phase, title: record.title }))
  board.note("context_drafted", { id: "dr-ccccccc3", task: filed.id, baseVersion: 0, fields: { pitch: { value: "X", evidence: [] } } })
  board.note("context_draft_resolved", { id: "dr-ccccccc3", outcome: "discarded" })
  board.close()
  const again = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  try {
    const after = again.list().map((record) => ({ id: record.id, phase: record.run.phase, title: record.title }))
    assert.deepEqual(after, before)
    assert.equal(again.get(filed.id).run.phase, "queued")
  } finally { again.close() }
})

test("context generate, draft, save and discard are inbox actions", async () => {
  const parsed = actionFrom({ action: "context_generate", mode: "update" })
  assert.deepEqual(parsed, { action: "context_generate", args: { mode: "update" } })
  const save = actionFrom({
    action: "context_save", baseVersion: 1, draftId: "dr-abcd1234",
    fields: { pitch: { decision: "accepted" }, guidance: { decision: "edited", value: "Text" } },
  })
  assert.equal("error" in save, false)
  assert.equal("error" in actionFrom({ action: "context_save", baseVersion: 1, fields: { pitch: { decision: "edited" } } }), true)
  const projectRoot = tmp()
  const source = opened()
  source.board.close()
  mkdirSync(join(projectRoot, ".board", "log"), { recursive: true })
  cpSync(source.boardDir, join(projectRoot, ".board"), { recursive: true })
  const lines: string[] = []
  const generating = run(["context", "generate", "--wait", "3"], projectRoot, (line) => lines.push(line), (line) => lines.push(line))
  const writer = Board.open(join(projectRoot, ".board/log/events.ndjson"), loadConfig(join(projectRoot, ".board")))
  try { await drainInbox(writer, join(projectRoot, ".board")) } finally { writer.close() }
  assert.equal(await generating, 0)
  assert.match(lines.join("\n"), /filed T-/)
  const shown: string[] = []
  assert.equal(await run(["context", "draft"], projectRoot, (line) => shown.push(line)), 0)
  assert.match(shown.join("\n"), /generating/)
})
