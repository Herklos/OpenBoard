import assert from "node:assert/strict"
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { boardAttach } from "../../src/attachments/agent.ts"
import { loadConfig } from "../../src/config.ts"
import { Board, BoardError } from "../../src/store.ts"
import { runTool, TOOLS } from "../../src/tools.ts"
import { A, tmpProject } from "../helpers.ts"

const MAX = 10 * 1024 * 1024

function project() {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  return { p, board }
}

function taskFor(board: Board) {
  const spec = board.file({ kind: "spec_row", title: "Spec" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  const task = board.file({ kind: "task", title: "Build", cites: [spec.id] }, "planner")
  board.submit("s-split", spec.id, { summary: "tasks" })
  return task
}

function file(dir: string, name: string, body: string | Buffer = "see me") {
  const path = join(dir, name)
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, body)
  return path
}

test("a leased builder attaches a file from its root", () => {
  const { p, board } = project()
  try {
    const task = taskFor(board)
    board.claim("builder", A, task.id)
    const path = file(p.dir, "shot.txt", "pixels")
    const who = { ...A, root: p.dir }
    const got = boardAttach.run(board, who, { id: task.id, path, purpose: "output", note: "the screen" }) as {
      id: string
      count: number
      attached: { name: string; type: string; bytes: number; sha256: string; purpose: string }
    }
    assert.equal(got.id, task.id)
    assert.equal(got.count, 1)
    assert.equal(got.attached.name, "shot.txt")
    assert.equal(got.attached.purpose, "output")
    assert.equal(got.attached.bytes, 6)
    const again = boardAttach.run(board, who, { id: task.id, path, purpose: "output" }) as { count: number; attached: { sha256: string } }
    assert.equal(again.count, 1)
    assert.equal(again.attached.sha256, got.attached.sha256)
    const added = board.events.filter((event) => event.type === "attachment_added" && event.data.id === task.id)
    assert.equal(added.length, 1)
    assert.equal(added[0]!.data.purpose, "output")
    assert.equal(added[0]!.data.role, "builder")
    assert.equal(added[0]!.data.session, A.session)
    assert.equal(added[0]!.data.model, A.model)
    assert.equal(added[0]!.data.note, "the screen")
    const read = TOOLS.find((tool) => tool.name === "board_get")!
    const view = read.run(board, A, { id: task.id }) as { attachments?: { name: string; purpose?: string; by?: string; path: string }[] }
    assert.equal(view.attachments?.[0]?.purpose, "output")
    assert.equal(view.attachments?.[0]?.by, "builder")
    assert.ok(view.attachments?.[0]?.path.startsWith("/"))
  } finally { board.close() }
})

test("board_attach refuses the paths and roles it must not take", () => {
  const { p, board } = project()
  const outside = file(dirname(p.dir), "agent-attach-outside.txt", "nope")
  try {
    const task = taskFor(board)
    const who = { ...A, root: p.dir }
    const inside = file(p.dir, "ok.txt")
    const link = join(p.dir, "link.txt")
    symlinkSync(inside, link)
    mkdirSync(join(p.dir, ".git"), { recursive: true })
    mkdirSync(join(p.dir, ".board", "notes"), { recursive: true })
    const cases: { name: string; who?: typeof who; input: Record<string, unknown>; code: string; run?: boolean }[] = [
      { name: "no lease", who: { ...who, session: "s-other", agent: "builder" }, input: { id: task.id, path: inside, purpose: "input" }, code: "not_yours" },
      { name: "outside", input: { id: task.id, path: outside, purpose: "input" }, code: "outside" },
      { name: "symlink", input: { id: task.id, path: link, purpose: "input" }, code: "symlink" },
      { name: ".env", input: { id: task.id, path: file(p.dir, ".env", "SECRET=1"), purpose: "input" }, code: "secret_name" },
      { name: ".git", input: { id: task.id, path: file(p.dir, ".git/config", "x"), purpose: "input" }, code: "protected_path" },
      { name: ".board", input: { id: task.id, path: file(p.dir, ".board/notes/a.txt", "x"), purpose: "input" }, code: "protected_path" },
      { name: "purpose", input: { id: task.id, path: inside, purpose: "proof" }, code: "invalid_purpose" },
      { name: "empty", input: { id: task.id, path: file(p.dir, "empty.txt", ""), purpose: "input" }, code: "empty" },
      { name: "too large", input: { id: task.id, path: file(p.dir, "big.bin", Buffer.alloc(MAX + 1, 1)), purpose: "input" }, code: "too_large" },
    ]
    board.claim("builder", A, task.id)
    for (const row of cases) {
      assert.throws(() => boardAttach.run(board, row.who ?? who, row.input), (error: unknown) => error instanceof BoardError && error.code === row.code && Boolean(error.next), row.name)
    }
    for (let n = 0; n < 6; n++) boardAttach.run(board, who, { id: task.id, path: file(p.dir, `a${n}.txt`, `n${n}`), purpose: "output" })
    assert.throws(() => boardAttach.run(board, who, { id: task.id, path: file(p.dir, "a6.txt", "n6"), purpose: "output" }), (error: unknown) => error instanceof BoardError && error.code === "agent_attachment_limit")
    const refused = runTool(boardAttach, board, { session: "s-chat", model: "", agent: "primary", root: p.dir }, { id: task.id, path: inside, purpose: "input" })
    assert.equal(refused.ok, false)
    assert.equal(JSON.parse(refused.text).error, "primary_read_only")
  } finally {
    board.close()
  }
})

test("the role that filed the record may attach before a claim", () => {
  const { p, board } = project()
  try {
    const task = taskFor(board)
    const path = file(p.dir, "mock.txt", "wireframe")
    const planner = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner", root: p.dir }
    const got = boardAttach.run(board, planner, { id: task.id, path, purpose: "input" }) as { attached: { purpose: string } }
    assert.equal(got.attached.purpose, "input")
    assert.equal(board.events.find((event) => event.type === "attachment_added")?.data.role, "planner")
    assert.throws(() => boardAttach.run(board, { ...A, root: p.dir }, { id: task.id, path, purpose: "input" }), (error: unknown) => error instanceof BoardError && error.code === "not_yours")
  } finally { board.close() }
})
