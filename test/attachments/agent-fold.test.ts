import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { applyAttach } from "../../src/attachments/apply.ts"
import { boardAttach } from "../../src/attachments/agent.ts"
import { attachmentsOf } from "../../src/attachments/fold.ts"
import { showAttachmentLines } from "../../src/attachments/view.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { putBytes } from "../../src/attachments/store.ts"
import { A, tmpProject } from "../helpers.ts"

const ev = (type: string, data: Record<string, unknown>, ts: string) => ({ type, ts, data })

test("purpose, role, session and note fold, and an event without them stays plain", () => {
  const sha = "a".repeat(64)
  const other = "b".repeat(64)
  const events = [
    ev("attachment_added", { id: "T-1", sha256: sha, name: "a.png", type: "image/png", bytes: 4, purpose: "evidence", role: "reviewer", session: "s", note: "ran it" }, "t1"),
    ev("attachment_added", { id: "T-1", sha256: sha, name: "again.png", type: "image/png", bytes: 4, purpose: "output" }, "t2"),
    ev("attachment_added", { id: "T-1", sha256: other, name: "b.txt", type: "text/plain", bytes: 1 }, "t3"),
    ev("attachment_removed", { id: "T-1", sha256: other }, "t4"),
  ]
  assert.deepEqual(attachmentsOf(events, "T-1"), [{
    sha256: sha, name: "a.png", type: "image/png", bytes: 4, at: "t1",
    purpose: "evidence", role: "reviewer", session: "s", note: "ran it",
  }])
  const lines = showAttachmentLines(events, "T-1")
  assert.match(lines[1] ?? "", /a\.png\s+evidence\s+reviewer/)
})

test("a human attach still fits after six agent files, up to ten", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const boardDir = join(p.dir, ".board")
  try {
    const spec = board.file({ kind: "spec_row", title: "Spec" }, "planner")
    board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
    board.submit("s-plan", spec.id, { summary: "draft" })
    board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
    board.verify("s-crit", spec.id, { verdict: "accept" })
    board.decide(spec.id, "approve")
    board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
    const task = board.file({ kind: "task", title: "Build", cites: [spec.id] }, "planner")
    board.submit("s-split", spec.id, { summary: "tasks" })
    const who = { ...A, root: p.dir }
    board.claim("builder", who, task.id)
    for (let n = 0; n < 6; n++) {
      const path = join(p.dir, `a${n}.txt`)
      writeFileSync(path, `n${n}`)
      boardAttach.run(board, who, { id: task.id, path, purpose: "output" })
    }
    const files = []
    for (let n = 0; n < 4; n++) files.push({ ...putBytes(boardDir, Buffer.from(`h${n}`)), name: `h${n}.txt` })
    applyAttach(board, boardDir, task.id, files)
    assert.equal(attachmentsOf(board.events, task.id).length, 10)
    assert.equal(attachmentsOf(board.events, task.id).filter((row) => row.role).length, 6)
    assert.throws(() => applyAttach(board, boardDir, task.id, [{ ...putBytes(boardDir, Buffer.from("over")), name: "over.txt" }]))
  } finally { board.close() }
})
