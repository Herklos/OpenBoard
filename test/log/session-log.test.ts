import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendActivity } from "../../src/activity.ts"
import { Runner } from "../../src/runner.ts"
import { readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { publicHostPath } from "../../src/session-log/shape.ts"
import { PAGE_BYTES } from "../../src/session-log/types.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { watchSessionLogs } from "../../src/session-log/route.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-review-")), ".board")
const opts = { show: ["text", "output"] as string[], readOnly: false, roots: [] as string[] }

test("tool meta is allowlisted and free-form fields are redacted when output is off", () => {
  const dir = board()
  const secret = "sk-" + "a".repeat(24)
  const w = attachTranscript(dir, { owns: () => true, show: () => ["text"], now: () => new Date("2026-06-01T00:00:00.000Z") })
  w.onEvent({
    type: "message.part.updated",
    data: {
      sessionID: "ses_ok",
      part: {
        id: "t", callID: "c", type: "tool", tool: "board_block",
        state: { status: "completed", title: `cause ${secret}`, input: { id: "T-1", kind: `kind ${secret} leaked`, cause: secret } },
      },
    },
  })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(raw.includes(secret), false)
  assert.equal(raw.includes("leaked"), false)
  const stored = JSON.parse(raw.trim()) as { title?: string; meta?: string; target?: string }
  assert.equal(stored.target, "T-1")
  assert.match(stored.title ?? "", /\[redacted\]/)
  w.close()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const planted = sessionPath(dir, "ses_read")
  writeFileSync(planted, JSON.stringify({
    ts: "2026-06-01T00:00:00.000Z", id: "m", type: "tool", tool: "bash", status: "completed",
    title: `see ${secret}`, meta: `output ${secret}`, target: "npm test", input: secret, child: "not a safe id",
  }) + "\n")
  const page = readTranscript(dir, "ses_read", 0, undefined, { show: ["text", "output"], readOnly: true, roots: [] })
  const tool = page?.lines.find((line) => line.type === "tool")
  assert.ok(tool && tool.type === "tool")
  assert.equal(JSON.stringify(tool).includes(secret), false)
  assert.equal(tool.input, undefined)
  assert.equal(tool.meta, undefined)
  assert.equal(tool.child, undefined)
  assert.equal(tool.target, "npm test")
})

test("fetch targets keep only host and path", () => {
  const raw = "https://user:s3cret@example.com/hook?token=abc#frag"
  assert.equal(publicHostPath(raw), "example.com/hook")
  assert.equal(publicHostPath("https://example.com/a/b"), "example.com/a/b")
  assert.equal(publicHostPath("http://alice:pw@example.com/x?q=1").includes("alice"), false)
  assert.equal(publicHostPath("http://alice:pw@example.com/x?q=1").includes("q=1"), false)
})

test("user-role prose is dropped and unknown roles stay held until assistant", () => {
  const dir = board()
  const w = attachTranscript(dir, { owns: () => true, show: () => ["text"], now: () => new Date("2026-06-01T00:00:00.000Z") })
  w.onEvent({ type: "message.updated", data: { sessionID: "ses_ok", info: { id: "u1", role: "user", sessionID: "ses_ok" } } })
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", messageID: "u1", partID: "p", field: "text", delta: "RUNNER-PROMPT", part: { type: "text" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", messageID: "u1", type: "text", text: "RUNNER-PROMPT", time: { end: 1 } } } })
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", messageID: "a1", partID: "q", field: "text", delta: "held-answer", part: { type: "text" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "q", messageID: "a1", type: "text", time: { end: 2 } } } })
  w.flush()
  const held = existsSync(sessionPath(dir, "ses_ok")) ? readFileSync(sessionPath(dir, "ses_ok"), "utf8") : ""
  assert.equal(held.includes("held-answer"), false)
  assert.equal(held.includes("RUNNER-PROMPT"), false)
  w.onEvent({ type: "message.updated", data: { sessionID: "ses_ok", info: { id: "a1", role: "assistant", sessionID: "ses_ok" } } })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.match(raw, /held-answer/)
  assert.equal(raw.includes("RUNNER-PROMPT"), false)
  w.close()
})

test("capped transcripts paginate daily rows inside the byte budget", () => {
  const dir = board()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const file = sessionPath(dir, "ses_ok")
  const early = JSON.stringify({ ts: "2026-06-01T00:00:01.000Z", id: "early", type: "tool", tool: "read", status: "completed", target: "a.ts" }) + "\n"
  const cap = JSON.stringify({ ts: "2026-06-01T00:00:02.000Z", id: "cap", type: "cap" }) + "\n"
  writeFileSync(file, early + cap)
  for (let i = 0; i < 6; i++) {
    appendActivity(dir, { session: "ses_ok", role: "builder", type: "tool", tool: "bash", target: "x".repeat(80), ok: true, call: `late-${i}` }, new Date(`2026-06-01T00:00:0${i + 3}.000Z`))
  }
  appendActivity(dir, { session: "ses_ok", role: "builder", type: "tool", tool: "read", target: "a.ts", ok: true, call: "early" }, new Date("2026-06-01T00:00:01.000Z"))
  const first = readTranscript(dir, "ses_ok", Buffer.byteLength(early + cap), 500, opts)
  assert.ok(first)
  assert.equal(first.lines.some((line) => line.type === "tool" && line.id === "early"), false)
  assert.equal(Buffer.byteLength(JSON.stringify(first.lines)) <= 500, true)
  assert.equal(first.more, true)
  assert.equal(typeof first.fb, "number")
  const seen = new Set(first.lines.flatMap((line) => line.type === "tool" ? [line.id] : []))
  const second = readTranscript(dir, "ses_ok", first.next, 500, { ...opts, fb: first.fb })
  assert.ok(second)
  assert.equal(second.lines.some((line) => seen.has(line.type === "tool" ? line.id : "")), false)
  assert.ok(second.lines.some((line) => line.type === "tool" && line.id.startsWith("late-")))
  assert.equal(Buffer.byteLength(JSON.stringify(second.lines)) <= 500, true)
  const again = readTranscript(dir, "ses_ok", first.next, PAGE_BYTES, { ...opts, fb: first.fb })
  assert.equal(again?.lines.some((line) => line.type === "tool" && line.id === "early"), false)
})

test("a replaced transcript reports a new generation and resets", () => {
  const dir = board()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const file = sessionPath(dir, "ses_ok")
  writeFileSync(file, JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "a", type: "text", add: "one", end: true }) + "\n")
  const first = readTranscript(dir, "ses_ok", 0, undefined, opts)
  assert.ok(first?.gen)
  const gen = first.gen
  unlinkSync(file)
  const bigger = JSON.stringify({ ts: "2026-06-01T00:00:02.000Z", id: "b", type: "text", add: "two", end: true }) + "\n"
    + JSON.stringify({ ts: "2026-06-01T00:00:03.000Z", id: "c", type: "text", add: "three", end: true }) + "\n"
  writeFileSync(file, bigger)
  const suffix = readTranscript(dir, "ses_ok", 10, undefined, { ...opts, gen })
  assert.equal(suffix?.reset, true)
  assert.notEqual(suffix?.gen, gen)
  assert.equal(suffix?.lines.some((line) => line.type === "text" && line.add === "two"), true)
  assert.equal(suffix?.lines.some((line) => line.type === "text" && line.add === "one"), false)
  const kept = readTranscript(dir, "ses_ok", 10, undefined, { ...opts, gen: suffix?.gen })
  assert.equal(kept?.reset, false)
  assert.equal(kept?.lines.some((line) => line.type === "text" && line.add === "three"), true)
  assert.equal(kept?.lines.some((line) => line.type === "text" && line.add === "two"), false)
})

test("sse events carry the transcript generation", async () => {
  const dir = board()
  const file = sessionPath(dir, "ses_ok")
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const events: { gen?: string; lines: { add?: string }[] }[] = []
  const watch = watchSessionLogs(dir, (event) => events.push(event), { readOnly: () => false, roots: [], show: () => ["text", "output"] })
  writeFileSync(file, JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "a", type: "text", add: "live", end: true }) + "\n")
  let hit = false
  for (let i = 0; i < 20 && !hit; i++) {
    await new Promise((resolve) => setTimeout(resolve, 40))
    hit = events.some((event) => event.lines.some((line) => line.add === "live") && typeof event.gen === "string" && event.gen.includes(":"))
  }
  watch.close()
  assert.equal(hit, true)
})

test("delegated children are recorded and unread children are not linked", () => {
  const dir = board()
  const owned = new Set(["parent"])
  const w = attachTranscript(dir, {
    owns: (id) => owned.has(id),
    adopt: (parent, child) => { if (owned.has(parent)) owned.add(child) },
    show: () => ["text"],
    now: () => new Date("2026-06-01T00:00:00.000Z"),
  })
  w.onEvent({
    type: "message.part.updated",
    data: {
      sessionID: "parent",
      part: { id: "t", callID: "call-1", type: "tool", tool: "task", state: { status: "completed", input: { description: "do it" } }, metadata: { sessionId: "child_1" } },
    },
  })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "child_1", part: { id: "tx", type: "text", text: "from-child", time: { end: 1 } } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "stranger", part: { id: "tx", type: "text", text: "nope", time: { end: 1 } } } })
  w.flush()
  assert.match(readFileSync(sessionPath(dir, "child_1"), "utf8"), /from-child/)
  assert.equal(readFileSync(sessionPath(dir, "parent"), "utf8").includes("child_1"), true)
  w.close()
  const linked = readTranscript(dir, "parent", 0, undefined, { show: ["text"], readOnly: false, roots: [] })
  const task = linked?.lines.find((line) => line.type === "tool")
  assert.ok(task && task.type === "tool")
  assert.equal(task.child, "child_1")
  const planted = sessionPath(dir, "parent2")
  writeFileSync(planted, JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "t", type: "tool", tool: "task", status: "completed", child: "missing_child" }) + "\n")
  const hidden = readTranscript(dir, "parent2", 0, undefined, opts)
  const row = hidden?.lines.find((line) => line.type === "tool")
  assert.ok(row && row.type === "tool")
  assert.equal(row.child, undefined)
  const runner = new Runner({} as never)
  runner.active.set("parent", { stopping: false } as never)
  runner.noteChild("parent", "child_1")
  assert.equal(runner.owns("child_1"), true)
  assert.equal(runner.owns("other"), false)
  runner.active.get("parent")!.stopping = true
  assert.equal(runner.owns("child_1"), true)
  assert.equal(runner.owns("parent"), false)
})
