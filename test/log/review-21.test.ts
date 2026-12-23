import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sessionPath } from "../../src/session-log/read.ts"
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
