process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import http from "node:http"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, PASS, approvedSpecAndTask, codeOf, readyTask, tmpBoard, tmpProject } from "../helpers.ts"
import { cardVersion } from "../../src/card-version.ts"
import { deposit, drainInbox } from "../../src/inbox.ts"
import { loadConfig } from "../../src/config.ts"
import { applyRoutingAction } from "../../src/routing/inbox.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { runTool, TOOLS } from "../../src/tools.ts"
import { Board } from "../../src/store.ts"
import { startWeb } from "../../src/web/server.ts"

const PLANNER = { session: "s-plan", model: "anthropic/claude", agent: "planner" }

function routing(dir: string) {
  writeFileSync(join(dir, "config.yaml"), readFileSync(join(dir, "config.yaml"), "utf8") + "\nrouting:\n  questions: planner_first\n  timeout_minutes: 30\n")
}

function parked(sendBack: boolean) {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  routing(boardDir)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)
  t.board.block(A.session, task.id, "question", "Which parser?", "technical")
  const ref = foldQuestions(t.board.events, task.id)[0]!.ref
  t.board.release(A.session, task.id)
  plannerAnswerQuestion(t.board, boardDir, task.id, ref, "stdlib", PLANNER)
  t.board.claim("builder", A, task.id)
  t.board.submit(A.session, task.id, { summary: "done", evidence: PASS, files_changed: ["src/a.ts"] })
  if (sendBack) t.board.claim("reviewer", A, task.id)
  const seq = foldQuestions(t.board.events, task.id)[0]!.answerSeq!
  return { t, boardDir, id: task.id, ref, seq }
}

test("inbox recovery finishes a send-back that crashed after the owner answer", async () => {
  const { t, boardDir, id, ref, seq } = parked(true)
  const board = t.board
  const orig = board.note.bind(board)
  board.note = ((type: string, data: Record<string, unknown>) => {
    if (type === "advanced" && data.phase === "queued") throw new Error("crash")
    return orig(type, data)
  }) as typeof board.note
  deposit(boardDir, "overrule", { seq, text: "Use the other parser.", sendBack: true })
  await drainInbox(board, boardDir)
  assert.equal(board.get(id).run.phase, "leased")
  assert.equal(foldQuestions(board.events, id)[0]?.supersededBy !== undefined, true)
  board.note = orig as typeof board.note
  await drainInbox(board, boardDir)
  assert.equal(board.get(id).run.phase, "queued")
  assert.equal(board.get(id).run.pos, 0)
  assert.equal(existsSync(join(boardDir, "inbox")), true)
  const waiting = readdirSync(join(boardDir, "inbox")).filter((name: string) => name.endsWith(".json") && !name.startsWith("."))
  assert.deepEqual(waiting, [])
  assert.equal(codeOf(() => board.overrule({ id, ref, text: "again" })), "already_overruled")
  board.close()
})

test("ref-less unblock cannot close an escalated technical question held by the asker", () => {
  const t = tmpBoard()
  const id = readyTask(t, "Escalated")
  t.board.claim("builder", A, id)
  t.board.block(A.session, id, "question", "Which parser?", "technical")
  const ref = foldQuestions(t.board.events, id)[0]!.ref
  t.board.escalate(id, ref, "Timed out.", "timeout")
  assert.equal(t.board.get(id).run.phase, "leased")
  assert.equal(codeOf(() => t.board.unblock(A.session, id, "stdlib")), "owner_answer_required")
  assert.equal(foldQuestions(t.board.events, id)[0]?.state, "escalated")
  t.board.release(A.session, id)
  const ordinary = readyTask(t, "Ordinary")
  t.board.claim("builder", A, ordinary)
  t.board.block(A.session, ordinary, "question", "Library?", "technical")
  t.board.unblock(A.session, ordinary, "stdlib")
  assert.equal(foldQuestions(t.board.events, ordinary)[0]?.state, "answered")
  t.board.close()
})

test("owner notes, claim, and board_get omit a superseded planner answer", () => {
  const { t, id, ref } = parked(false)
  t.board.overrule({ id, ref, text: "Use the other parser." })
  const notes = t.board.ownerNotes(id).map((item) => item.note).join("\n")
  assert.match(notes, /\[owner answer\]/)
  assert.doesNotMatch(notes, /planner answer/)
  assert.doesNotMatch(notes, /stdlib/)
  const got = runTool(TOOLS.find((item) => item.name === "board_get")!, t.board, { session: "s-owner", agent: "owner", model: "" }, { id })
  assert.equal(got.ok, true)
  assert.match(got.text, /\[owner answer\]/)
  assert.doesNotMatch(got.text, /planner answer/)
  const claimed = runTool(TOOLS.find((item) => item.name === "board_claim")!, t.board, { session: "s-rev", agent: "reviewer", model: "" }, {})
  assert.equal(claimed.ok, true)
  const claimText = claimed.text
  assert.match(claimText, /\[owner answer\]/)
  assert.doesNotMatch(claimText, /planner answer/)
  const thread = foldQuestions(t.board.events, id)[0]!
  assert.equal(thread.state, "answered")
  assert.equal(thread.supersededBy !== undefined, true)
  t.board.close()
})

test("needs me lists every escalated question on a card", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  routing(boardDir)
  const id = readyTask(t, "Two")
  t.board.claim("builder", A, id)
  t.board.block(A.session, id, "question", "Retry budget?", "technical")
  t.board.block(A.session, id, "question", "Diff library?", "technical")
  const threads = foldQuestions(t.board.events, id)
  t.board.release(A.session, id)
  t.board.escalate(id, threads[0]!.ref, "First needs you.", "timeout")
  t.board.escalate(id, threads[1]!.ref, "Second needs you.", "planner_failed")
  const view = viewsFromBoard(t.board, { now: new Date(), boardDir })
  const item = (view.needs as { items: { id: string; question?: { ref: number }; questions?: { ref: number; route?: string; why?: string }[]; blockers?: { kind: string; ref?: number; route?: string; why?: string }[] }[] }).items.find((row) => row.id === id)
  assert.ok(item?.question)
  assert.equal(item?.questions?.length, 2)
  for (const row of item?.questions ?? []) {
    assert.equal(typeof row.ref, "number")
    assert.match(row.route ?? "", /planner passed it on/)
    assert.match(row.why ?? "", /needs you/)
  }
  const blockers = (item?.blockers ?? []).filter((row) => row.kind === "question")
  assert.equal(blockers.length, 2)
  for (const row of blockers) {
    assert.equal(typeof row.ref, "number")
    assert.match(row.route ?? "", /planner passed it on/)
    assert.match(row.why ?? "", /needs you/)
  }
  t.board.close()
})

test("overrule rejects conflicting seq and id or ref", () => {
  const { t, boardDir, id, ref, seq } = parked(false)
  const other = readyTask(t, "Other")
  t.board.claim("builder", A, other)
  t.board.block(A.session, other, "question", "Library?", "technical")
  const otherRef = foldQuestions(t.board.events, other)[0]!.ref
  t.board.release(A.session, other)
  plannerAnswerQuestion(t.board, boardDir, other, otherRef, "none", PLANNER)
  assert.equal(codeOf(() => t.board.overrule({ seq, id: other, text: "no" })), "selector_conflict")
  assert.equal(codeOf(() => t.board.overrule({ seq, ref: otherRef, text: "no" })), "selector_conflict")
  assert.equal(codeOf(() => applyRoutingAction(t.board, "overrule", { seq, id: other, ref, text: "no" })), "selector_conflict")
  const kept = foldQuestions(t.board.events, id)[0]!
  assert.equal(kept.supersededBy, undefined)
  t.board.close()
})

test("web baseVersion for overrule follows the card resolved from seq", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const root = join(p.dir, ".board")
  routing(root)
  const board = Board.open(p.log, loadConfig(root))
  const { task } = approvedSpecAndTask({ board, dir: p.dir, logPath: p.log, reopen: () => board })
  const otherId = readyTask({ board, dir: p.dir, logPath: p.log, reopen: () => board }, "Other")
  for (const card of [task.id, otherId]) {
    board.claim("builder", A, card)
    board.block(A.session, card, "question", "Which parser?", "technical")
    const ref = foldQuestions(board.events, card).find((item) => item.state === "open")!.ref
    board.release(A.session, card)
    plannerAnswerQuestion(board, root, card, ref, "stdlib", PLANNER)
  }
  const seq = foldQuestions(board.events, task.id)[0]!.answerSeq!
  const ref = foldQuestions(board.events, task.id)[0]!.ref
  board.tag(task.id, { add: ["bumped"] }, "owner")
  const versionA = cardVersion(board.events, task.id)
  const versionB = cardVersion(board.events, otherId)
  assert.notEqual(versionA, versionB)
  board.close()
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const post = (body: unknown) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const raw = JSON.stringify(body)
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
      headers: { host: `127.0.0.1:${web.port}`, origin: `http://127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}`, "content-type": "application/json", "content-length": Buffer.byteLength(raw) },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(raw)
  })
  try {
    const conflict = await post({ action: "overrule", seq, id: otherId, text: "no", baseVersion: versionB })
    assert.equal(conflict.status, 400)
    assert.match(conflict.body, /selector_conflict/)
    const stale = await post({ action: "overrule", seq, text: "Use the other parser.", baseVersion: versionB })
    assert.equal(stale.status, 409)
    assert.match(stale.body, /card_changed/)
    const queued = await post({ action: "overrule", seq, id: task.id, ref, text: "Use the other parser.", baseVersion: versionA })
    assert.equal(queued.status, 202, queued.body)
  } finally { await web.close() }
})

test("openboard settled outside a project fails with no_project and does not create an inbox", () => {
  const p = tmpProject()
  const settled = p.cli(["settled"])
  const fine = p.cli(["settled", "fine", "1"])
  assert.notEqual(settled.code, 0)
  assert.match(settled.out, /no_project/)
  assert.notEqual(fine.code, 0)
  assert.match(fine.out, /no_project/)
  assert.equal(existsSync(join(p.dir, ".board/inbox")), false)
  const help = p.cli(["--help"])
  assert.match(help.out, /openboard settled/)
})
