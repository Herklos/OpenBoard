import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isSensitiveReadPath } from "../../src/session-log/redact.ts"
import { readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-22-")), ".board")
const writer = (dir: string) => attachTranscript(dir, {
  owns: () => true, show: () => ["text", "reasoning", "output"], now: () => new Date("2026-06-01T00:00:00.000Z"), roots: () => ["/proj"],
})
const opts = { show: ["text", "output"], readOnly: false, roots: [] as string[] }

test("sensitive reads ignore surrounding whitespace", () => {
  for (const target of [" .env", "\tid_rsa", "key.pem ", "server.pem "]) assert.equal(isSensitiveReadPath(target), true, target)
  const dir = board()
  const w = writer(dir)
  const secret = "PEM_BODY_SHOULD_NOT_LAND"
  w.onEvent({
    type: "message.part.updated",
    data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "read", state: { status: "completed", input: { filePath: " .env" }, output: secret } } },
  })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  w.close()
  assert.equal(raw.includes(secret), false)
  assert.match(raw, /"secret":true/)
  const page = readTranscript(dir, "ses_ok", 0, undefined, opts)
  const tool = page?.lines.find((line) => line.type === "tool")
  assert.equal(tool?.type, "tool")
  if (tool?.type !== "tool") return
  assert.equal(tool.output, undefined)
  assert.equal(tool.secret, true)
})
