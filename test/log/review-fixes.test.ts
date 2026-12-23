import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { noteSessionId, pruneTranscripts, readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { noteLife } from "../../src/session-log/life.ts"
import { redactSecrets } from "../../src/session-log/redact.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-fix-")), ".board")
const writer = (dir: string, show: string[] = ["text", "reasoning", "output"]) => attachTranscript(dir, {
  owns: () => true, show: () => show, now: () => new Date("2026-06-01T00:00:00.000Z"), roots: () => ["/proj"],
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
  noteLife(dir, "ses/odd", { created: "2020-01-01T00:00:00.000Z" })
  const old = sessionPath(dir, "ses/odd")
  writeFileSync(old, "{}\n")
  const past = new Date("2020-01-01T00:00:00.000Z")
  utimesSync(old, past, past)
  pruneTranscripts(dir, 14, new Date("2026-06-01T00:00:00.000Z"))
  assert.equal(existsSync(old), false)
  const ids = readFileSync(join(dir, "state", "sessions", ".ids"), "utf8")
  assert.equal(ids.includes("ses/odd"), false)
  const life = readFileSync(join(dir, "state", "sessions", ".life"), "utf8")
  assert.equal(life.includes("ses/odd"), false)
})

test("flag assignments stay redacted on always-on bash target and cmd", () => {
  const dir = board()
  const w = writer(dir, ["output"])
  const command = `login --password=hunter22secretVALUE --token="abc def" --api-key=sk-live-secret`
  w.onEvent({
    type: "message.part.updated",
    data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "bash", state: { status: "completed", input: { command } } } },
  })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(raw.includes("hunter22secretVALUE"), false)
  assert.equal(raw.includes("abc def"), false)
  assert.equal(raw.includes("sk-live-secret"), false)
  const line = JSON.parse(raw.trim()) as { target?: string; cmd?: string }
  assert.match(line.target ?? "", /--password=\[redacted\]/)
  assert.match(line.target ?? "", /--token=\[redacted\]/)
  assert.match(line.cmd ?? "", /--api-key=\[redacted\]/)
  assert.equal((line.cmd ?? "").includes("hunter22secretVALUE"), false)
  const page = readTranscript(dir, "ses_ok", 0, undefined, { show: ["output"], readOnly: false, roots: [] })
  const shown = page?.lines.find((row) => row.type === "tool")
  const again = shown && shown.type === "tool" ? `${shown.target ?? ""}\n${shown.cmd ?? ""}` : ""
  assert.equal(again.includes("hunter22secretVALUE"), false)
  assert.equal(again.includes("abc def"), false)
  w.close()
})

test("space flags, json fields, and npm tokens are redacted", () => {
  const flag = redactSecrets("run --password secret --token secret --api-key secret")
  assert.equal(flag.includes("secret"), false)
  assert.match(flag, /--password \[redacted\]/)
  assert.match(flag, /--token \[redacted\]/)
  assert.match(flag, /--api-key \[redacted\]/)
  const json = redactSecrets(`{"password":"secret","api_key": "secret","token": "secret"}`)
  assert.equal(json.includes("secret"), false)
  assert.match(json, /"password":"\[redacted\]"/)
  assert.match(json, /"api_key": "\[redacted\]"/)
  const npm = redactSecrets("//registry.npmjs.org/:_authToken=secret")
  assert.equal(npm.includes("secret"), false)
  assert.match(npm, /:_authToken=\[redacted\]/)
})
