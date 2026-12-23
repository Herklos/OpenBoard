import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  MAX_FILES,
  MAX_RECORD_BYTES,
  attachmentBytesOk,
  attachmentCountOk,
  attachmentSetBlocked,
  finishPendingUpload,
  nextPendingId,
  rejectComposerFile,
  type PendingFile,
} from "../../apps/openboard/src/board/attach-limits.ts"
import { cancelDetach, clearPendingDetaches, flushPendingDetaches, scheduleDetach } from "../../apps/openboard/src/board/attach-pending.ts"

test("composer attachment limits reject an 11th file and a 25 MiB total", () => {
  assert.equal(MAX_FILES, 10)
  assert.equal(MAX_RECORD_BYTES, 25 * 1024 * 1024)
  const nine = Array.from({ length: 9 }, (_, i) => ({ id: `id${i}`, name: `f${i}`, state: "done" as const, bytes: 9 * 1024 * 1024, sha256: String(i) }))
  assert.equal(attachmentCountOk(nine), true)
  assert.equal(attachmentCountOk(nine.concat([{ id: "x", name: "x", state: "done", bytes: 1 }])), false)
  assert.equal(attachmentBytesOk(nine.slice(0, 2)), true)
  assert.equal(attachmentBytesOk(nine.slice(0, 3)), false)
  assert.equal(attachmentSetBlocked(nine.slice(0, 3)), "Those attachments are over the 25 MB record limit.")
  assert.equal(attachmentSetBlocked([{ id: "a", name: "a", state: "bad", note: "Too many files" }]), null)
  assert.equal(attachmentSetBlocked(nine.slice(0, 2).concat([{ id: "a", name: "a", state: "bad", note: "Over 10 MB", bytes: 11 * 1024 * 1024 }])), null)
  const attachments = readFileSync(new URL("../../apps/openboard/src/board/attachments.tsx", import.meta.url), "utf8")
  assert.match(attachments, /MAX_RECORD_BYTES/)
  const composer = readFileSync(new URL("../../apps/openboard/src/board/composer-files.tsx", import.meta.url), "utf8")
  assert.match(composer, /attachmentCountOk/)
  assert.match(composer, /attachmentBytesOk/)
  assert.match(composer, /finishPendingUpload/)
  assert.match(composer, /nextPendingId/)
  const dialog = readFileSync(new URL("../../apps/openboard/src/components/shell/NewCardDialog.tsx", import.meta.url), "utf8")
  assert.match(dialog, /attachmentSetBlocked/)
})

test("rejecting an oversized same-name upload keeps the completed attachment", () => {
  const doneId = nextPendingId()
  let rows: PendingFile[] = [{ id: doneId, name: "report.pdf", state: "done", bytes: 100, sha256: "abc" }]
  rows = rejectComposerFile(rows, { name: "report.pdf", size: 11 * 1024 * 1024 }, "Over 10 MB")
  assert.equal(rows.length, 2)
  assert.equal(rows[0]?.id, doneId)
  assert.equal(rows[0]?.state, "done")
  assert.equal(rows[0]?.sha256, "abc")
  assert.equal(rows[1]?.name, "report.pdf")
  assert.equal(rows[1]?.state, "bad")
  assert.equal(rows[1]?.note, "Over 10 MB")
  assert.notEqual(rows[1]?.id, doneId)
  const composer = readFileSync(new URL("../../apps/openboard/src/board/composer-files.tsx", import.meta.url), "utf8")
  assert.match(composer, /rejectComposerFile/)
  assert.doesNotMatch(composer, /filter\(\(row\) => row\.name !== file\.name\)/)
})

test("composer upload completion matches by client id after remove and re-add same name", () => {
  const firstId = nextPendingId()
  const secondId = nextPendingId()
  assert.notEqual(firstId, secondId)
  let rows = [{ id: firstId, name: "same.txt", state: "up" as const, bytes: 10 }]
  rows = rows.filter((row) => row.id !== firstId)
  rows = rows.concat([{ id: secondId, name: "same.txt", state: "up", bytes: 20 }])
  rows = finishPendingUpload(rows, firstId, { state: "done", sha256: "OLD", bytes: 10 })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.id, secondId)
  assert.equal(rows[0]?.state, "up")
  assert.equal(rows[0]?.sha256, undefined)
  rows = finishPendingUpload(rows, secondId, { state: "done", sha256: "NEW", bytes: 20 })
  assert.equal(rows[0]?.state, "done")
  assert.equal(rows[0]?.sha256, "NEW")
  assert.equal(rows[0]?.bytes, 20)
})

test("pending attachment removals keep independent timers and flush on unmount", () => {
  const pending = new Map()
  const fired: string[] = []
  scheduleDetach(pending, "a", 30, (sha) => fired.push(sha))
  scheduleDetach(pending, "b", 30, (sha) => fired.push(sha))
  assert.equal(pending.size, 2)
  cancelDetach(pending, "a")
  assert.equal(pending.size, 1)
  flushPendingDetaches(pending, (sha) => fired.push(sha))
  assert.equal(pending.size, 0)
  assert.deepEqual(fired, ["b"])
  clearPendingDetaches(pending)
  assert.equal(pending.size, 0)
  const source = readFileSync(new URL("../../apps/openboard/src/board/attachments.tsx", import.meta.url), "utf8")
  assert.match(source, /scheduleDetach/)
  assert.match(source, /flushPendingDetaches\(pendingRef\.current/)
  assert.match(source, /liveRef\.current = false/)
  assert.match(source, /goneRef\.current\.has\(target\)/)
  assert.doesNotMatch(source, /setGone\(\(prev\) => \{ const next = new Set\(prev\); next\.delete\(target\); return next \}\)\s*\n\s*setPendingTick/)
})

test("attachment drawer drops optimistic rows when the writer refuses a 202 attach", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/board/attachments.tsx", import.meta.url), "utf8")
  assert.match(source, /waitForAction/)
  assert.match(source, /result\.status !== 202 \|\| !result\.requestId/)
  assert.match(source, /drop\(\); could\("attach", o\.reason\)/)
  assert.match(source, /o\.code !== "pending" && o\.code !== "timeout"/)
})
test("HEIC load clears the loading cache entry after a transient fetch failure", async () => {
  const heic = await import("../../apps/openboard/src/board/attach/heic.ts")
  heic.clearHeicCache()
  const original = globalThis.fetch
  globalThis.fetch = async () => { throw new Error("network down") }
  try {
    const first = await heic.loadHeicView("deadbeef", "tok")
    assert.equal(first.state, "none")
    assert.equal(heic.heicCached("deadbeef"), undefined)
    let calls = 0
    globalThis.fetch = async () => {
      calls += 1
      return new Response("not-heic", { status: 404 })
    }
    const second = await heic.loadHeicView("deadbeef", "tok")
    assert.equal(second.state, "none")
    assert.ok(calls >= 1)
    assert.equal(heic.heicCached("deadbeef")?.state, "none")
  } finally {
    globalThis.fetch = original
    heic.clearHeicCache()
  }
  const source = readFileSync(new URL("../../apps/openboard/src/board/attach/heic.ts", import.meta.url), "utf8")
  assert.match(source, /cache\.delete\(key\)/)
})

test("HEIC load retries after two 503 responses instead of caching none", async () => {
  const heic = await import("../../apps/openboard/src/board/attach/heic.ts")
  heic.clearHeicCache()
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return new Response("down", { status: 503 })
  }
  try {
    const first = await heic.loadHeicView("abc503", "tok")
    assert.equal(first.state, "none")
    assert.equal(heic.heicCached("abc503"), undefined)
    const before = calls
    const second = await heic.loadHeicView("abc503", "tok")
    assert.equal(second.state, "none")
    assert.ok(calls > before)
    assert.equal(heic.heicCached("abc503"), undefined)
  } finally {
    globalThis.fetch = original
    heic.clearHeicCache()
  }
  const source = readFileSync(new URL("../../apps/openboard/src/board/attach/heic.ts", import.meta.url), "utf8")
  assert.match(source, /s >= 500 \|\| s === 429|status >= 500 \|\| status === 429/)
})
