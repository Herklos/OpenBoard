import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendActivity } from "../../src/activity.ts"
import { fileGen, readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { redactSecrets } from "../../src/session-log/redact.ts"
import { sealToolLine } from "../../src/session-log/shape.ts"
import { FILE_CAP, PAGE_BYTES } from "../../src/session-log/types.ts"
import { watchSessionLogs } from "../../src/session-log/route.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { Runner } from "../../src/runner/class.ts"
import type { ActiveSession } from "../../src/runner/types.ts"
import { tmpBoard } from "../helpers.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-r18-")), ".board")
const writer = (dir: string, show: string[] = ["text", "reasoning", "output"]) => attachTranscript(dir, {
  owns: () => true, show: () => show, now: () => new Date("2026-06-01T00:00:00.000Z"), roots: () => ["/proj"],
})

test("spaced assignments and tool input keys are redacted", () => {
  assert.equal(redactSecrets("password: hunter2hunter2").includes("hunter2hunter2"), false)
  assert.match(redactSecrets("token: mysecrettoken12345"), /token: \[redacted\]/)
  assert.match(redactSecrets("apiKey: plain-api-key-value-here"), /apiKey: \[redacted\]/)
  assert.match(redactSecrets('API_KEY = "secret"'), /API_KEY = \[redacted\]/)
  assert.match(redactSecrets("TOKEN = secret"), /TOKEN = \[redacted\]/)
  assert.equal(redactSecrets("remember your password manager later"), "remember your password manager later")
  const dir = board()
  const w = writer(dir, ["output"])
  w.onEvent({
    type: "message.part.updated",
    data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "bash", state: { status: "completed", input: { command: "echo ok", password: "hunter2hunter2", token: "mysecrettoken12345", apiKey: "plain-api-key-value-here", note: "output: true" } } } },
  })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(raw.includes("hunter2hunter2"), false)
  assert.equal(raw.includes("mysecrettoken12345"), false)
  assert.equal(raw.includes("plain-api-key-value-here"), false)
  assert.match(raw, /output: true/)
  w.close()
})

test("GET and SSE drop text and reasoning bodies when those gates are off", async () => {
  const dir = board()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const file = sessionPath(dir, "ses_gate")
  const row = (id: string, type: "text" | "reasoning", add: string, ts: string) => JSON.stringify({ ts, id, type, add, end: true }) + "\n"
  writeFileSync(file, row("t", "text", "SECRETTEXT", "2026-06-01T00:00:00.000Z") + row("r", "reasoning", "SECRETTHINK", "2026-06-01T00:00:01.000Z"))
  const page = readTranscript(dir, "ses_gate", 0, undefined, { show: [], readOnly: false, roots: [] })
  const body = JSON.stringify(page?.lines ?? [])
  assert.equal(body.includes("SECRETTEXT"), false)
  assert.equal(body.includes("SECRETTHINK"), false)
  assert.equal(page?.lines.some((line) => line.type === "text" || line.type === "reasoning"), true)
  const events: { lines: { add?: string }[] }[] = []
  const watch = watchSessionLogs(dir, (event) => events.push(event), { readOnly: () => false, roots: [], show: () => [] })
  await new Promise((resolve) => setTimeout(resolve, 30))
  appendFileSync(file, row("t2", "text", "MORETEXT", "2026-06-01T00:00:02.000Z") + row("r2", "reasoning", "MORETHINK", "2026-06-01T00:00:03.000Z"))
  let hit = false
  for (let i = 0; i < 30 && !hit; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    hit = events.some((event) => event.lines.some((line) => line.add === undefined))
  }
  watch.close()
  const live = JSON.stringify(events)
  assert.equal(hit, true)
  assert.equal(live.includes("MORETEXT"), false)
  assert.equal(live.includes("MORETHINK"), false)
})

test("grandchild activity still refreshes the live parent after the middle session ends", () => {
  const t = tmpBoard()
  let now = 1_000_000
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => new Date(now), sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const session = { role: "builder", lastActivity: now, startedAt: now, steps: 0, noneInARow: 0, progress: false, stepLimit: 30, card: "T-1" } as ActiveSession
  runner.active.set("parent", session)
  t.board.state.runner.worktrees["T-1"] = { path: "/tmp/wt-parent", branch: "board/T-1", base: "main", head: "abc" }
  runner.noteChild("parent", "middle")
  runner.noteChild("middle", "grand")
  assert.equal(runner.cardOf("middle"), "T-1")
  assert.equal(runner.cardOf("grand"), "T-1")
  assert.equal(runner.directoryOf("middle"), "/tmp/wt-parent")
  assert.equal(runner.directoryOf("grand"), "/tmp/wt-parent")
  runner.childDone("middle")
  now += 90_000
  runner.noteActivity("grand")
  assert.equal(session.lastActivity, now)
  assert.equal(runner.cardOf("grand"), "T-1")
  assert.equal(runner.directoryOf("grand"), "/tmp/wt-parent")
  assert.equal(runner.cardOf("stranger"), undefined)
})

test("file generation ignores ctime when birthtime is missing", () => {
  const head = Buffer.from('{"id":"a"}\n')
  const first = fileGen({ dev: 7, ino: 9, birthtimeMs: 0, ctimeMs: 10 }, head)
  const again = fileGen({ dev: 7, ino: 9, birthtimeMs: 0, ctimeMs: 99 }, head)
  assert.equal(again, first)
  assert.notEqual(fileGen({ dev: 7, ino: 10, birthtimeMs: 0, ctimeMs: 99 }, head), first)
})

test("a lagged transcript is streamed in page-sized events", async () => {
  const dir = board()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const file = sessionPath(dir, "ses_big")
  const line = JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "row", type: "text", add: "y".repeat(180), end: true }) + "\n"
  const count = Math.ceil((PAGE_BYTES + line.length) / Buffer.byteLength(line))
  const events: unknown[] = []
  const watch = watchSessionLogs(dir, (event) => events.push(event), { readOnly: () => false, roots: [], show: () => ["text"] })
  await new Promise((resolve) => setTimeout(resolve, 20))
  writeFileSync(file, line.repeat(count))
  for (let i = 0; i < 40 && events.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  watch.close()
  assert.ok(events.length >= 2)
  for (const event of events) assert.ok(Buffer.byteLength(JSON.stringify(event)) <= PAGE_BYTES)
})

test("a transcript already at the cap gains a cap marker when adopted", () => {
  const dir = board()
  const file = sessionPath(dir, "ses_ok")
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  writeFileSync(file, Buffer.alloc(FILE_CAP, 0x0a))
  const w = writer(dir, ["output"])
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "secret-body.ts" } } } } })
  w.flush()
  const raw = readFileSync(file, "utf8")
  assert.match(raw, /"type":"cap"/)
  assert.equal(raw.includes("secret-body.ts"), false)
  appendActivity(dir, { session: "ses_ok", role: "builder", type: "tool", tool: "read", target: "daily.ts", ok: true, call: "daily" }, new Date("2026-06-02T00:00:00.000Z"))
  const page = readTranscript(dir, "ses_ok", Buffer.byteLength(raw), undefined, { show: ["output"], readOnly: false, roots: [] })
  assert.equal(page?.lines.some((line) => line.type === "tool" && line.id === "daily"), true)
  w.close()
})

test("sealToolLine drops cmd when the output gate is off", () => {
  const sealed = sealToolLine({ cmd: "echo SECRETCMD", input: "password: hunter2hunter2", output: "out" }, false, [])
  assert.equal(sealed.cmd, undefined)
  assert.equal(sealed.input, undefined)
  assert.equal(sealed.output, undefined)
})
