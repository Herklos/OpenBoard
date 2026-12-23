import assert from "node:assert/strict"
import { test } from "node:test"
import { actionFrom } from "../../src/actions.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { boardTab } from "../../src/action/board-tab.ts"
import { applyItem, deposit } from "../../src/inbox.ts"
import { A, approvedSpecAndTask, codeOf, doneTask, tmpBoard } from "../helpers.ts"

test("archive hides item from active board, blocks claim, and unarchive restores exact state", () => {
  const t = tmpBoard()
  const { s, task } = approvedSpecAndTask(t)
  const doneId = doneTask(t, "shipped item")

  const archived = t.board.archive(task.id, "defer for now")
  assert.ok(archived.archivedAt)
  assert.equal(archived.status, "open")
  assert.equal(archived.run.phase, "queued")

  // Cannot claim an archived card
  assert.equal("none" in t.board.claim("builder", A), true)

  // Hidden from active board columns, counted in archivedCount
  const activeTab = boardTab(t.board, { now: new Date() })
  const activeIds = activeTab.columns.flatMap((c) => c.cards.map((card) => card.id))
  assert.equal(activeIds.includes(task.id), false)
  assert.equal(activeTab.archivedCount, 1)

  // Visible when archived=true is requested
  const withArchived = boardTab(t.board, { now: new Date(), archived: true })
  assert.ok(withArchived.archived?.some((card) => card.id === task.id))

  // Archiving a done card also preserves done state on unarchive
  t.board.archive(doneId)
  assert.equal(t.board.get(doneId).status, "done")
  const restoredDone = t.board.unarchive(doneId)
  assert.equal(restoredDone.archivedAt, undefined)
  assert.equal(restoredDone.status, "done")

  // Unarchiving queued task restores it to active board and allows claim again
  const restored = t.board.unarchive(task.id)
  assert.equal(restored.archivedAt, undefined)
  assert.equal(restored.run.phase, "queued")
  const afterTab = boardTab(t.board, { now: new Date() })
  assert.equal(afterTab.archivedCount, 0)
  assert.ok(afterTab.columns.flatMap((c) => c.cards.map((card) => card.id)).includes(task.id))

  // Reopen journal replays archive/unarchive cleanly
  t.board.archive(s.id)
  t.board.close()
  const reopened = t.reopen()
  assert.ok(reopened.get(s.id).archivedAt)
  assert.equal(reopened.get(task.id).archivedAt, undefined)
})

test("archive and delete reject actively leased cards and invalid state transitions", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)

  assert.equal(codeOf(() => t.board.archive(task.id)), "card_leased")
  assert.equal(codeOf(() => t.board.deleteRecord(task.id)), "card_leased")

  t.board.release(A.session, task.id)
  assert.equal(codeOf(() => t.board.unarchive(task.id)), "not_archived")
  t.board.archive(task.id)
  assert.equal(codeOf(() => t.board.archive(task.id)), "already_archived")
})

test("delete permanently removes item and cleans dangling links and cites across replay", () => {
  const t = tmpBoard()
  const { s, task } = approvedSpecAndTask(t)
  const child = t.board.file({ kind: "task", title: "Follow up", cites: [s.id], refs: [s.id], dependsOn: [task.id] }, "planner")

  assert.ok(t.board.get(child.id).links.some((l) => l.target === task.id))
  assert.ok(t.board.get(child.id).cites.includes(s.id))

  t.board.deleteRecord(task.id, "duplicate")
  assert.equal(codeOf(() => t.board.get(task.id)), "not_found")
  assert.equal(t.board.records().some((r) => r.id === task.id), false)
  assert.equal(t.board.get(child.id).links.some((l) => l.target === task.id), false)

  t.board.deleteRecord(s.id)
  assert.equal(t.board.get(child.id).cites.includes(s.id), false)
  assert.equal((t.board.get(child.id).refs ?? []).includes(s.id), false)
  t.board.close()
  const reopened = t.reopen()
  assert.equal(codeOf(() => reopened.get(task.id)), "not_found")
  assert.equal(reopened.get(child.id).links.some((l) => l.target === task.id), false)
  assert.equal(reopened.get(child.id).cites.includes(s.id), false)
})

test("actionFrom and inbox applyItem handle archive_card, unarchive_card, and delete_card", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)

  assert.deepEqual(actionFrom({ action: "delete_card", id: task.id }), { error: "confirm_required", message: "Permanent deletion requires explicit confirmation." })
  const arc = actionFrom({ action: "archive_card", id: task.id, note: "hold off" })
  assert.ok("action" in arc && arc.action === "archive_card")
  const unarc = actionFrom({ action: "unarchive_card", id: task.id })
  assert.ok("action" in unarc && unarc.action === "unarchive_card")
  const del = actionFrom({ action: "delete_card", id: task.id, confirm: true })
  assert.ok("action" in del && del.action === "delete_card")

  const bDir = t.dir + "/b"
  const q1 = deposit(bDir, arc.action, arc.args)
  applyItem(t.board, q1.item)
  assert.ok(t.board.get(task.id).archivedAt)

  const q2 = deposit(bDir, unarc.action, unarc.args)
  applyItem(t.board, q2.item)
  assert.equal(t.board.get(task.id).archivedAt, undefined)

  const q3 = deposit(bDir, del.action, del.args)
  applyItem(t.board, q3.item)
  assert.equal(codeOf(() => t.board.get(task.id)), "not_found")
})

test("archived cards are excluded from views.needs, views.board, list(needsYou), and reject owner mutations", () => {
  const t = tmpBoard()
  const s = t.board.file({ kind: "spec_row", title: "Awaiting gate" }, "planner")
  t.board.claim("planner", { session: "s-p1", model: "anthropic/claude-opus-5-5", agent: "planner" }, s.id)
  t.board.submit("s-p1", s.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-r1", model: "openai/gpt-6.2-sol", agent: "reviewer" }, s.id)
  t.board.verify("s-r1", s.id, { verdict: "accept" })
  assert.equal(t.board.get(s.id).run.phase, "awaiting_approval")

  const task = t.board.file({ kind: "task", title: "Board task" }, "planner")
  t.board.archive(s.id)
  t.board.archive(task.id)

  assert.equal(codeOf(() => t.board.decide(s.id, "approve")), "card_archived")
  assert.equal(codeOf(() => t.board.requeue(s.id)), "card_archived")
  assert.equal(codeOf(() => t.board.cancel(task.id, "no")), "card_archived")
  assert.equal(codeOf(() => t.board.tag(task.id, { add: ["x"] }, "owner")), "card_archived")
  assert.equal(codeOf(() => t.board.link(task.id, { type: "related_to", target: s.id }, "owner")), "card_archived")
  assert.equal(t.board.list({ needsYou: true }).some((r) => r.id === s.id), false)

  const needs = viewsFromBoard(t.board, { view: "needs", now: new Date() }).needs as { items: { id: string }[] }
  assert.equal(needs.items.some((r) => r.id === s.id), false)

  const classicBoard = viewsFromBoard(t.board, { view: "board", kind: "task", now: new Date() }).board as { columns: Record<string, { id: string }[]> }
  const allClassicIds = Object.values(classicBoard.columns).flat().map((c) => c.id)
  assert.equal(allClassicIds.includes(task.id), false)

  // Archiving a repeat series stops manual and automatic repeat spawning
  const rep = t.board.file({ kind: "task", title: "Weekly job", repeat: { every: "1d" } })
  t.board.archive(rep.id)
  assert.equal(codeOf(() => t.board.runRepeat(rep.id)), "card_archived")
  assert.equal(codeOf(() => t.board.pauseRepeat(rep.id)), "card_archived")
  assert.equal(codeOf(() => t.board.resumeRepeat(rep.id)), "card_archived")
  assert.equal(codeOf(() => t.board.setRepeat(rep.id, { every: "2d" })), "card_archived")
})
