import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { readTranscript } from "../../src/session-log/read.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { applyLog } from "../../src/web/app/log/log-state.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-")), ".board")
const readRaw = (dir: string, id = "ses_ok") => readFileSync(join(dir, "state", "sessions", `${id}.ndjson`), "utf8")
const writer = (dir: string, show: string[] = ["text", "reasoning", "output"]) => attachTranscript(dir, {
  owns: (id) => id === "ses_ok",
  show: () => show,
  now: () => new Date("2026-06-01T00:00:00.000Z"),
  roots: () => ["/proj"],
})

test("a final text snapshot keeps a suffix the deltas never sent", () => {
  const dir = board()
  const w = writer(dir)
  const prefix = "A".repeat(300)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: prefix } })
  w.flush()
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", text: `${prefix} SUFFIX-99`, time: { end: 1 } } } })
  w.flush()
  const raw = readRaw(dir)
  assert.match(raw, /SUFFIX-99/)
  assert.equal(raw.includes(`${prefix}${prefix}`), false)
  w.close()
})

test("a short snapshot cannot drop held-back deltas", () => {
  for (const field of ["text", "reasoning"] as const) {
    const dir = board()
    const w = writer(dir)
    const type = field === "reasoning" ? "reasoning" : "text"
    const part = { type }
    w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field, delta: "alpha ", part } })
    w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field, delta: "bravo ", part } })
    w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type, text: "alpha " } } })
    w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field, delta: "charlie", part } })
    w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type, time: field === "reasoning" ? { start: 1, end: 2 } : { end: 1 } } } })
    w.flush()
    assert.match(readRaw(dir), /alpha bravo charlie/)
    w.close()
  }
})

test("board calls keep the record id when output recording is off", () => {
  const dir = board()
  const w = writer(dir, ["text"])
  const tool = (call: string, name: string, id: string) => ({
    type: "message.part.updated",
    data: { sessionID: "ses_ok", part: { id: call, callID: call, type: "tool", tool: name, state: { status: "completed", input: { id }, output: JSON.stringify({ id, body: "hidden" }) } } },
  })
  w.onEvent(tool("c1", "board_claim", "T-21"))
  w.onEvent(tool("c2", "board_submit", "T-22"))
  w.flush()
  const raw = readRaw(dir)
  assert.equal(raw.includes("hidden"), false)
  const page = readTranscript(dir, "ses_ok", 0, undefined, { show: ["text"], readOnly: false, roots: [] })
  const miles = applyLog(page?.lines ?? [], false).filter((part) => part.k === "milestone")
  assert.deepEqual(miles.map((part) => part.k === "milestone" ? part.x : ""), ["Claimed T-21", "Submitted T-22 for review"])
  w.close()
})

test("paths outside the checkout but inside the worktree are shortened", () => {
  const dir = board()
  const root = "/repo"
  const tree = "/tmp/trees/T-1"
  const w = attachTranscript(dir, { owns: () => true, show: () => ["output"], now: () => new Date("2026-06-01T00:00:00.000Z"), roots: () => [tree, root] })
  w.onEvent({
    type: "message.part.updated",
    data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "read", state: { status: "completed", input: { filePath: `${tree}/src/app.ts` }, output: "x" } } },
  })
  w.flush()
  const line = JSON.parse(readRaw(dir).trim()) as { target?: string }
  assert.equal(line.target, "src/app.ts")
  const src = readFileSync(new URL("../../src/plugin.ts", import.meta.url), "utf8")
  assert.match(src, /roots: \(sid\) => \[fileRoot\(sid\), root\]/)
  w.close()
})

test("a burst of assistant completions stays within four flushes a second", async () => {
  const dir = board()
  const w = writer(dir)
  const step = (id: string) => ({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id, type: "step-finish" } } })
  const done = () => ({ type: "message.updated", data: { sessionID: "ses_ok", info: { finish: "stop" } } })
  for (let i = 0; i < 6; i++) {
    w.onEvent(step(`s${i}`))
    w.onEvent(done())
  }
  assert.equal(w.peek().writes, 0)
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.ok(w.peek().writes <= 4)
  assert.equal(readRaw(dir).trim().split("\n").length, 6)
  w.close()
})
