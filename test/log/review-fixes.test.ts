import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, chmodSync, closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendActivity } from "../../src/activity.ts"
import { fileGen, noteSessionId, pruneTranscripts, readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { noteLife } from "../../src/session-log/life.ts"
import { childSessionEnded, LOG_EVENT_TYPES } from "../../src/session-log/events.ts"
import { clipBytes, redactSecrets } from "../../src/session-log/redact.ts"
import { FILE_CAP } from "../../src/session-log/types.ts"
import { Runner } from "../../src/runner/class.ts"
import type { ActiveSession } from "../../src/runner/types.ts"
import { tmpBoard } from "../helpers.ts"
import { mergeFetched } from "../../src/web/app/log/log-merge.ts"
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
  const watch = watchSessionLogs(dir, (event) => events.push(event.lines), { readOnly: () => false, roots: [], show: () => ["text", "output"] })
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

test("quoted secret assignments redact the whole value, including spaces", () => {
  const dir = board()
  const w = writer(dir)
  const body = `API_KEY="secret value here" and token='my secret token' done`
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", text: body, time: { end: 1 } } } })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(raw.includes("secret value here"), false)
  assert.equal(raw.includes("my secret token"), false)
  assert.match(raw, /API_KEY=\[redacted\]/)
  assert.match(raw, /token=\[redacted\]/)
  assert.equal(redactSecrets(`API_KEY="secret value here"`).includes("value"), false)
  const page = readTranscript(dir, "ses_ok", 0, undefined, { show: ["text", "output"], readOnly: false, roots: [] })
  const add = page?.lines.find((line) => line.type === "text")
  assert.ok(add && add.type === "text")
  assert.equal(String(add.add).includes("secret value"), false)
  w.close()
})

test("an open part shorter than 256 characters stays unflushed until it ends", () => {
  const dir = board()
  const w = writer(dir)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: "short secret text", part: { type: "text" } } })
  w.flush()
  const mid = existsSync(sessionPath(dir, "ses_ok")) ? readFileSync(sessionPath(dir, "ses_ok"), "utf8") : ""
  assert.equal(mid.includes("short secret"), false)
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
  w.flush()
  assert.match(readFileSync(sessionPath(dir, "ses_ok"), "utf8"), /short secret text/)
  w.close()
})

test("fallback cursor, mixed budget, capped terminal tools, live empty, and stable generation", () => {
  const dir = board()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const opts = { show: ["text", "output"], readOnly: false, roots: [] as string[] }
  for (let i = 0; i < 4; i++) appendActivity(dir, { session: "ses_fb", role: "builder", type: "tool", tool: "bash", target: "y".repeat(40), ok: true, call: `row-${i}` }, new Date(`2026-06-01T00:00:0${i}.000Z`))
  const first = readTranscript(dir, "ses_fb", 0, 180, opts)
  assert.ok(first?.legacy)
  assert.equal(first.more, true)
  assert.equal(typeof first.fb, "number")
  const second = readTranscript(dir, "ses_fb", 0, 180, { ...opts, fb: first.fb })
  assert.ok(second)
  const ids = (page: { lines: { type: string; id: string }[] }) => page.lines.filter((line) => line.type === "tool").map((line) => line.id)
  assert.equal(ids(second).some((id) => ids(first).includes(id)), false)
  assert.ok(ids(second).length > 0)

  const file = sessionPath(dir, "ses_mix")
  const row = JSON.stringify({ ts: "2026-06-01T00:00:09.000Z", id: "live", type: "text", add: "from-file", end: true }) + "\n"
  writeFileSync(file, row)
  for (let i = 0; i < 6; i++) appendActivity(dir, { session: "ses_mix", role: "builder", type: "text", text: "old ".repeat(30) }, new Date(`2026-06-01T00:00:0${i}.000Z`))
  const mixed = readTranscript(dir, "ses_mix", 0, 400, opts)
  assert.ok(mixed)
  assert.equal(Buffer.byteLength(JSON.stringify(mixed.lines)) <= 400, true)
  assert.equal(mixed.lines.some((line) => line.type === "text" && line.add === "from-file"), false)
  assert.equal(mixed.more, true)
  const mixedNext = readTranscript(dir, "ses_mix", 0, 400, { ...opts, fb: mixed.fb })
  assert.equal(mixedNext?.lines.some((line) => line.type === "text" && line.add === "from-file") || (mixedNext?.fb ?? 0) > (mixed.fb ?? 0), true)

  const capped = sessionPath(dir, "ses_cap")
  const running = JSON.stringify({ ts: "2026-06-01T00:00:01.000Z", id: "call-1", type: "tool", tool: "read", status: "running", target: "a.ts" }) + "\n"
  const cap = JSON.stringify({ ts: "2026-06-01T00:00:02.000Z", id: "cap", type: "cap" }) + "\n"
  writeFileSync(capped, running + cap)
  appendActivity(dir, { session: "ses_cap", role: "builder", type: "tool", tool: "read", target: "a.ts", ok: true, call: "call-1" }, new Date("2026-06-01T00:00:03.000Z"))
  const done = readTranscript(dir, "ses_cap", Buffer.byteLength(running + cap), undefined, opts)
  assert.equal(done?.lines.some((line) => line.type === "tool" && line.id === "call-1" && line.status === "completed"), true)

  appendActivity(dir, { session: "ses_new", role: "builder", type: "start", model: "gpt-5.5" }, new Date("2026-06-01T00:00:00.000Z"))
  const fresh = readTranscript(dir, "ses_new", 0, undefined, opts)
  assert.equal(fresh?.legacy, false)
  assert.equal(fresh?.lines.length, 0)
  assert.equal(fresh?.head.state, "running")

  const small = sessionPath(dir, "ses_gen")
  writeFileSync(small, "{\"id\":\"a\",\"type\":\"text\"}\n")
  const fd = openSync(small, "r")
  const st = fstatSync(fd)
  const head = Buffer.alloc(Math.min(64, st.size))
  readSync(fd, head, 0, head.length, 0)
  closeSync(fd)
  const before = fileGen(st, head)
  appendFileSync(small, "{\"id\":\"b\",\"type\":\"text\"}\n")
  const fd2 = openSync(small, "r")
  const st2 = fstatSync(fd2)
  const head2 = Buffer.alloc(Math.min(64, st2.size))
  readSync(fd2, head2, 0, head2.length, 0)
  closeSync(fd2)
  assert.equal(fileGen(st2, head2), before)
  const prior = [{ ts: "t", id: "call-1", type: "tool" as const, tool: "read", status: "running" as const }]
  const kept = mergeFetched(40, prior, 10, { next: 20, lines: [{ ts: "t", id: "call-1", type: "tool", tool: "read", status: "completed" }] }, false)
  assert.equal(kept.lines.some((line) => line.type === "tool" && line.status === "completed"), true)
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

test("a finished parent keeps a live child until the child ends", async () => {
  const t = tmpBoard()
  const now = new Date("2026-06-01T00:00:00.000Z")
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => now, sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const session = { role: "builder", lastActivity: 0, startedAt: now.getTime(), steps: 1, noneInARow: 0, progress: true, stepLimit: 30 } as ActiveSession
  runner.active.set("parent", session)
  runner.noteChild("parent", "child")
  const log = attachTranscript(join(t.dir, "b"), {
    owns: (id) => runner.tracking(id), show: () => ["text"], now: () => now, roots: () => [],
  })
  await runner.finish("parent", session, "step_limit")
  assert.equal(runner.active.has("parent"), false)
  assert.equal(runner.owns("child"), true)
  assert.equal(runner.tracking("child"), true)
  log.onEvent({ type: "message.part.updated", data: { sessionID: "child", part: { id: "p", type: "text", text: "still-here", time: { end: 1 } } } })
  log.flush()
  assert.match(readFileSync(sessionPath(join(t.dir, "b"), "child"), "utf8"), /still-here/)
  runner.childDone("child")
  assert.equal(runner.children.has("child"), false)
  assert.equal(runner.retained.has("child"), false)
  assert.equal(runner.tracking("child"), false)
  log.close()
})

test("child activity refreshes the parent idle clock", () => {
  const t = tmpBoard()
  let now = 1_000_000
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => new Date(now), sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const session = { role: "builder", lastActivity: now, startedAt: now, steps: 0, noneInARow: 0, progress: false, stepLimit: 30 } as ActiveSession
  runner.active.set("parent", session)
  runner.noteChild("parent", "child")
  now += 90_000
  runner.noteActivity("child")
  assert.equal(session.lastActivity, now)
  assert.ok(now - session.lastActivity < 120_000)
})

test("v2 tool names are dropped when the session ends", () => {
  const dir = board()
  const w = writer(dir, [])
  w.onEvent({ type: "session.tool.input.started", data: { sessionID: "ses_ok", id: "call-1", name: "bash" } })
  w.onEvent({ type: "session.deleted", data: { sessionID: "ses_ok" } })
  w.onEvent({ type: "session.tool.success", data: { sessionID: "ses_ok", id: "call-1", content: [{ type: "text", text: "ok" }] } })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(raw.includes('"tool":"bash"'), false)
  assert.match(raw, /"tool":"tool"/)
  w.close()
})

test("v2 reasoning records duration when the text gate is off", async () => {
  const dir = board()
  const w = writer(dir, [])
  w.onEvent({ type: "session.reasoning.started", data: { sessionID: "ses_ok", assistantMessageID: "m", ordinal: 1 } })
  await new Promise((resolve) => setTimeout(resolve, 5))
  w.onEvent({ type: "session.reasoning.ended", data: { sessionID: "ses_ok", assistantMessageID: "m", ordinal: 1, text: "hidden-thought" } })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  assert.equal(raw.includes("hidden-thought"), false)
  const line = raw.split("\n").map((row) => row ? JSON.parse(row) as { type?: string; ms?: number; end?: boolean } : undefined).find((row) => row?.type === "reasoning" && row.end)
  assert.ok(line && typeof line.ms === "number" && line.ms > 0)
  w.close()
})

test("the cap record is stored when the file is one byte under 2 MB", () => {
  const dir = board()
  const file = sessionPath(dir, "ses_ok")
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  writeFileSync(file, Buffer.alloc(FILE_CAP - 1, 0x0a))
  const w = writer(dir, [])
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "overflow-line.ts" } } } } })
  w.flush()
  const raw = readFileSync(file, "utf8")
  assert.match(raw, /"type":"cap"/)
  assert.equal(raw.includes("overflow-line.ts"), false)
  w.close()
})

test("the output gate keeps cmd off disk and off the live stream", async () => {
  const dir = board()
  const w = writer(dir, ["text"])
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "bash", state: { status: "completed", input: { command: "echo SECRETCMD" } } } } })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  const stored = JSON.parse(raw.trim()) as { cmd?: string }
  assert.equal(stored.cmd, undefined)
  w.close()
  const file = sessionPath(dir, "ses_old")
  writeFileSync(file, JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "old", type: "tool", tool: "bash", status: "completed", cmd: "echo LEAK" }) + "\n")
  const events: { cmd?: string }[][] = []
  const watch = watchSessionLogs(dir, (event) => events.push(event.lines), { readOnly: () => false, roots: [], show: () => ["text"] })
  await new Promise((resolve) => setTimeout(resolve, 30))
  appendFileSync(file, JSON.stringify({ ts: "2026-06-01T00:00:01.000Z", id: "new", type: "tool", tool: "bash", status: "completed", cmd: "echo LEAK2" }) + "\n")
  let hit = false
  for (let i = 0; i < 30 && !hit; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    hit = events.some((lines) => lines.some((line) => line.cmd === undefined && JSON.stringify(line).includes("bash")))
  }
  watch.close()
  assert.equal(hit, true)
  assert.equal(events.some((lines) => lines.some((line) => JSON.stringify(line).includes("LEAK"))), false)
  const page = readTranscript(dir, "ses_old", 0, undefined, { show: ["text"], readOnly: false, roots: [] })
  assert.equal(page?.lines.some((line) => line.type === "tool" && line.cmd), false)
})

test("a finished child keeps a live grandchild", () => {
  const t = tmpBoard()
  const now = new Date("2026-06-01T00:00:00.000Z")
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => now, sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const session = { role: "builder", lastActivity: 0, startedAt: now.getTime(), steps: 1, noneInARow: 0, progress: true, stepLimit: 30 } as ActiveSession
  runner.active.set("parent", session)
  runner.noteChild("parent", "child")
  runner.noteChild("child", "grand")
  runner.childDone("child")
  assert.equal(runner.tracking("child"), false)
  assert.equal(runner.owns("child"), false)
  assert.equal(runner.tracking("grand"), true)
  assert.equal(runner.owns("grand"), true)
  runner.childDone("grand")
  assert.equal(runner.tracking("grand"), false)
  assert.equal(runner.owns("grand"), false)
})

test("session.idle seals open parts and a terminal event unlinks the child", () => {
  for (const type of ["session.idle", "session.error", "session.deleted", "session.status", "session.execution.ended"]) {
    assert.equal(LOG_EVENT_TYPES.includes(type), true)
  }
  assert.equal(childSessionEnded("session.idle"), false)
  assert.equal(childSessionEnded("session.status", { status: "idle" }), false)
  assert.equal(childSessionEnded("session.execution.ended"), true)
  const dir = board()
  const w = writer(dir, ["text"])
  w.onEvent({ type: "session.text.started", data: { sessionID: "child", assistantMessageID: "m" } })
  w.onEvent({ type: "session.text.delta", data: { sessionID: "child", assistantMessageID: "m", ordinal: 1, delta: "open-tail" } })
  w.flush()
  const mid = existsSync(sessionPath(dir, "child")) ? readFileSync(sessionPath(dir, "child"), "utf8") : ""
  assert.equal(mid.includes("open-tail"), false)
  w.onEvent({ type: "session.idle", data: { sessionID: "child" } })
  w.flush()
  const idle = readFileSync(sessionPath(dir, "child"), "utf8")
  assert.match(idle, /open-tail/)
  assert.match(idle, /"end":true/)
  assert.equal(w.peek().parts, 0)
  w.onEvent({ type: "session.text.started", data: { sessionID: "child", assistantMessageID: "n" } })
  w.onEvent({ type: "session.text.delta", data: { sessionID: "child", assistantMessageID: "n", ordinal: 1, delta: "second-tail" } })
  w.onEvent({ type: "session.execution.ended", data: { sessionID: "child" } })
  w.flush()
  const ended = readFileSync(sessionPath(dir, "child"), "utf8")
  assert.match(ended, /second-tail/)
  assert.equal(w.peek().parts, 0)
  w.close()
  const t = tmpBoard()
  const now = new Date("2026-06-01T00:00:00.000Z")
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => now, sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const session = { role: "builder", lastActivity: 0, startedAt: now.getTime(), steps: 0, noneInARow: 0, progress: false, stepLimit: 30 } as ActiveSession
  runner.active.set("parent", session)
  runner.noteChild("parent", "child")
  assert.equal(runner.tracking("child"), true)
  if (childSessionEnded("session.idle") && (runner.children.has("child") || runner.retained.has("child"))) runner.childDone("child")
  assert.equal(runner.tracking("child"), true)
  assert.equal(runner.owns("child"), true)
  if (childSessionEnded("session.execution.ended") && (runner.children.has("child") || runner.retained.has("child"))) runner.childDone("child")
  assert.equal(runner.tracking("child"), false)
  assert.equal(runner.owns("child"), false)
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
