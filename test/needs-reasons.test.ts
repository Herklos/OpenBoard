import { test } from "node:test"
import assert from "node:assert/strict"
import { A, B, PASS, approvedSpecAndTask, tmpBoard, tmpProject } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { join } from "node:path"
import { drainInbox, waitingItems } from "../src/inbox.ts"
import { viewsFromBoard } from "../src/views.ts"
import { renderNeeds } from "../src/web/render.ts"

const reason = {
  summary: "Choose the fallback",
  blockers: ["First", "Second", "Third", "Fourth"],
  options: [{ id: "local", label: "Use local storage", recommended: true }, { id: "requeue", label: "Try again" }],
  groupKey: "storage:local",
}

test("structured approval and blocked verification replay and group under the oldest request", () => {
  const t = tmpBoard()
  const { task, s } = approvedSpecAndTask(t)
  const other = t.board.file({ kind: "task", title: "Another task", cites: [s.id] }, "planner")
  t.board.claim("builder", A, task.id)
  for (const invalid of [
    {}, { summary: "two\nlines" }, { summary: "x".repeat(201) },
    { summary: "x", blockers: Array(11).fill("x") }, { summary: "x", blockers: ["x".repeat(201)] },
    { summary: "x", options: Array(4).fill(reason.options[0]) },
    { summary: "x", options: [reason.options[0], reason.options[0]] },
    { summary: "x", options: [{ id: "Bad id", label: "Bad" }] },
    { summary: "x", options: [reason.options[0], { ...reason.options[1], recommended: true }] },
    { summary: "x", groupKey: "has spaces" },
  ]) assert.throws(() => t.board.requestApproval(A.session, task.id, "legacy", invalid), { code: "invalid_reason" })
  t.board.requestApproval(A.session, task.id, "legacy", reason)
  t.board.claim("builder", A, other.id)
  t.board.submit(A.session, other.id, { evidence: PASS })
  t.board.claim("reviewer", B, other.id)
  t.board.verify(B.session, other.id, { verdict: "blocked", reason: "legacy block", needs: reason })
  t.board.close()
  const replay = t.reopen()
  try {
    assert.deepEqual(replay.get(task.id).run.pending?.reason, reason)
    assert.deepEqual(replay.get(other.id).run.pending?.reason, reason)
    const result = viewsFromBoard(replay, { view: "needs", now: new Date() }).needs
    assert.deepEqual(result.items.map(({ id, sameAs }) => [id, sameAs]), [[task.id, [other.id]]])
    assert.equal(result.items[0].summary, reason.summary)
    assert.deepEqual(result.items[0].options, reason.options)
    const html = renderNeeds(result, true)
    assert.match(html, /Use local storage \(recommended\)/i)
    const [preview, details] = html.split('<details class="record-details"')
    assert.match(preview, /First.*Second.*Third/)
    assert.doesNotMatch(preview, /Fourth/)
    assert.match(details, /<summary>Details<\/summary>.*Fourth.*<\/details>/)
    assert.equal(html.match(/<details\b/g)?.length, 1)
    assert.ok(html.includes(`${task.id} · ${other.id} same cause`))
    assert.ok(html.includes(`Applies to ${task.id} and ${other.id}`))
  } finally { replay.close() }
})

test("CLI displays structured reasons and queues the selected action", async () => {
  const t = tmpProject()
  assert.equal(t.cli(["init", "."]).code, 0)
  const boardDir = join(t.dir, ".board")
  const board = Board.open(t.log, loadConfig(boardDir))
  try {
    const { task } = approvedSpecAndTask({ board })
    board.claim("builder", A, task.id)
    board.requestApproval(A.session, task.id, undefined, reason)
    for (const args of [["list", "--needs-you"], ["show", task.id]]) {
      const result = t.cli(args)
      assert.equal(result.code, 0, result.out)
      assert.match(result.out, /Choose the fallback/)
      assert.match(result.out, /\+1 more/)
      assert.match(result.out, /Use local storage.*recommended/i)
      assert.doesNotMatch(result.out, /Fourth/)
    }
    const choice = t.cli(["choose", task.id, "local", "--note", "For now", "--wait", "0"])
    assert.equal(choice.code, 0, choice.out)
    assert.equal(waitingItems(boardDir)[0].item.action, "approve")
    await drainInbox(board, boardDir)
    assert.equal(board.get(task.id).run.phase, "queued")
    assert.ok(board.ownerNotes(task.id).some((entry) => entry.note === "chose Use local storage: For now"))
  } finally { board.close() }
})

test("web confirms the displayed group and queues the lead option for every member", async () => {
  const t = tmpProject()
  assert.equal(t.cli(["init", "."]).code, 0)
  const boardDir = join(t.dir, ".board")
  const board = Board.open(t.log, loadConfig(boardDir))
  const { task, s } = approvedSpecAndTask({ board })
  const other = board.file({ kind: "task", title: "Also blocked", cites: [s.id] }, "planner")
  board.claim("builder", A, task.id)
  board.requestApproval(A.session, task.id, undefined, reason)
  board.claim("builder", A, other.id)
  board.submit(A.session, other.id, { evidence: PASS })
  board.claim("reviewer", B, other.id)
  board.verify(B.session, other.id, { verdict: "blocked", needs: { summary: "Same cause", groupKey: reason.groupKey } })
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: t.dir, port: 0, write: true })
  const origin = `http://127.0.0.1:${web.port}`
  const headers = { authorization: `Bearer ${web.token}`, origin, "content-type": "application/json" }
  try {
    const { items: [lead] } = await (await fetch(`${origin}/api/view/needs`, { headers })).json()
    const post = (hash: string) => fetch(`${origin}/api/action`, {
      method: "POST", headers, body: JSON.stringify({ action: "choose", id: task.id, option: "local", hash }),
    })
    assert.equal((await post(lead.seen.pendingHash)).status, 409)
    assert.equal(waitingItems(boardDir).length, 0)
    const result = await post(lead.sameAsHash)
    assert.equal(result.status, 202, await result.text())
    assert.equal((await post(lead.sameAsHash)).status, 409)
    assert.equal(waitingItems(boardDir).length, 2)
    await drainInbox(board, boardDir)
    for (const id of [task.id, other.id]) {
      assert.equal(board.get(id).run.phase, "queued")
      assert.equal(board.ownerNotes(id).at(-1)?.note, "chose Use local storage")
    }
  } finally { await web.close(); board.close() }
})
