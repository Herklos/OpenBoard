import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { watchSessionLogs } from "../../src/session-log/route.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-privacy-")), ".board")

test("GET and SSE drop text and reasoning bodies when those gates are off", async () => {
  const dir = board()
  mkdirSync(join(dir, "state", "sessions"), { recursive: true })
  const file = sessionPath(dir, "ses_gate")
  const row = (id: string, type: "text" | "reasoning", add: string, ts: string) => JSON.stringify({ ts, id, type, add, end: true }) + "\n"
  writeFileSync(file, row("t", "text", "SECRETTEXT", "2026-06-01T00:00:00.000Z") + row("r", "reasoning", "SECRETTHINK", "2026-06-01T00:00:01.000Z"))
  const page = readTranscript(dir, "ses_gate", 0, undefined, { show: [], readOnly: false, roots: [] })
  const body = JSON.stringify(page?.lines ?? [])
  assert.equal(body.includes("SECRETTEXT"), false)
  assert.equal(body.includes("SECRETTHINK"), false)
  assert.equal(page?.lines.some((line) => line.type === "text" || line.type === "reasoning"), true)
  const events: { lines: { add?: string }[] }[] = []
  const watch = watchSessionLogs(dir, (event) => events.push(event), { readOnly: () => false, roots: [], show: () => [] })
  await new Promise((resolve) => setTimeout(resolve, 30))
  appendFileSync(file, row("t2", "text", "MORETEXT", "2026-06-01T00:00:02.000Z") + row("r2", "reasoning", "MORETHINK", "2026-06-01T00:00:03.000Z"))
  let hit = false
  for (let i = 0; i < 30 && !hit; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    hit = events.some((event) => event.lines.some((line) => line.add === undefined))
  }
  watch.close()
  const live = JSON.stringify(events)
  assert.equal(hit, true)
  assert.equal(live.includes("MORETEXT"), false)
  assert.equal(live.includes("MORETHINK"), false)
})
