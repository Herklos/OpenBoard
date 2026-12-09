import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { A, approvedSpecAndTask, tmpBoard } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { EventLog } from "../src/events.ts"

const code = (f: () => unknown) => {
  try { f() } catch (e) { return (e as { code: string }).code }
  return "no_error"
}

test("a read-only board shows an expired lease as expired and leaves the journal byte for byte identical", () => {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.close()
  const before = readFileSync(t.logPath)
  const mtime = statSync(t.logPath).mtimeMs
  now = new Date("2026-12-09T11:00:00Z")
  const ro = Board.openReadOnly(t.logPath, t.board.config, () => now)
  assert.equal(ro.sweep().join(), task.id)
  assert.equal(ro.get(task.id).run.phase, "queued")
  assert.equal(ro.get(task.id).run.leaseExpired, true)
  assert.equal(ro.list().length, 2)
  ro.close()
  assert.deepEqual(readFileSync(t.logPath), before)
  assert.equal(statSync(t.logPath).mtimeMs, mtime)
})

test("every write on a read-only board is refused", () => {
  const t = tmpBoard()
  approvedSpecAndTask(t)
  t.board.close()
  const ro = Board.openReadOnly(t.logPath, t.board.config)
  assert.equal(code(() => ro.file({ kind: "spec_row", title: "x" }, "planner")), "read_only")
  assert.equal(code(() => ro.claim("builder", A)), "read_only")
  assert.equal(code(() => ro.note("x", {})), "read_only")
})

test("opening read-only does not drop a torn last line; verify reports it", () => {
  const t = tmpBoard()
  approvedSpecAndTask(t)
  t.board.close()
  appendFileSync(t.logPath, '{"seq":999,"ts":"x","ty')
  const before = readFileSync(t.logPath)
  const ro = Board.openReadOnly(t.logPath, t.board.config)
  assert.ok(ro.list().length > 0)
  ro.close()
  assert.deepEqual(readFileSync(t.logPath), before)
  const v = EventLog.verify(t.logPath)
  assert.ok(v.ok && v.tornBytes === Buffer.byteLength('{"seq":999,"ts":"x","ty'))
})

test("verify names the first broken line and a missing journal is not an error", () => {
  const t = tmpBoard()
  approvedSpecAndTask(t)
  t.board.close()
  const lines = readFileSync(t.logPath, "utf8").split("\n")
  lines[0] = lines[0]!.replace("Retries are bounded", "x")
  writeFileSync(t.logPath, lines.join("\n"))
  const v = EventLog.verify(t.logPath)
  assert.ok(!v.ok && v.line === 1)
  const none = EventLog.verify(t.logPath + ".absent")
  assert.ok(none.ok && none.events === 0)
})
