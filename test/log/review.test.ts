import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { appendActivity } from "../../src/activity.ts"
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

test("a burst of part updates shares one flush", async () => {
  const dir = board()
  const w = writer(dir)
  for (let i = 0; i < 6; i++) {
    w.onEvent({
      type: "message.part.updated",
      data: { sessionID: "ses_ok", part: { id: `t${i}`, callID: `c${i}`, type: "tool", tool: "read", state: { status: "completed", input: { filePath: `f${i}.ts` } } } },
    })
  }
  let early = ""
  try { early = readRaw(dir) } catch { early = "" }
  assert.equal(early, "")
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(readRaw(dir).trim().split("\n").length, 6)
  w.close()
})

test("step numbers continue across assistant messages", () => {
  const dir = board()
  const w = writer(dir)
  const step = (id: string) => ({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id, type: "step-finish", tokens: { input: 1, output: 1 }, cost: 0.01 } } })
  const done = () => ({ type: "message.updated", data: { sessionID: "ses_ok", info: { finish: "stop" } } })
  w.onEvent(step("a"))
  w.onEvent(done())
  w.onEvent(step("b"))
  w.onEvent(done())
  w.flush()
  assert.deepEqual([...readRaw(dir).matchAll(/"n":(\d+)/g)].map((hit) => hit[1]), ["1", "2"])
  w.close()
})

test("a credential split across deltas never persists a prefix", () => {
  const dir = board()
  const key = "OPENBOARD_REVIEW_TOKEN"
  const prev = process.env[key]
  const secret = `cred${"A1b2".repeat(80)}`
  process.env[key] = secret
  try {
    const w = writer(dir)
    w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: `note ${secret.slice(0, 180)}`, part: { type: "text" } } })
    w.flush()
    let mid = ""
    try { mid = readRaw(dir) } catch { mid = "" }
    assert.equal(mid.includes(secret.slice(0, 12)), false)
    assert.equal(mid.includes(secret.slice(0, 180)), false)
    w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: secret.slice(180), part: { type: "text" } } })
    w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
    w.flush()
    const raw = readRaw(dir)
    assert.equal(raw.includes(secret.slice(0, 12)), false)
    assert.equal(raw.includes(secret.slice(180, 192)), false)
    assert.match(raw, /\[redacted\]/)
    assert.match(raw, /note /)
    w.close()
  } finally {
    if (prev === undefined) delete process.env[key]
    else process.env[key] = prev
  }
})

test("a cap marker sticks across messages and daily tools stay visible", () => {
  const dir = board()
  const file = join(dir, "state", "sessions")
  mkdirSync(file, { recursive: true })
  writeFileSync(join(file, "ses_ok.ndjson"), `${JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "cap", type: "cap" })}\n`)
  const w = writer(dir)
  const tool = (id: string, output: string) => ({
    type: "message.part.updated",
    data: { sessionID: "ses_ok", part: { id, callID: id, type: "tool", tool: "bash", state: { status: "completed", input: { command: "echo" }, output } } },
  })
  const done = () => ({ type: "message.updated", data: { sessionID: "ses_ok", info: { finish: "stop" } } })
  w.onEvent(tool("c1", "LEAKOUTPUT-1"))
  w.onEvent(done())
  w.onEvent(tool("c2", "LEAKOUTPUT-2"))
  w.flush()
  const raw = readRaw(dir)
  assert.equal(raw.includes("LEAKOUTPUT-1"), false)
  assert.equal(raw.includes("LEAKOUTPUT-2"), false)
  w.close()
  const now = new Date("2026-06-01T00:00:02.000Z")
  appendActivity(dir, { session: "ses_ok", role: "builder", type: "tool", tool: "read", target: "src/late.ts", ok: true, call: "late-1" }, now)
  const page = readTranscript(dir, "ses_ok", 0, undefined, { show: ["text", "output"], readOnly: false, roots: [] })
  const tools = page?.lines.filter((line) => line.type === "tool" && line.id === "late-1") ?? []
  assert.equal(tools.length, 1)
  assert.equal(tools[0] && tools[0].type === "tool" ? tools[0].target : "", "src/late.ts")
  assert.equal(page?.capped, true)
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
