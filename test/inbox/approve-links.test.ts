import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { approveAll, toGate, tmpBoard } from "../helpers.ts"
import { deposit, drainInbox, pendingHash } from "../../src/inbox.ts"
import { stepLabel } from "../../src/store.ts"

test("an inbox approve of a record linked both ways goes through, and a refusal names the card", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const [m, k] = ["milestone", "risk"].map((kind) => t.board.file({ kind, title: kind, workflow: "roadmap-change" }, "roadmapper").id)
  t.board.link(m!, { type: "related_to", target: k! }, "roadmapper")
  t.board.link(k!, { type: "related_to", target: m! }, "roadmapper")
  approveAll(t, m!)
  toGate(t, k!)
  const record = t.board.get(k!)
  deposit(boardDir, "approve", { id: k }, { phase: record.run.phase, step: stepLabel(record.flow[record.run.pos]) ?? "", pendingHash: pendingHash(record) })
  deposit(boardDir, "approve", { id: "K-404" })
  await drainInbox(t.board, boardDir)
  assert.equal(t.board.get(k!).status, "approved")
  assert.deepEqual(t.board.linksOf(k!).filter((l) => l.type === "related_to").map((l) => [l.target, l.direction]), [[m, "in"]])
  const refused = t.board.events.filter((event) => event.type === "inbox_refused")
  assert.deepEqual(refused.map((event) => event.data.id), ["K-404"])
})
