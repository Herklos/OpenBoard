import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendActivity } from "../../src/activity.ts"
import { noteSessionId, pruneTranscripts, readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { clipBytes } from "../../src/session-log/redact.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { watchSessionLogs } from "../../src/session-log/route.ts"
import { decodeHashPart } from "../../src/web/app/route.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-fix-")), ".board")
const writer = (dir: string, show: string[] = ["text", "reasoning", "output"]) => attachTranscript(dir, {
  owns: () => true, show: () => show, now: () => new Date("2026-06-01T00:00:00.000Z"), roots: () => ["/proj"],
})

test("clipBytes keeps a character that ends on the requested byte", () => {
  assert.equal(clipBytes("éx", 2), "é")
  assert.equal(clipBytes("éx", 1), "")
  assert.equal(clipBytes("ab", 2), "ab")
})

test("a cutoff inside a finished credential does not persist the fragment", () => {
  const dir = board()
  const w = writer(dir)
  const secret = "sk-" + "c".repeat(40)
  const raw = `Hello ${secret} ordinary ${"z".repeat(240)}`
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: raw, part: { type: "text" } } })
  w.flush()
  const mid = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(mid.includes("sk-"), false)
  assert.equal(mid.includes("cccc"), false)
  assert.match(mid, /Hello/)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: " finished", part: { type: "text" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
  w.flush()
  const done = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(done.includes(secret), false)
  assert.match(done, /\[redacted\]/)
  assert.match(done, /ordinary/)
  assert.match(done, /finished/)
  w.close()
})

test("a failed append is retried and a stopped session drops open parts", () => {
  const dir = board()
  const w = writer(dir)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: "alpha ", part: { type: "text" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
  w.flush()
  const file = sessionPath(dir, "ses_ok")
  chmodSync(file, 0o444)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "q", field: "text", delta: "beta", part: { type: "text" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "q", type: "text", time: { end: 2 } } } })
  w.flush()
  assert.equal(readFileSync(file, "utf8").includes("beta"), false)
  chmodSync(file, 0o644)
  w.flush()
  assert.match(readFileSync(file, "utf8"), /beta/)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "r", field: "text", delta: "open", part: { type: "text" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "t", callID: "call-1", type: "tool", tool: "read", state: { status: "running", input: { filePath: "src/a.ts" } } } } })
  w.onEvent({ type: "message.updated", data: { sessionID: "ses_ok", info: { finish: "stop" } } })
  w.flush()
  assert.equal(w.peek().parts, 0)
  assert.equal(w.peek().tools, 0)
  assert.equal(w.peek().sessions, 0)
  w.close()
})

test("the output gate captured at the start survives a later update", () => {
  const dir = board()
  const off = writer(dir, ["text"])
  off.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "bash", state: { status: "running", input: { command: "echo ok" } } } } })
  off.flush()
  off.close()
  const on = writer(dir, ["text", "output"])
  on.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "bash", state: { status: "completed", input: { command: "echo ok" }, output: "SECRET-BODY" } } } })
  on.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(raw.includes("SECRET-BODY"), false)
  on.close()
})

test("a torn append is cut back to the last committed line before the next write", () => {
  const dir = board()
  const file = sessionPath(dir, "ses_ok")
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const whole = JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "a", type: "text", add: "KEPT", end: true }) + "\n"
  writeFileSync(file, whole + "{\"id\":\"torn\",\"type\":\"text\",\"add\":\"PARTIAL\"")
  const w = writer(dir)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "q", field: "text", delta: "beta", part: { type: "text" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "q", type: "text", time: { end: 2 } } } })
  w.flush()
  const raw = readFileSync(file, "utf8")
  assert.equal(raw.includes("PARTIAL"), false)
  assert.match(raw, /KEPT/)
  assert.match(raw, /beta/)
  for (const line of raw.split("\n").filter(Boolean)) JSON.parse(line)
  w.close()
})

test("a torn line at watch start is emitted when its newline arrives", async () => {
  const dir = board()
  const file = sessionPath(dir, "ses_ok")
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const whole = JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "a", type: "text", add: "KEPT", end: true }) + "\n"
  const torn = JSON.stringify({ ts: "2026-06-01T00:00:01.000Z", id: "b", type: "text", add: "TORN" }).slice(0, -1)
  writeFileSync(file, whole + torn)
  const events: { add?: string }[][] = []
  const watch = watchSessionLogs(dir, (event) => events.push(event.lines), { readOnly: () => false, roots: [] })
  await new Promise((resolve) => setTimeout(resolve, 30))
  writeFileSync(file, whole + JSON.stringify({ ts: "2026-06-01T00:00:01.000Z", id: "b", type: "text", add: "TORN", end: true }) + "\n")
  let hit = false
  for (let i = 0; i < 20 && !hit; i++) {
    await new Promise((resolve) => setTimeout(resolve, 40))
    hit = events.some((lines) => lines.some((line) => line.add === "TORN"))
  }
  watch.close()
  assert.equal(hit, true)
  assert.equal(events.some((lines) => lines.some((line) => line.add === "KEPT")), false)
})

test("a shrunken transcript resets the cursor and pruning drops sidecar ids", () => {
  const dir = board()
  const file = sessionPath(dir, "ses_ok")
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  writeFileSync(file, JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "a", type: "text", add: "one", end: true }) + "\n")
  const opts = { show: ["text"], readOnly: false, roots: [] as string[] }
  const first = readTranscript(dir, "ses_ok", 0, undefined, opts)
  assert.ok(first)
  writeFileSync(file, JSON.stringify({ ts: "2026-06-01T00:00:02.000Z", id: "b", type: "text", add: "two", end: true }) + "\n")
  const again = readTranscript(dir, "ses_ok", first.next + 50, undefined, opts)
  assert.equal(again?.reset, true)
  assert.equal(again?.lines.some((line) => line.type === "text" && line.add === "two"), true)
  assert.equal(again?.lines.some((line) => line.type === "text" && line.add === "one"), false)
  noteSessionId(dir, "ses/odd")
  const old = sessionPath(dir, "ses/odd")
  writeFileSync(old, "{}\n")
  const past = new Date("2020-01-01T00:00:00.000Z")
  utimesSync(old, past, past)
  pruneTranscripts(dir, 14, new Date("2026-06-01T00:00:00.000Z"))
  assert.equal(existsSync(old), false)
  const ids = readFileSync(join(dir, "state", "sessions", ".ids"), "utf8")
  assert.equal(ids.includes("ses/odd"), false)
})

test("a cap on a later page still merges daily tools and stays in order", () => {
  const dir = board()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const cap = JSON.stringify({ ts: "2026-06-01T00:00:02.000Z", id: "cap", type: "cap" }) + "\n"
  const early = JSON.stringify({ ts: "2026-06-01T00:00:01.000Z", id: "early", type: "tool", tool: "read", status: "completed", target: "a.ts" }) + "\n"
  writeFileSync(sessionPath(dir, "ses_ok"), early + cap)
  appendActivity(dir, { session: "ses_ok", role: "builder", type: "tool", tool: "bash", target: "npm test", ok: true, call: "late" }, new Date("2026-06-01T00:00:03.000Z"))
  const page = readTranscript(dir, "ses_ok", Buffer.byteLength(early), undefined, { show: ["output"], readOnly: false, roots: [] })
  assert.equal(page?.lines.some((line) => line.type === "tool" && line.id === "late"), true)
  const capAt = page?.lines.findIndex((line) => line.type === "cap") ?? -1
  const lateAt = page?.lines.findIndex((line) => line.type === "tool" && line.id === "late") ?? -1
  assert.ok(capAt >= 0 && lateAt > capAt)
  assert.equal(decodeHashPart("%E0%A4%A"), "")
  assert.equal(decodeHashPart("ses_ok"), "ses_ok")
})
