import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { appendActivity } from "../../src/activity.ts"
import { lifeOf, noteLife } from "../../src/session-log/life.ts"
import { presentLines, readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { childSessionEnded } from "../../src/session-log/events.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { Runner } from "../../src/runner/class.ts"
import type { ActiveSession } from "../../src/runner/types.ts"
import { tmpBoard } from "../helpers.ts"

const armOut = join(mkdtempSync(join(tmpdir(), "ob-arm-")), "arm.mjs")
await build({
  stdin: {
    contents: `export { armCss } from "./src/web/app/log/entry.tsx"\n`,
    resolveDir: new URL("../..", import.meta.url).pathname,
    sourcefile: "arm-entry.ts",
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile: armOut,
  jsx: "automatic",
  jsxImportSource: "preact",
})
const { armCss } = await import(armOut) as { armCss: () => Promise<void> }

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
})

test("an unclosed json secret field is redacted", () => {
  const dir = board()
  const raw = text(dir, "s", '{"api_key": "hello world secret value')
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

test("a new execution clears a stale life outcome", () => {
  const dir = board()
  const id = "ses_turn"
  const now = new Date("2026-06-01T00:00:00.000Z")
  appendActivity(dir, { session: id, role: "builder", type: "start" }, now)
  noteLife(dir, id, { started: "2026-06-01T00:00:00.000Z", ended: "2026-06-01T00:01:00.000Z", outcome: "done" })
  const w = writer(dir)
  w.onEvent({ type: "session.execution.started", data: { sessionID: id } })
  w.close()
  const life = lifeOf(dir, id)
  assert.equal(life?.outcome, undefined)
  assert.equal(life?.ended, undefined)
  const page = readTranscript(dir, id, 0, undefined, { show: ["text"], readOnly: false, roots: [] })
  assert.equal(page?.head.state, "running")
  assert.equal(page?.head.endedAt, undefined)
})

test("a retained child and grandchild keep the parent card", () => {
  const t = tmpBoard()
  const now = new Date("2026-06-01T00:00:00.000Z")
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => now, sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const boardWithTree = runner.deps.board as { worktree: (id: string) => { path: string } | undefined }
  boardWithTree.worktree = (id: string) => id === "card-a" ? { path: "/trees/card-a" } : undefined
  const session = { role: "builder", card: "card-a", lastActivity: 0, startedAt: now.getTime(), steps: 1, noneInARow: 0, progress: true, stepLimit: 30 } as ActiveSession
  runner.active.set("parent", session)
  runner.noteChild("parent", "child")
  runner.noteChild("child", "grand")
  runner.keepChildren("parent")
  runner.active.delete("parent")
  assert.equal(runner.cardOf("child"), "card-a")
  assert.equal(runner.cardOf("grand"), "card-a")
  assert.equal(runner.directoryOf("child"), "/trees/card-a")
  assert.equal(runner.directoryOf("grand"), "/trees/card-a")
})

test("armCss resolves when the stylesheet is already applied", async () => {
  const links: { id: string; sheet: object | null }[] = []
  const g = globalThis as { document: { getElementById: (id: string) => unknown; head: { appendChild: (el: unknown) => unknown }; createElement: (name: string) => unknown } }
  const real = g.document
  g.document = {
    getElementById: (id: string) => links.find((link) => link.id === id) ?? null,
    createElement: () => ({ id: "", rel: "", href: "", sheet: null as object | null, onload: null, onerror: null, remove() {} }),
    head: { appendChild(el: { id: string; sheet: object | null }) { el.sheet = {}; links.push(el); return el } },
  }
  let settled = false
  const pending = armCss().then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, true)
  await pending
  g.document = real
})

test("presentLines strips tool bodies when output is off", () => {
  const dir = board()
  const [row] = presentLines(dir, [{
    ts: "2026-06-01T00:00:00.000Z", id: "t", type: "tool", tool: "bash", status: "completed",
    input: "secret-in", output: "secret-out", diff: "secret-diff", clipped: "2 lines", cmd: "secret-cmd",
  }], { readOnly: false, show: ["text"] })
  assert.equal(row?.type, "tool")
  if (row?.type !== "tool") return
  assert.equal(row.input, undefined)
  assert.equal(row.output, undefined)
  assert.equal(row.diff, undefined)
  assert.equal(row.clipped, undefined)
  assert.equal(row.cmd, undefined)
  assert.equal(row.tool, "bash")
})
