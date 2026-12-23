import assert from "node:assert/strict"
import { test } from "node:test"
import { attachmentsOf } from "../../src/attachments/fold.ts"
import { tmpBoard } from "../helpers.ts"

const ev = (type: string, data: Record<string, unknown>, ts: string) => ({ type, ts, data })

test("attachments fold from added and removed events", () => {
  const sha = "a".repeat(64)
  const other = "b".repeat(64)
  const events = [
    ev("attachment_added", { id: "T-1", sha256: sha, name: "a.png", type: "image/png", bytes: 4, purpose: "evidence", role: "reviewer", session: "s", note: "ran it" }, "t1"),
    ev("attachment_added", { id: "T-1", sha256: sha, name: "again.png", type: "image/png", bytes: 4, purpose: "output" }, "t2"),
    ev("attachment_removed", { id: "T-1", sha256: sha }, "t3"),
    ev("attachment_added", { id: "T-1", sha256: sha, name: "back.png", type: "image/png", bytes: 9 }, "t4"),
    ev("attachment_added", { id: "T-2", sha256: other, name: "b.txt", type: "text/plain", bytes: 1 }, "t5"),
    ev("attachment_removed", { id: "T-1", sha256: other }, "t6"),
  ]
  assert.deepEqual(attachmentsOf(events, "T-1"), [{ sha256: sha, name: "back.png", type: "image/png", bytes: 9, at: "t4" }])
  assert.deepEqual(attachmentsOf(events, "T-9"), [])
  const withMeta = [
    ev("attachment_added", { id: "T-3", sha256: sha, name: "a.png", type: "image/png", bytes: 4, purpose: "evidence", role: "reviewer", session: "s", note: "ran it" }, "t1"),
  ]
  assert.deepEqual(attachmentsOf(withMeta, "T-3"), [{
    sha256: sha, name: "a.png", type: "image/png", bytes: 4, at: "t1",
    purpose: "evidence", role: "reviewer", session: "s", note: "ran it",
  }])
})

test("a journal with an unknown future event still opens and changes no record", () => {
  const t = tmpBoard()
  const filed = t.board.file({ kind: "spec_row", title: "Stay" }, "owner")
  const before = t.board.records().map((record) => ({ id: record.id, title: record.title, status: record.status, phase: record.run.phase }))
  t.board.note("future_widget", { id: filed.id, extra: true })
  t.board.close()
  const again = t.reopen()
  assert.deepEqual(again.records().map((record) => ({ id: record.id, title: record.title, status: record.status, phase: record.run.phase })), before)
  assert.equal(again.events.some((event) => event.type === "future_widget"), true)
  again.close()
})
