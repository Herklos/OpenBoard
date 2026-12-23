import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdtempSync } from "node:fs"
import { appendActivity } from "../../src/activity.ts"
import { presentLines, readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { redactSecrets } from "../../src/session-log/redact.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-21-")), ".board")
const writer = (dir: string) => attachTranscript(dir, {
  owns: () => true, show: () => ["text", "reasoning", "output"], now: () => new Date("2026-06-01T00:00:00.000Z"), roots: () => ["/proj"],
})

function say(dir: string, text: string) {
  const w = writer(dir)
  w.onEvent({ type: "message.part.delta", data: { sessionID: "ses_ok", partID: "p", field: "text", delta: text } })
  w.onEvent({ type: "message.part.updated", data: { sessionID: "ses_ok", part: { id: "p", type: "text", time: { end: 1 } } } })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  w.close()
  return raw
}

test("glued provider tokens and letter-adjacent forms leave no secret body", () => {
  const dir = board()
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"
  const raw = say(dir, [
    "Here is the key " + "A".repeat(48) + "sk-proj-abcdefghij1234567890ZZ",
    "A".repeat(48) + "xoxb-1234567890-abcdefghij",
    "A".repeat(48) + jwt,
    "xsk-proj-abcdefghij1234567890ZZ",
    "xghp_1234567890abcdef",
  ].join("\n"))
  for (const leak of ["proj-abcdefghij1234567890ZZ", "xoxb-1234567890-abcdefghij", "eyJzdWIiOiIxMjM0NTY3ODkw", "abcdefghijklmnop", "xghp_1234567890abcdef", "ghp_1234567890abcdef"]) {
    assert.equal(raw.includes(leak), false, leak)
  }
  assert.equal(redactSecrets("task-1234 disk-usage disk-space task-runner"), "task-1234 disk-usage disk-space task-runner")
  assert.equal(redactSecrets("sk-1234"), "[redacted]")
})

test("escaped assignment quotes and query secrets are redacted", () => {
  const quoted = redactSecrets('SECRET_KEY="abc\\"def_still_here"')
  assert.equal(quoted.includes("def_still_here"), false)
  assert.match(quoted, /SECRET_KEY=\[redacted\]/)
  const url = redactSecrets("https://example.com/cb?api_token=secret123&ok=1")
  assert.equal(url.includes("secret123"), false)
  assert.match(url, /api_token=\[redacted\]&ok=1/)
  const pass = redactSecrets("?password=mysecret")
  assert.equal(pass.includes("mysecret"), false)
  assert.match(pass, /\?password=\[redacted\]/)
})

test("an empty transcript falls back to daily synthesis only when daily rows exist", () => {
  const dir = board()
  const now = new Date("2026-06-02T12:00:00.000Z")
  appendActivity(dir, { session: "ses_old", role: "builder", type: "tool", tool: "read", target: "src/a.ts", ok: true, call: "call-1" }, now)
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  writeFileSync(sessionPath(dir, "ses_old"), "")
  const page = readTranscript(dir, "ses_old", 0, undefined, { show: ["text", "output"], readOnly: false, roots: [] })
  assert.equal(page?.legacy, true)
  assert.ok(page?.lines.some((line) => line.type === "tool" && line.tool === "read"))
  writeFileSync(sessionPath(dir, "ses_new"), "")
  const fresh = readTranscript(dir, "ses_new", 0, undefined, { show: ["text"], readOnly: false, roots: [] })
  assert.ok(fresh)
  assert.equal(fresh?.legacy, false)
  assert.equal(fresh?.lines.length, 0)
})

test("output-off tool lines drop detail", () => {
  const [row] = presentLines(board(), [{
    ts: "2026-06-01T00:00:00.000Z", id: "t", type: "tool", tool: "bash", status: "error",
    input: "secret-in", output: "secret-out", detail: true, err: "boom",
  }], { readOnly: false, show: ["text"] })
  assert.equal(row?.type, "tool")
  if (row?.type !== "tool") return
  assert.equal(row.detail, undefined)
  assert.equal(row.input, undefined)
  assert.equal(row.output, undefined)
  assert.equal(row.err, "boom")
})

test("follow state is not copied back onto the scroll observer during render", () => {
  const view = readFileSync(new URL("../../src/web/app/log/log-view.tsx", import.meta.url), "utf8")
  assert.equal(view.includes("z.o = follow"), false)
  assert.match(view, /Home/)
  assert.match(view, /PageUp/)
  assert.match(view, /z\.o = true/)
  assert.match(view, /pulse\(\), "Working…"/)
  assert.equal(view.includes("● Working"), false)
  const parts = readFileSync(new URL("../../src/web/app/log/parts.tsx", import.meta.url), "utf8")
  assert.equal(/canOpen = \(row: ToolRow\) =>[^\n]*row\.err/.test(parts), false)
  assert.match(parts, /row\.err \? el\("p", "er", row\.err\)/)
})

test("card and log stay inside one Drawer", () => {
  const card = readFileSync(new URL("../../src/web/app/card-drawer.tsx", import.meta.url), "utf8")
  const entry = readFileSync(new URL("../../src/web/app/log/entry.tsx", import.meta.url), "utf8")
  assert.equal((card.match(/<Drawer\b/g) ?? []).length, 1)
  assert.equal(card.includes("if (openSession.value) return"), false)
  assert.match(card, /setLogReady\(0\)/)
  assert.match(card, /view=\{inLog && logReady \? "log" : undefined\}/)
  assert.equal(entry.includes("<Drawer"), false)
  assert.equal(entry.includes("ui/drawer"), true)
  assert.match(entry, /p\.onReady\?\.\(\)/)
  assert.match(entry, /<View key=\{p\.session\} \{\.\.\.p\} \/>/)
})
