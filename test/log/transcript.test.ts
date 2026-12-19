import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendActivity, pruneActivity } from "../../src/activity.ts"
import { TEXT_CAP } from "../../src/session-log/types.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { readTranscript } from "../../src/session-log/read.ts"
import { applyLog } from "../../src/web/app/log/log-state.ts"
import { clipHeadTail, isSensitiveReadPath } from "../../src/session-log/redact.ts"

const board = () => {
  const dir = mkdtempSync(join(tmpdir(), "log-"))
  return join(dir, ".board")
}

const writer = (dir: string, show: string[] = ["text", "reasoning", "output"]) => attachTranscript(dir, {
  owns: (id) => id === "ses_ok" || id === "ses/odd",
  show: () => show,
  now: () => new Date("2026-06-01T00:00:00.000Z"),
  roots: () => ["/proj"],
})

const readRaw = (dir: string, id = "ses_ok") => readFileSync(join(dir, "state", "sessions", `${id}.ndjson`), "utf8")

test("a secret split across deltas is redacted as one piece", () => {
  const dir = board()
  const w = writer(dir)
  const secret = "sk-" + "abcDEF123456"
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p1", field: "text", delta: "token " + secret.slice(0, 8) } })
  w.flush()
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p1", field: "text", delta: secret.slice(8) + " done" } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p1", type: "text", time: { end: 1 } } } })
  w.flush()
  const raw = readRaw(dir)
  assert.doesNotMatch(raw, /sk-abcDEF123456/)
  assert.doesNotMatch(raw, /abcDEF123456/)
  assert.match(raw, /\[redacted\]/)
  w.close()
})

test("PEM blocks, env values and assignment lines are redacted", () => {
  const dir = board()
  const prev = process.env.MY_API_TOKEN
  process.env.MY_API_TOKEN = "envsecret9"
  try {
    const w = writer(dir)
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIEsecretblock\n-----END PRIVATE KEY-----"
    w.onEvent({
      type: "message.part.updated",
      data: {
        sessionID: "ses_ok",
        part: {
          id: "t1", type: "tool", tool: "bash",
          state: { status: "completed", input: { command: "echo" }, output: `${pem}\nTOKEN=envsecret9\nAWS=AKIAIOSFODNN7EXAMPLE\n` },
        },
      },
    })
    w.onEvent({
      type: "message.part.delta",
      data: { sessionID: "ses_ok", partID: "p2", field: "text", delta: "see envsecret9 and ghp_" + "a".repeat(20) + " and xoxb-1234567890-abcdef and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk" },
    })
    w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p2", type: "text", time: { end: 2 } } } })
    w.flush()
    const raw = readRaw(dir)
    assert.doesNotMatch(raw, /BEGIN PRIVATE KEY/)
    assert.doesNotMatch(raw, /envsecret9/)
    assert.doesNotMatch(raw, /AKIAIOSFODNN7EXAMPLE/)
    assert.doesNotMatch(raw, /ghp_a/)
    assert.doesNotMatch(raw, /xoxb-1234567890/)
    assert.doesNotMatch(raw, /eyJhbGciOiJIUzI1NiJ9/)
    assert.match(raw, /\[redacted\]/)
    w.close()
  } finally {
    if (prev === undefined) delete process.env.MY_API_TOKEN
    else process.env.MY_API_TOKEN = prev
  }
})

test("untyped deltas stay buffered until the part type is known", () => {
  const dir = board()
  const hidden = writer(dir, ["text"])
  hidden.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: "hidden-reason-9" } })
  hidden.flush()
  assert.equal(hidden.peek().parts, 1)
  let raw = ""
  try { raw = readRaw(dir) } catch { raw = "" }
  assert.equal(raw.includes("hidden-reason-9"), false)
  hidden.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "reasoning", time: { start: 1, end: 5 } } } })
  hidden.flush()
  raw = readRaw(dir)
  assert.equal(raw.includes("hidden-reason-9"), false)
  assert.match(raw, /"type":"reasoning"/)
  assert.doesNotMatch(raw, /"type":"text"/)
  hidden.close()
  const shown = writer(dir, ["reasoning"])
  shown.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "q", field: "text", delta: "see-me-think" } })
  shown.flush()
  shown.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "q", type: "reasoning", time: { start: 1, end: 4 } } } })
  shown.flush()
  const body = readRaw(dir)
  assert.match(body, /"type":"reasoning"/)
  assert.match(body, /see-me-think/)
  assert.doesNotMatch(body, /"type":"text"/)
  shown.close()
})

test("an unclosed private key is redacted when the part exceeds the cap", () => {
  const dir = board()
  const w = writer(dir)
  const marker = "PEMKEYMARKER99"
  const pem = `-----BEGIN PRIVATE KEY-----\n${marker}${"K".repeat(TEXT_CAP)}\n`
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: pem, part: { type: "text" } } })
  w.flush()
  let raw = ""
  try { raw = readRaw(dir) } catch { raw = "" }
  assert.equal(raw.includes(marker), false)
  assert.doesNotMatch(raw, /BEGIN PRIVATE KEY/)
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
  w.flush()
  raw = readRaw(dir)
  assert.equal(raw.includes(marker), false)
  assert.doesNotMatch(raw, /BEGIN PRIVATE KEY/)
  assert.match(raw, /\[redacted\]/)
  w.close()
})

test("untyped deltas keep the gates captured on the first event", () => {
  const dir = board()
  const show: string[] = []
  const w = attachTranscript(dir, {
    owns: (id) => id === "ses_ok",
    show: () => show,
    now: () => new Date("2026-06-01T00:00:00.000Z"),
    roots: () => [],
  })
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: "secret-early-7" } })
  show.push("text", "reasoning", "output")
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", text: "secret-early-7", time: { end: 1 } } } })
  w.flush()
  let raw = ""
  try { raw = readRaw(dir) } catch { raw = "" }
  assert.equal(raw.includes("secret-early-7"), false)
  w.close()
})

test("a clipped text part still emits end when it finishes", () => {
  const dir = board()
  const w = writer(dir)
  let body = ""
  while (Buffer.byteLength(body) < TEXT_CAP + 400) body += "hello "
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: body, part: { type: "text" } } })
  w.flush()
  const mid = readRaw(dir)
  assert.match(mid, /"clipped":true/)
  assert.doesNotMatch(mid, /"end":true/)
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
  w.flush()
  const raw = readRaw(dir)
  assert.match(raw, /"end":true/)
  const ended = raw.trim().split("\n").map((row) => JSON.parse(row) as { end?: boolean; add?: string })
  assert.equal(ended.some((row) => row.end === true), true)
  assert.equal(ended.filter((row) => row.end).every((row) => !row.add || row.add.length < TEXT_CAP), true)
  w.close()
})

test("bash stores the redacted command separately from the description", () => {
  const dir = board()
  const w = writer(dir)
  w.onEvent({
    type: "message.part.updated",
    data: {
      sessionID: "ses_ok",
      part: {
        id: "t", callID: "c", type: "tool", tool: "bash",
        state: { status: "completed", input: { command: "echo REALCMD-77", description: "just a label" }, output: "ok" },
      },
    },
  })
  w.flush()
  const line = JSON.parse(readRaw(dir).trim()) as { cmd?: string; input?: string; target?: string }
  assert.equal(line.cmd, "echo REALCMD-77")
  assert.match(line.input ?? "", /just a label/)
  assert.equal(line.target, "echo REALCMD-77")
  w.close()
})

test("a streamed private key stays held across the flush window", () => {
  const dir = board()
  const w = writer(dir)
  const body = "A".repeat(320)
  const pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`
  assert.ok(pem.length > 300)
  for (let i = 0; i < pem.length; i += 20) {
    w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "pem", field: "text", delta: pem.slice(i, i + 20), part: { type: "text" } } })
    w.flush()
    let mid = ""
    try { mid = readRaw(dir) } catch { mid = "" }
    assert.equal(mid.includes("-----BEGIN"), false)
    assert.equal(mid.includes("AAAAAAAA"), false)
  }
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "pem", type: "text", time: { end: 1 } } } })
  w.flush()
  const raw = readRaw(dir)
  assert.doesNotMatch(raw, /BEGIN PRIVATE KEY/)
  assert.equal(raw.includes(body), false)
  assert.match(raw, /\[redacted\]/)
  w.close()
})

test("a credential that crosses the text cap is redacted before clipping", () => {
  const dir = board()
  const w = writer(dir)
  const secret = "sk-" + "abcdEFGH1234"
  let prefix = ""
  while (Buffer.byteLength(prefix) + 4 < TEXT_CAP) prefix += "ok "
  prefix += "z".repeat(TEXT_CAP - 4 - Buffer.byteLength(prefix))
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: prefix + secret } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
  w.flush()
  const raw = readRaw(dir)
  assert.doesNotMatch(raw, /sk-/)
  assert.doesNotMatch(raw, /abcdEFGH1234/)
  w.close()
})

test("a long sensitive read path stays withheld after the target is clipped", () => {
  const dir = board()
  const w = writer(dir)
  const target = `${"d.d/".repeat(80)}secret.pem`
  assert.ok(target.length > 300)
  w.onEvent({
    type: "message.part.updated",
    data: {
      sessionID: "ses_ok",
      part: { id: "r", type: "tool", tool: "read", state: { status: "completed", input: { filePath: target }, output: "SUPERSECRETFILE" } },
    },
  })
  w.flush()
  const line = JSON.parse(readRaw(dir).trim())
  assert.equal(line.secret, true)
  assert.equal(line.output, undefined)
  assert.equal(line.target.endsWith(".pem"), false)
  assert.ok(line.target.length <= 300)
  const part = applyLog([line], false).find((row) => row.kind === "tool")
  assert.equal(part && part.kind === "tool" ? part.secret : false, true)
  w.close()
})

test("sensitive reads keep no output", () => {
  const dir = board()
  const w = writer(dir)
  for (const target of [".env", "keys/server.pem", "id_rsa"]) {
    assert.equal(isSensitiveReadPath(target), true)
    w.onEvent({
      type: "message.part.updated",
      data: {
        sessionID: "ses_ok",
        part: {
          id: "r-" + target, type: "tool", tool: "read",
          state: { status: "completed", input: { filePath: target }, output: "SUPERSECRETFILE" },
        },
      },
    })
  }
  w.flush()
  const raw = readRaw(dir)
  assert.doesNotMatch(raw, /SUPERSECRETFILE/)
  const lines = raw.trim().split("\n").map((line) => JSON.parse(line))
  assert.equal(lines.length, 3)
  assert.ok(lines.every((line) => line.output === undefined))
  w.close()
})

test("head and tail clip on a UTF-8 boundary", () => {
  let head = ""
  while (Buffer.byteLength(head) + 3 <= 3070) head += "ab\n"
  while (Buffer.byteLength(head) < 3070) head += "z"
  let mid = ""
  while (Buffer.byteLength(mid) < 5000) mid += "cd\n"
  const body = head + "你" + mid + "TAILMARKER"
  const cut = clipHeadTail(body, 4096)
  assert.match(cut.clipped ?? "", /^\d+ lines$/)
  assert.ok(cut.text.startsWith("ab\n"))
  assert.ok(cut.text.endsWith("TAILMARKER"))
  assert.equal(cut.text.includes("\uFFFD"), false)
  assert.ok(Buffer.from(cut.text).length <= 4096 + 16)
  const dir = board()
  const w = writer(dir)
  w.onEvent({
    type: "message.part.updated",
    data: {
      sessionID: "ses_ok",
      part: { id: "out", type: "tool", tool: "bash", state: { status: "completed", input: { command: "test" }, output: body } },
    },
  })
  w.flush()
  const stored = JSON.parse(readRaw(dir).trim())
  assert.match(stored.clipped, /^\d+ lines$/)
  assert.ok(stored.output.endsWith("TAILMARKER"))
  assert.equal(stored.output.includes("\uFFFD"), false)
  w.close()
})

test("a transcript stops at 2 MB with one cap line", () => {
  const dir = board()
  const w = writer(dir)
  let chunk = ""
  while (Buffer.byteLength(chunk) < 16_000) chunk += "ab\n"
  for (let i = 0; i < 160; i++) {
    w.onEvent({
      type: "message.part.updated",
      data: { sessionID: "ses_ok", part: { id: "c" + i, type: "text", text: chunk, time: { end: 1 } } },
    })
  }
  w.flush()
  const file = join(dir, "state", "sessions", "ses_ok.ndjson")
  assert.ok(statSync(file).size <= 2 * 1024 * 1024)
  const lines = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
  assert.equal(lines.filter((line) => line.type === "cap").length, 1)
  const after = lines.slice(lines.findIndex((line) => line.type === "cap") + 1)
  assert.ok(after.length > 0)
  assert.ok(after.every((line) => line.add === undefined && line.output === undefined && line.input === undefined && line.diff === undefined))
  w.close()
})

test("unknown types are skipped, legacy lines are synthesized, and a mid-session file keeps older daily lines", () => {
  const dir = board()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const now = new Date("2026-06-02T12:00:00.000Z")
  appendActivity(dir, { session: "ses_old", role: "builder", type: "start", model: "gpt-5.5" }, now)
  appendActivity(dir, { session: "ses_old", role: "builder", type: "claim", card: "T-21", step: "build" }, now)
  appendActivity(dir, { session: "ses_old", role: "builder", type: "tool", tool: "read", target: "src/a.ts", ok: true, ms: 12, call: "call-1" }, now)
  appendActivity(dir, { session: "ses_old", role: "builder", type: "text", text: "hello from daily" }, now)
  appendActivity(dir, { session: "ses_old", role: "builder", type: "end", outcome: "advanced", steps: 4, tokens: { input: 10, output: 5 }, cost: 0.1 }, now)
  const legacy = readTranscript(dir, "ses_old", 0, undefined, { show: ["text", "reasoning", "output"], readOnly: false, roots: [] })
  assert.ok(legacy)
  assert.equal(legacy.legacy, true)
  assert.equal(legacy.head.card, "T-21")
  assert.equal(legacy.head.model, "gpt-5.5")
  assert.equal(legacy.head.state, "advanced")
  assert.equal(legacy.head.steps, 4)
  assert.equal(legacy.head.cost, 0.1)
  assert.ok(legacy.lines.some((line) => line.type === "tool" && line.tool === "read" && line.target === "src/a.ts"))
  assert.ok(legacy.lines.some((line) => line.type === "text" && line.end === true && line.add === "hello from daily"))
  assert.ok(legacy.lines.some((line) => line.type === "tool" && line.tool === "board_claim"))
  const claimed = applyLog(legacy.lines, true).find((part) => part.kind === "milestone")
  assert.equal(claimed && claimed.kind === "milestone" ? claimed.text : "", "Claimed T-21 · step build")
  assert.equal(readTranscript(dir, "missing", 0, undefined, { show: [], readOnly: false, roots: [] }), null)

  const file = join(dir, "state", "sessions", "ses_old.ndjson")
  const later = "2026-06-02T12:00:01.000Z"
  writeFileSync(file, [
    JSON.stringify({ ts: later, id: "p9", type: "nope", add: "skip me" }),
    JSON.stringify({ ts: later, id: "p9", type: "text", add: "from file" }),
    "",
  ].join("\n"))
  const page = readTranscript(dir, "ses_old", 0, undefined, { show: ["text"], readOnly: false, roots: [] })
  assert.ok(page)
  assert.equal(page.legacy, false)
  assert.equal(page.lines.some((line) => line.type === "nope"), false)
  assert.equal(page.lines.at(-1)?.type, "text")
  assert.equal((page.lines.at(-1) as { add?: string }).add, "from file")
  assert.ok(page.lines.slice(0, -1).some((line) => line.type === "tool" && line.target === "src/a.ts"))
  assert.equal(page.next < statSync(file).size, false)
})

test("gates off keep the skeleton and drop bodies", () => {
  const dir = board()
  const w = writer(dir, ["sessions", "tools"])
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "r", field: "text", delta: "hidden thought", part: { type: "reasoning" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "r", type: "reasoning", time: { start: 10, end: 40 } } } })
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "tx", field: "text", delta: "hidden prose" } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "tx", type: "text", time: { end: 1 } } } })
  w.onEvent({
    type: "message.part.updated",
    data: {
      sessionID: "ses_ok",
      part: { id: "tool1", type: "tool", tool: "bash", state: { status: "completed", input: { command: "npm test" }, output: "all green", error: "nope" }, metadata: { exit: 0 } },
    },
  })
  w.flush()
  const lines = readRaw(dir).trim().split("\n").map((line) => JSON.parse(line))
  const reasoning = lines.filter((line) => line.type === "reasoning")
  assert.ok(reasoning.some((line) => line.start === true))
  assert.ok(reasoning.some((line) => line.end === true && line.ms === 30))
  assert.ok(reasoning.every((line) => line.add === undefined))
  assert.ok(lines.every((line) => line.type !== "text"))
  const tool = lines.find((line) => line.type === "tool")
  assert.equal(tool.tool, "bash")
  assert.equal(tool.status, "completed")
  assert.equal(tool.target, "npm test")
  assert.equal(tool.output, undefined)
  assert.equal(tool.input, undefined)
  w.close()
})

test("pruning removes old transcripts by mtime", () => {
  const dir = board()
  const w = writer(dir)
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "tx", type: "text", text: "keep check", time: { end: 1 } } } })
  w.flush()
  w.close()
  const file = join(dir, "state", "sessions", "ses_ok.ndjson")
  const old = new Date("2020-01-01T00:00:00.000Z")
  utimesSync(file, old, old)
  pruneActivity(dir, 14, new Date("2026-06-01T00:00:00.000Z"))
  assert.equal(readTranscript(dir, "ses_ok", 0, undefined, { show: [], readOnly: false, roots: [] }), null)
})

test("a credential that crosses a flush boundary is redacted whole", () => {
  const dir = board()
  const w = writer(dir)
  const token = "ghp_" + "abcDEF1234567890"
  const head = "ok ".repeat(120) + "Bearer " + token.slice(0, 6)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p1", field: "text", delta: head, part: { type: "text" } } })
  w.flush()
  const mid = readRaw(dir)
  assert.doesNotMatch(mid, /ghp_/)
  assert.doesNotMatch(mid, /Bearer [^[\s]/)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p1", field: "text", delta: token.slice(6) + " tail", part: { type: "text" } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p1", type: "text", time: { end: 1 } } } })
  w.flush()
  const raw = readRaw(dir)
  assert.doesNotMatch(raw, /ghp_abcDEF1234567890/)
  assert.doesNotMatch(raw, new RegExp(token.slice(0, 8)))
  assert.doesNotMatch(raw, new RegExp(token.slice(6)))
  assert.match(raw, /\[redacted\]/)
  const page = readTranscript(dir, "ses_ok", 0, undefined, { show: ["text"], readOnly: false, roots: [] })
  const text = page?.lines.filter((line) => line.type === "text").map((line) => line.type === "text" ? line.add ?? "" : "").join("")
  assert.doesNotMatch(text ?? "", /ghp_/)
  w.close()
})

test("gated bodies are dropped, clipped buffers stay bounded, and finished parts retire", () => {
  const dir = board()
  const hidden = writer(dir, [])
  hidden.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "tx", field: "text", delta: "x".repeat(4000), part: { type: "text" } } })
  hidden.flush()
  assert.equal(hidden.peek().raw, 0)
  hidden.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "tx", type: "text", time: { end: 1 } } } })
  hidden.onEvent({ type: "message.updated", data: { sessionID: "ses_ok", info: { sessionID: "ses_ok", finish: "stop" } } })
  assert.equal(hidden.peek().sessions, 0)
  hidden.close()
  const shown = writer(dir)
  let blob = ""
  while (Buffer.byteLength(blob) < 20_000) blob += "abcd\n"
  for (let i = 0; i < 4; i++) shown.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "big", field: "text", delta: blob, part: { type: "text" } } })
  shown.flush()
  const bounded = shown.peek().raw
  assert.ok(bounded <= 16 * 1024 + 64)
  for (let i = 0; i < 4; i++) shown.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "big", field: "text", delta: blob, part: { type: "text" } } })
  shown.flush()
  assert.equal(shown.peek().raw, bounded)
  shown.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "big", type: "text", time: { end: 1 } } } })
  assert.equal(shown.peek().parts, 0)
  shown.close()
})

test("tool rows prefer callID and legacy text follows the text gate and redaction", () => {
  const dir = board()
  const w = writer(dir)
  w.onEvent({
    type: "message.part.updated",
    data: {
      sessionID: "ses_ok",
      part: { id: "part-1", callID: "call-9", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "src/a.ts" }, output: "body" } },
    },
  })
  w.flush()
  const stored = JSON.parse(readRaw(dir).trim().split("\n").find((line) => line.includes("\"tool\""))!)
  assert.equal(stored.id, "call-9")
  w.close()
  const now = new Date("2026-06-02T12:00:00.000Z")
  appendActivity(dir, { session: "ses_old", role: "builder", type: "text", text: "Bearer ghp_" + "z".repeat(16) }, now)
  appendActivity(dir, { session: "ses_old", role: "builder", type: "tool", tool: "read", target: "src/a.ts", ok: true, call: "call-9" }, now)
  const hidden = readTranscript(dir, "ses_old", 0, undefined, { show: [], readOnly: true, roots: [] })
  assert.equal(hidden?.lines.some((line) => line.type === "text"), false)
  const shown = readTranscript(dir, "ses_old", 0, undefined, { show: ["text", "output"], readOnly: false, roots: [] })
  const prose = shown?.lines.find((line) => line.type === "text")
  assert.equal(prose && prose.type === "text" ? prose.add?.includes("ghp_") : true, false)
  assert.match(prose && prose.type === "text" ? prose.add ?? "" : "", /\[redacted\]/)
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  writeFileSync(join(dir, "state", "sessions", "ses_old.ndjson"), JSON.stringify({ ts: "2026-06-02T12:00:02.000Z", id: "call-9", type: "tool", tool: "read", status: "completed", target: "src/a.ts", output: "body" }) + "\n")
  const mixed = readTranscript(dir, "ses_old", 0, undefined, { show: [], readOnly: false, roots: [] })
  assert.equal(mixed?.lines.some((line) => line.type === "text"), false)
  assert.equal(applyLog(mixed?.lines ?? [], false).filter((part) => part.kind === "tool" && part.id === "call-9").length, 1)
})

test("a running tool update does not store output, diff or err", () => {
  const dir = board()
  const w = writer(dir)
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nSECRETLINE\n-----END RSA PRIVATE KEY-----"
  const part = { id: "t", callID: "c", type: "tool", tool: "bash", state: { status: "running", input: { command: "echo" }, output: pem, error: pem }, metadata: { diff: pem } }
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part } })
  w.flush()
  const running = readRaw(dir)
  assert.doesNotMatch(running, /BEGIN RSA PRIVATE KEY/)
  assert.doesNotMatch(running, /SECRETLINE/)
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { ...part, state: { ...part.state, status: "completed" } } } })
  w.flush()
  const done = readRaw(dir)
  assert.doesNotMatch(done, /BEGIN RSA PRIVATE KEY/)
  assert.doesNotMatch(done, /SECRETLINE/)
  assert.match(done, /\[redacted\]/)
  w.close()
})

test("an oversized untyped delta keeps the opening so secrets redact", () => {
  const dir = board()
  const w = writer(dir)
  const prose = "Once upon a time sk-abcdEFGH1234 "
  let stream = prose
  while (Buffer.byteLength(stream) <= TEXT_CAP) stream += "tail "
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", delta: stream } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
  w.flush()
  let raw = readRaw(dir)
  assert.match(raw, /Once upon a time/)
  assert.doesNotMatch(raw, /sk-abcdEFGH1234/)
  assert.match(raw, /\[redacted\]/)
  const marker = "PEMKEYMARKER99"
  const pem = `-----BEGIN PRIVATE KEY-----\n${marker}\n-----END PRIVATE KEY-----\n`
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "q", delta: "A".repeat(TEXT_CAP + 80) } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "q", type: "text", text: pem + "B".repeat(TEXT_CAP), time: { end: 2 } } } })
  w.flush()
  raw = readRaw(dir)
  assert.equal(raw.includes(marker), false)
  assert.doesNotMatch(raw, /BEGIN PRIVATE KEY/)
  w.close()
})

test("bash keeps a multiline command off the one-line target and read redacts it", () => {
  const dir = board()
  const w = writer(dir)
  const command = "echo one\necho two\nTOKEN=supersecretvalue"
  w.onEvent({
    type: "message.part.updated",
    data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "bash", state: { status: "completed", input: { command }, output: "ok" } } },
  })
  w.flush()
  const line = JSON.parse(readRaw(dir).trim()) as { target?: string; cmd?: string }
  assert.equal(line.target, "echo one")
  assert.match(line.cmd ?? "", /echo two/)
  assert.doesNotMatch(line.cmd ?? "", /supersecretvalue/)
  const opts = { roots: [] as Array<string | undefined> }
  const hidden = readTranscript(dir, "ses_ok", 0, undefined, { show: ["output"], readOnly: true, ...opts })
  const masked = hidden?.lines.find((row) => row.type === "tool")
  assert.equal(masked && masked.type === "tool" ? masked.cmd : "x", undefined)
  assert.equal(masked && masked.type === "tool" ? masked.target : "", "echo one")
  assert.equal(JSON.stringify(masked).includes("echo two"), false)
  const gated = readTranscript(dir, "ses_ok", 0, undefined, { show: ["text"], readOnly: false, ...opts })
  const bare = gated?.lines.find((row) => row.type === "tool")
  assert.equal(bare && bare.type === "tool" ? bare.cmd : "x", undefined)
  w.close()
  const planted = "echo sk-abcdEFGH1234\nnext line"
  writeFileSync(join(dir, "state", "sessions", "ses_ok.ndjson"), JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "c2", type: "tool", tool: "bash", status: "completed", target: "echo", cmd: planted }) + "\n")
  const painted = readTranscript(dir, "ses_ok", 0, undefined, { show: ["output"], readOnly: false, ...opts })
  const cmd = painted?.lines.find((row) => row.type === "tool" && row.id === "c2")
  const text = cmd && cmd.type === "tool" ? cmd.cmd ?? "" : ""
  assert.match(text, /next line/)
  assert.doesNotMatch(text, /sk-abcdEFGH1234/)
  assert.match(text, /\[redacted\]/)
})

test("odd session ids are stored under sha1 and ignored when not owned", () => {
  const dir = board()
  const w = writer(dir)
  w.onEvent({ type: "message.part.updated", data: { sessionID: "other", part: { id: "tx", type: "text", text: "nope", time: { end: 1 } } } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses/odd", part: { id: "tx", type: "text", text: "hashed", time: { end: 1 } } } })
  w.flush()
  const page = readTranscript(dir, "ses/odd", 0, undefined, { show: ["text"], readOnly: false, roots: [] })
  assert.ok(page)
  assert.equal(page.legacy, false)
  assert.equal((page.lines[0] as { add?: string }).add, "hashed")
  assert.equal(readTranscript(dir, "other", 0, undefined, { show: [], readOnly: false, roots: [] }), null)
  w.close()
})
