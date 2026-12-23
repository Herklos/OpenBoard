import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { childSessionEnded } from "../../src/session-log/events.ts"
import { sessionPath } from "../../src/session-log/read.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { Runner } from "../../src/runner/class.ts"
import type { ActiveSession } from "../../src/runner/types.ts"
import { tmpBoard } from "../helpers.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-r19-")), ".board")
const writer = (dir: string) => attachTranscript(dir, {
  owns: () => true, show: () => ["text", "output"], now: () => new Date("2026-06-01T00:00:00.000Z"), roots: () => [],
})

function text(dir: string, id: string, body: string) {
  const w = writer(dir)
  w.onEvent({ type: "message.part.updated", data: { sessionID: id, part: { id: "p", type: "text", text: body, time: { end: 1 } } } })
  w.flush()
  w.close()
  return readFileSync(sessionPath(dir, id), "utf8")
}

test("unclosed quoted secrets are redacted to the end of the line", () => {
  const dir = board()
  const key = text(dir, "s", 'API_KEY: "hello world secret value and more')
  assert.equal(key.includes("hello"), false)
  assert.match(key, /API_KEY: \[redacted\]/)
  const flag = text(dir, "s2", '--token "hello world secret')
  assert.equal(flag.includes("hello"), false)
  assert.match(flag, /--token \[redacted\]/)
  const raw = text(dir, "s3", '{"api_key": "hello world secret value')
  assert.equal(raw.includes("hello"), false)
  const add = JSON.parse(raw.trim()).add as string
  assert.equal(add, '{"api_key": "[redacted]"')
})

test("idle seals open parts and keeps the child, terminal events unlink it", () => {
  const dir = board()
  const w = writer(dir)
  const open = (type: string, status?: unknown) => {
    w.onEvent({ type: "session.text.delta", data: { sessionID: "child", assistantMessageID: "m", ordinal: 1, delta: "open-tail" } })
    w.onEvent({ type, data: { sessionID: "child", ...(status === undefined ? {} : { status }) } })
    w.flush()
  }
  open("session.idle")
  const idle = readFileSync(sessionPath(dir, "child"), "utf8")
  assert.match(idle, /open-tail/)
  assert.match(idle, /"end":true/)
  assert.equal(w.peek().parts, 0)
  w.onEvent({ type: "session.text.delta", data: { sessionID: "child", assistantMessageID: "n", ordinal: 2, delta: "after-idle" } })
  w.onEvent({ type: "session.status", data: { sessionID: "child", status: { type: "idle" } } })
  w.flush()
  const status = readFileSync(sessionPath(dir, "child"), "utf8")
  assert.match(status, /after-idle/)
  w.onEvent({ type: "session.text.ended", data: { sessionID: "child", assistantMessageID: "o", ordinal: 3, text: "next-turn" } })
  w.flush()
  assert.match(readFileSync(sessionPath(dir, "child"), "utf8"), /next-turn/)
  w.close()
  const t = tmpBoard()
  const now = new Date("2026-06-01T00:00:00.000Z")
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => now, sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const session = { role: "builder", card: "card-a", lastActivity: 0, startedAt: now.getTime(), steps: 0, noneInARow: 0, progress: false, stepLimit: 30 } as ActiveSession
  runner.active.set("parent", session)
  runner.noteChild("parent", "child")
  for (const type of ["session.idle", "session.status"]) {
    assert.equal(childSessionEnded(type, { status: { type: "idle" } }), false)
    assert.equal(runner.tracking("child"), true)
  }
  for (const type of ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted", "session.execution.ended", "session.deleted", "session.error"]) {
    runner.noteChild("parent", "child")
    if (childSessionEnded(type) && (runner.children.has("child") || runner.retained.has("child"))) runner.childDone("child")
    assert.equal(runner.tracking("child"), false, type)
  }
})
