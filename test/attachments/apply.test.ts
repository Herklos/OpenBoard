import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { applyItem, deposit } from "../../src/inbox.ts"
import { Board, BoardError } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { putBytes } from "../../src/attachments/store.ts"
import { MAX_RECORD_BYTES } from "../../src/attachments/limits.ts"
import { tmpProject } from "../helpers.ts"

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x22])

function project() {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(p.log, loadConfig(boardDir))
  return { ...p, board, boardDir }
}

test("file with attachments commits the file first and refuses a missing blob with nothing filed", () => {
  const p = project()
  try {
    const stored = putBytes(p.boardDir, png)
    const filed = deposit(p.boardDir, "file", { kind: "spec_row", title: "With file", attachments: [{ sha256: stored.sha256, name: "shot.png", type: "text/plain", bytes: 1 }] })
    const result = applyItem(p.board, filed.item) as { id: string }
    const types = p.board.events.filter((event) => event.data.id === result.id).map((event) => event.type)
    assert.deepEqual(types.filter((type) => type === "filed" || type === "attachment_added"), ["filed", "attachment_added"])
    const added = p.board.events.find((event) => event.type === "attachment_added")!
    assert.equal(added.data.type, "image/png")
    assert.equal(added.data.bytes, png.length)
    assert.equal(added.data.name, "shot.png")
    const missing = "c".repeat(64)
    const before = p.board.records().length
    const bad = deposit(p.boardDir, "file", { kind: "spec_row", title: "Missing", attachments: [{ sha256: missing, name: "nope.bin" }] })
    assert.throws(() => applyItem(p.board, bad.item), (error: unknown) => error instanceof BoardError && (error as BoardError).code === "attachment_missing")
    assert.equal(p.board.records().length, before)
  } finally { p.board.close() }
})

test("attach and detach round-trip, and limits are enforced", () => {
  const p = project()
  try {
    const id = p.board.file({ kind: "spec_row", title: "Host" }, "owner").id
    const stored = putBytes(p.boardDir, Buffer.from("hello"))
    applyItem(p.board, deposit(p.boardDir, "attach", { id, files: [{ sha256: stored.sha256, name: "note.txt" }] }).item)
    applyItem(p.board, deposit(p.boardDir, "attach", { id, files: [{ sha256: stored.sha256, name: "note.txt" }] }).item)
    assert.equal(p.board.events.filter((event) => event.type === "attachment_added").length, 1)
    applyItem(p.board, deposit(p.boardDir, "detach", { id, sha256: stored.sha256 }).item)
    assert.equal(p.board.events.filter((event) => event.type === "attachment_removed").length, 1)
    assert.throws(() => applyItem(p.board, deposit(p.boardDir, "detach", { id, sha256: stored.sha256 }).item), (error: unknown) => (error as BoardError).code === "not_found")
    const many = Array.from({ length: 11 }, () => putBytes(p.boardDir, Buffer.from(String(Math.random()))).sha256)
    assert.throws(() => applyItem(p.board, deposit(p.boardDir, "attach", { id, files: many.map((sha256) => ({ sha256, name: "f.txt" })) }).item), (error: unknown) => (error as BoardError).code === "invalid_attachment")
    const chunk = (fill: number) => Buffer.alloc(9 * 1024 * 1024, fill)
    const first = putBytes(p.boardDir, chunk(1))
    const second = putBytes(p.boardDir, chunk(2))
    const third = putBytes(p.boardDir, chunk(3))
    applyItem(p.board, deposit(p.boardDir, "attach", { id, files: [{ sha256: first.sha256, name: "a.bin" }, { sha256: second.sha256, name: "b.bin" }] }).item)
    assert.throws(() => applyItem(p.board, deposit(p.boardDir, "attach", { id, files: [{ sha256: third.sha256, name: "c.bin" }] }).item), (error: unknown) => (error as BoardError).code === "attachment_limit")
    assert.ok(MAX_RECORD_BYTES > 0)
  } finally { p.board.close() }
})
