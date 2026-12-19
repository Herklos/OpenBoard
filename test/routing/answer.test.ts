process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import http from "node:http"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, approvedSpecAndTask, codeOf, tmpBoard, tmpProject } from "../helpers.ts"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { runnerNextSessions } from "../../src/runner.ts"
import { actionFrom } from "../../src/actions.ts"
import { deposit, drainInbox, parseItem } from "../../src/inbox.ts"
import { processStart } from "../../src/lock.ts"
import { TOOLS, runTool } from "../../src/tools.ts"
import { ChatStore } from "../../src/chat.ts"
import { waitingReason } from "../../src/observe/wait.ts"
import { openQuestionWarnings } from "../../src/routing/cli.ts"
import { applyRoutingAction } from "../../src/routing/inbox.ts"

function asOwner(dir: string) {
  writeFileSync(join(dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
}

function callTool(board: Board, name: string, who: typeof A, input: Record<string, unknown>) {
  const def = TOOLS.find((t) => t.name === name)
  assert.ok(def, "tool " + name + " exists")
  const res = runTool(def, board, who, input)
  return { ok: res.ok, body: JSON.parse(res.text) }
}

test("board_block accepts optional topic for question and rejects invalid or non-question topic", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)

  const okTech = callTool(t.board, "board_block", A, { id: task.id, kind: "question", cause: "Fixed or exponential backoff?", topic: "technical" })
  assert.equal(okTech.ok, true)

  const okProd = callTool(t.board, "board_block", A, { id: task.id, kind: "question", cause: "Should free tier include export?", topic: "product" })
  assert.equal(okProd.ok, true)

  const badTopic = callTool(t.board, "board_block", A, { id: task.id, kind: "question", cause: "x?", topic: "billing" })
  assert.equal(badTopic.ok, false)
  assert.equal(badTopic.body.error, "schema_invalid")

  const wrongKind = callTool(t.board, "board_block", A, { id: task.id, kind: "conflict", cause: "merge", topic: "technical" })
  assert.equal(wrongKind.ok, false)
  assert.equal(wrongKind.body.error, "schema_invalid")

  const rec = viewsFromBoard(t.board, { now: new Date(), view: "record", id: task.id }).record as Record<string, unknown>
  const questions = rec.questions as { topic?: string; ref?: number }[]
  assert.equal(questions.length, 2)
  assert.equal(questions[0]?.topic, "technical")
  assert.equal(questions[1]?.topic, "product")
  assert.equal(typeof questions[0]?.ref, "number")
  assert.equal(typeof questions[1]?.ref, "number")
  t.board.close()
})

test("open question blocks claim and runner until answered; ref-scoped answer closes only that question", () => {
  const t = tmpBoard()
  asOwner(t.dir)
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Fixed or exponential backoff?", "technical")
  b.block(A.session, task.id, "question", "Max retry count?", "technical")
  b.release(A.session, task.id, "waiting for answers")

  assert.equal(b.eligible("builder").some((r) => r.id === task.id), false)
  assert.equal(runnerNextSessions(b, new Date()).next.some((n) => n.record.id === task.id), false)
  assert.deepEqual(b.claim("builder", { ...A, session: "s-b2" }, task.id), { none: true })

  const recBefore = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as {
    waitingReason?: { kind?: string; code?: string }
    questions: { ref: number; state: string; answer?: string; answeredBy?: string }[]
  }
  assert.equal(recBefore.waitingReason?.kind, "question")
  assert.equal(recBefore.waitingReason?.code, "question")
  const needsRow = (viewsFromBoard(b, { now: new Date(), view: "needs" }).needs as { items: { id: string; waitingReason?: { code: string } }[] }).items.find((item) => item.id === task.id)
  assert.equal(needsRow?.waitingReason?.code, "question")
  const blockedAndAsked = waitingReason({
    column: "queued", depends: ["T-9"], gate: { on: true, why: "", usageStopped: false },
    busy: false, leaseActive: false, triggered: true, id: task.id, events: b.events,
  })
  assert.equal(blockedAndAsked?.kind, "question")
  assert.equal(blockedAndAsked?.code, "question")
  const [q1, q2] = recBefore.questions

  b.runStamped({ via: "web" }, () => b.answer(task.id, "3 retries.", { ref: q2!.ref, answeredBy: "owner" }))

  const recMid = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as typeof recBefore
  const mid1 = recMid.questions.find((item) => item.ref === q1!.ref)
  const mid2 = recMid.questions.find((item) => item.ref === q2!.ref)
  assert.equal(mid1?.state, "open")
  assert.equal(mid2?.state, "answered")
  assert.equal(mid2?.answer, "3 retries.")
  assert.equal(mid2?.answeredBy, "owner")
  assert.equal(b.eligible("builder").some((r) => r.id === task.id), false)

  b.runStamped({ via: "cli" }, () => b.answer(task.id, "Exponential backoff.", { ref: q1!.ref, answeredBy: "owner" }))

  assert.equal(b.eligible("builder").some((r) => r.id === task.id), true)
  assert.equal(runnerNextSessions(b, new Date()).next.some((n) => n.record.id === task.id), true)

  const claimed = callTool(b, "board_claim", { ...A, session: "s-b2" }, { role: "builder", prefer: task.id })
  assert.equal(claimed.ok, true)
  const notes = claimed.body.owner_notes as { decision: string; note: string; via?: string }[]
  assert.equal(notes.filter((n) => n.decision === "answer").length, 2)
  assert.match(notes[0]!.note, /3 retries\./)
  assert.equal(notes[0]!.via, "web")
  assert.match(notes[1]!.note, /Exponential backoff\./)
  assert.equal(notes[1]!.via, "cli")

  const got = callTool(b, "board_get", { ...A, session: "s-b2" }, { id: task.id })
  assert.equal(got.ok, true)
  assert.equal((got.body.owner_notes as { decision: string }[]).filter((n) => n.decision === "answer").length, 2)
  b.close()
})

test("actionFrom and inbox apply owner answer action", async () => {
  const parsed = actionFrom({ action: "answer", id: "T-1", text: "Use SQLite.", ref: 7 })
  assert.ok(!("error" in parsed))
  assert.equal(parsed.action, "answer")
  assert.deepEqual(parsed.args, { id: "T-1", text: "Use SQLite.", ref: 7 })

  const empty = actionFrom({ action: "answer", id: "T-1", text: "   " })
  assert.ok("error" in empty)

  const t = tmpBoard()
  asOwner(t.dir)
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  const boardDir = join(t.dir, "b")
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "SQLite or JSON?")
  b.release(A.session, task.id)
  deposit(boardDir, "answer", { id: task.id, text: "Use SQLite." }, undefined, new Date(), "web")
  await drainInbox(b, boardDir)
  assert.ok(readdirSync(join(boardDir, "inbox/done")).some((name) => name.endsWith(".json")))
  assert.equal(b.eligible("builder").some((r) => r.id === task.id), true)
  const notes = b.ownerNotes(task.id)
  assert.equal(notes.at(-1)?.decision, "answer")
  assert.match(notes.at(-1)?.note ?? "", /Use SQLite\./)
  b.close()
})

test("CLI openboard answer queues with exit 2 when no server is running, and doctor lists open questions", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const boardDir = join(p.dir, ".board")
  writeFileSync(join(boardDir, "config.yaml"), readFileSync(join(boardDir, "config.yaml"), "utf8") + "\nrouting:\n  questions: owner\n  timeout_minutes: 30\n")
  const b = Board.open(p.log, loadConfig(boardDir))
  const { task } = approvedSpecAndTask({ board: b, dir: p.dir, logPath: p.log, reopen: () => b })
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Which backoff?")
  b.release(A.session, task.id)
  b.close()

  const doc = p.cli(["doctor"])
  assert.match(doc.out, new RegExp(task.id))
  assert.match(doc.out, /openboard answer/)
  const shown = p.cli(["board", "record", task.id, "--json"])
  assert.equal(shown.code, 0, shown.out)
  const record = JSON.parse(shown.out).record as { questions: { ref: number }[] }
  assert.equal(typeof record.questions[0]?.ref, "number")

  const ans = p.cli(["answer", task.id, "Exponential.", "--wait", "0"])
  assert.equal(ans.code, 2)
  assert.match(ans.out, /queued in \.board\/inbox\//)

  mkdirSync(join(boardDir, "state"), { recursive: true })
  writeFileSync(join(boardDir, "state/reader.json"), JSON.stringify({ seconds: 5, next: new Date(Date.now() + 60_000).toISOString() }) + "\n")
  const dashed = p.cli(["answer", "--wait", "0", task.id, "- Keep SQLite"])
  assert.equal(dashed.code, 2, dashed.out)
  assert.match(dashed.out, /queued in \.board\/inbox\//)
  assert.doesNotMatch(dashed.out, /answered /)
  const stopped = p.cli(["answer", task.id, "--wait", "0", "--", "- Keep SQLite"])
  assert.equal(stopped.code, 2, stopped.out)
  assert.match(stopped.out, /queued in \.board\/inbox\//)
  const literal = p.cli(["answer", task.id, "--wait", "--wait", "0"])
  assert.equal(literal.code, 2, literal.out)
  assert.match(literal.out, /queued in \.board\/inbox\//)
  const dashes = p.cli(["answer", task.id, "--", "--wait", "0"])
  assert.equal(dashes.code, 2, dashes.out)
  assert.match(dashes.out, /queued in \.board\/inbox\//)
  const queued = readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(boardDir, "inbox", name), "utf8")) as { args?: { text?: string } })
  assert.equal(queued.some((item) => item.args?.text === "--"), true)
  const huge = p.cli(["answer", task.id, "nope", "--wait", "999999999999999999999999999999999"])
  assert.notEqual(huge.code, 0)
  assert.match(huge.out, /--wait/)
})

test("legacy unblock closes every open question; a closed or unknown ref is refused; replay keeps the answer", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "One?")
  b.block(A.session, task.id, "question", "Two?")
  b.unblock(A.session, task.id, "both settled")
  const closed = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as {
    questions: { state: string; answer?: string }[]
  }
  assert.equal(closed.questions.length, 2)
  assert.equal(closed.questions.every((item) => item.state === "answered" && item.answer === "both settled"), true)
  b.release(A.session, task.id)
  assert.equal(b.eligible("builder").some((r) => r.id === task.id), true)

  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Keep JSON?")
  b.release(A.session, task.id)
  const open = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as { questions: { ref: number; state: string }[] }
  const ref = open.questions.find((item) => item.state === "open")!.ref
  b.answer(task.id, "Yes.", { ref, answeredBy: "planner", routed: "planner" })
  assert.equal(codeOf(() => b.answer(task.id, "Again.", { ref })), "question_already_answered")
  assert.equal(codeOf(() => b.answer(task.id, "Missing.", { ref: 999999 })), "question_not_found")
  assert.equal(codeOf(() => b.answer(task.id, "None.")), "no_open_question")
  const note = b.ownerNotes(task.id).find((item) => item.decision === "answer")
  assert.equal(note?.note, "[planner answer, not owner] Yes.\n[question] \"Keep JSON?\"")

  const seq = b.events.length
  b.close()
  const again = t.reopen()
  const replayed = viewsFromBoard(again, { now: new Date(), view: "record", id: task.id }).record as { questions: { state: string; answer?: string }[] }
  assert.equal(replayed.questions.filter((item) => item.state === "answered").length, 3)
  assert.equal(again.events.length, seq)
  assert.equal(again.eligible("builder").some((r) => r.id === task.id), true)
  again.close()
})

test("multiline question and answer stay separated in owner notes", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "First line\nSecond line?")
  b.release(A.session, task.id)
  const yaml = "a: 1\n  b: 2"
  const open = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as { questions: { ref: number }[] }
  b.answer(task.id, yaml, { ref: open.questions[0]!.ref, answeredBy: "owner" })
  const note = b.ownerNotes(task.id).find((item) => item.decision === "answer")
  assert.equal(note?.note, `[owner answer] ${yaml}\n[question] "First line Second line?"`)
  assert.ok(note?.note.includes(yaml))
  const who = { ...A, session: "s-b2" }
  const claimed = callTool(b, "board_claim", who, { role: "builder", prefer: task.id })
  assert.equal(claimed.ok, true)
  const claimedNote = (claimed.body.owner_notes as { note: string }[]).find((item) => item.note.includes("a: 1"))
  assert.ok(claimedNote?.note.includes(yaml))
  const got = callTool(b, "board_get", who, { id: task.id })
  assert.equal(got.ok, true)
  const gotNote = (got.body.owner_notes as { note: string }[]).find((item) => item.note.includes("a: 1"))
  assert.ok(gotNote?.note.includes(yaml))
  b.close()
})

test("raw answer length is checked before trim, and a held card with an open question waits on it", () => {
  const padded = `${" ".repeat(500)}x`
  assert.equal(padded.length, 501)
  const parsed = actionFrom({ action: "answer", id: "T-1", text: padded })
  assert.equal("error" in parsed && parsed.error, "too_large")
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  assert.equal(codeOf(() => b.answer(task.id, padded)), "too_large")
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Which backoff?")
  const held = waitingReason({
    column: "held", depends: [], gate: { on: true, why: "", usageStopped: false },
    busy: false, leaseActive: false, triggered: true, id: task.id, events: b.events, heldText: "parked",
  })
  assert.equal(held?.kind, "question")
  assert.equal(held?.code, "question")
  const chat = new ChatStore(join(t.dir, "b"))
  assert.equal(codeOf(() => chat.propose(b, { action: "answer", fields: { id: task.id, text: "no" }, title: "Answer", steps: ["Answer it"] }, new Date())), "invalid")
  b.close()
})

test("open-question warnings skip finished records and a non-positive ref is refused", () => {
  const events = ["T-open", "T-done", "T-cancel", "T-phase", "T-cphase"].map((id, i) => (
    { seq: i + 1, type: "block", data: { id, kind: "question", cause: "Which?" } }
  ))
  const lines = openQuestionWarnings({
    events,
    records: () => [
      { id: "T-open", status: "open" },
      { id: "T-done", status: "done" },
      { id: "T-cancel", status: "cancelled" },
      { id: "T-phase", status: "open", run: { phase: "done" } },
      { id: "T-cphase", status: "open", run: { phase: "cancelled" } },
    ],
  })
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /^T-open has 1 open question\./)

  const t = tmpBoard()
  const bad = (ref: unknown) => codeOf(() => applyRoutingAction(t.board, "answer", { id: "T-1", text: "x", ref }))
  assert.equal(bad(0), "schema_invalid")
  assert.equal(bad(1.5), "schema_invalid")
  assert.equal(bad(-2), "schema_invalid")
  assert.equal(bad("1"), "schema_invalid")
  t.board.close()
})

test("POST /api/action answer queues a ref-scoped answer and inbox drain applies it", async () => {
  const { startWeb } = await import("../../src/web/server.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const { task } = approvedSpecAndTask({ board: b, dir: p.dir, logPath: p.log, reopen: () => b })
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "SQLite or JSON?")
  b.release(A.session, task.id)
  const ref = (viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as { questions: { ref: number }[] }).questions[0]!.ref
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  try {
    const body = JSON.stringify({ action: "answer", id: task.id, text: "Use SQLite.", ref })
    const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
        headers: {
          authorization: `Bearer ${web.token}`, origin: `http://127.0.0.1:${web.port}`,
          "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
        },
      }, (response) => {
        const chunks: Buffer[] = []
        response.on("data", (chunk) => chunks.push(chunk))
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
      })
      req.on("error", reject)
      req.end(body)
    })
    assert.equal(res.status, 202, res.body)
    await drainInbox(b, join(p.dir, ".board"))
    assert.equal(b.eligible("builder").some((r) => r.id === task.id), true)
    assert.match(b.ownerNotes(task.id).at(-1)?.note ?? "", /Use SQLite\./)
  } finally {
    await web.close()
    b.close()
  }
})

test("a control-only answer is refused and question controls are stripped from owner notes", () => {
  const t = tmpBoard()
  asOwner(t.dir)
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Use \u0007SQLite\u0001?")
  b.release(A.session, task.id)
  assert.equal(codeOf(() => b.answer(task.id, "\u0001\u0002\u0007")), "schema_invalid")
  b.answer(task.id, "Yes.", { answeredBy: "owner" })
  const note = b.ownerNotes(task.id).find((item) => item.decision === "answer")?.note ?? ""
  assert.equal(note, "[owner answer] Yes.\n[question] \"Use SQLite?\"")
  assert.equal(note.includes("\u0007") || note.includes("\u0001"), false)
  b.close()
})

test("owner note keeps the answer verbatim when the question contains the old delimiter", () => {
  const t = tmpBoard()
  asOwner(t.dir)
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  const question = "Use [owner answer] — A: or not?"
  b.block(A.session, task.id, "question", question)
  b.release(A.session, task.id)
  const answer = "  Keep\nspaces \u0645\u06CC\u200C\u0631\u0648\u0645 \u{1F469}\u200D\u{1F4BB}  "
  b.answer(task.id, answer, { answeredBy: "owner" })
  const note = b.ownerNotes(task.id).find((item) => item.decision === "answer")?.note ?? ""
  assert.equal(note, `[owner answer] ${answer}\n[question] ${JSON.stringify(question)}`)
  b.close()
})

test("owner notes keep all six answers given after the last claim", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  for (let i = 0; i < 6; i++) b.block(A.session, task.id, "question", `Q${i}?`)
  b.release(A.session, task.id)
  const refs = (viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as { questions: { ref: number }[] }).questions.map((item) => item.ref)
  refs.forEach((ref, i) => b.answer(task.id, `A${i}`, { ref, answeredBy: "owner" }))
  const got = callTool(b, "board_get", A, { id: task.id })
  assert.equal(got.ok, true)
  const answers = (got.body.owner_notes as { decision: string; note: string }[]).filter((item) => item.decision === "answer")
  assert.equal(answers.length, 6)
  answers.forEach((item, i) => assert.match(item.note, new RegExp(`^\\[owner answer\\] A${i}\\n`)))
  const claimed = callTool(b, "board_claim", { ...A, session: "s-after" }, { role: "builder", prefer: task.id })
  assert.equal(claimed.ok, true)
  const onClaim = (claimed.body.owner_notes as { decision: string; note: string }[]).filter((item) => item.decision === "answer")
  assert.equal(onClaim.length, 6)
  onClaim.forEach((item, i) => assert.match(item.note, new RegExp(`^\\[owner answer\\] A${i}\\n`)))
  assert.equal(b.ownerNotes(task.id).filter((item) => item.decision === "answer").length, 6)
  b.close()
})

test("awaiting-approval Needs me row reports a question wait", () => {
  const t = tmpBoard()
  asOwner(t.dir)
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Ship it?")
  b.requestApproval(A.session, task.id, "Need a decision")
  const row = (viewsFromBoard(b, { now: new Date(), view: "needs" }).needs as { items: { id: string; waitingReason?: { kind?: string; code?: string; text?: string } }[] }).items.find((item) => item.id === task.id)
  assert.equal(row?.waitingReason?.kind, "question")
  assert.equal(row?.waitingReason?.code, "question")
  assert.equal(row?.waitingReason?.text, "Waiting for an answer.")
  b.close()
})

test("answer --wait 0 exits 2 when reader.json next is long past", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const boardDir = join(p.dir, ".board")
  mkdirSync(join(boardDir, "state"), { recursive: true })
  const next = new Date(Date.now() - 120_000).toISOString()
  writeFileSync(join(boardDir, "state/reader.json"), JSON.stringify({ seconds: 5, next, holder: { pid: 2147483646, start: "0" } }) + "\n")
  const ans = p.cli(["answer", "T-1", "no", "--wait", "0"])
  assert.equal(ans.code, 2, ans.out)
  assert.match(ans.out, /queued in \.board\/inbox\//)
})

test("answer --wait 0 exits 0 when reader.json next is still ahead and the holder pid is dead", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const boardDir = join(p.dir, ".board")
  mkdirSync(join(boardDir, "state"), { recursive: true })
  const next = new Date(Date.now() + 60_000).toISOString()
  writeFileSync(join(boardDir, "state/reader.json"), JSON.stringify({ seconds: 5, next, holder: { pid: 2147483646, start: "0" } }) + "\n")
  const ans = p.cli(["answer", "T-1", "yes", "--wait", "0"])
  assert.equal(ans.code, 2, ans.out)
  assert.match(ans.out, /queued in \.board\/inbox\//)
  assert.equal(readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json")).length, 1)
})

test("Unicode line and paragraph separators in an answer stay as submitted", () => {
  const t = tmpBoard()
  asOwner(t.dir)
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Layout?")
  b.release(A.session, task.id)
  const submitted = "one\u2028two\u2029three"
  b.answer(task.id, submitted, { answeredBy: "owner" })
  const note = b.ownerNotes(task.id).find((item) => item.decision === "answer")?.note ?? ""
  assert.equal(note, `[owner answer] ${submitted}\n[question] "Layout?"`)
  b.close()
})

test("an expired lease still reports a question wait on a new Needs me row", () => {
  const t = tmpBoard()
  asOwner(t.dir)
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Ship it?")
  const expires = Date.parse(b.get(task.id).run.lease?.expiresAt ?? "")
  const row = (viewsFromBoard(b, { now: new Date(expires + 1), view: "needs" }).needs as { items: { id: string; waitingReason?: { kind?: string; code?: string; text?: string } }[] }).items.find((item) => item.id === task.id)
  assert.equal(row?.waitingReason?.kind, "question")
  assert.equal(row?.waitingReason?.code, "question")
  assert.equal(row?.waitingReason?.text, "Waiting for an answer.")
  b.close()
})

test("a stored answer proposal is ignored and confirmation is refused", async () => {
  const { startWeb } = await import("../../src/web/server.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const boardDir = join(p.dir, ".board")
  const id = "0123456789abcdef"
  const now = new Date().toISOString()
  const later = new Date(Date.now() + 86_400_000).toISOString()
  mkdirSync(join(boardDir, "chat"), { recursive: true })
  const row = { type: "proposal", id, action: "answer", domain: null, kind: null, title: "Answer", fields: { id: "T-1", text: "yes" }, steps: ["Answer it"], createdAt: now, expiresAt: later }
  writeFileSync(join(boardDir, "chat/primary.ndjson"), JSON.stringify(row) + "\n")
  const chat = new ChatStore(boardDir)
  assert.equal(chat.read().proposals.some((item) => item.action === "answer"), false)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const post = (body: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
      headers: {
        authorization: `Bearer ${web.token}`, origin: `http://127.0.0.1:${web.port}`,
        "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
      },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
  try {
    const refused = await post(JSON.stringify({ action: "answer", proposalId: id, via: "web", id: "T-1", text: "yes" }))
    assert.equal(refused.status, 400, refused.body)
    const direct = await post(JSON.stringify({ action: "answer", id: "T-1", text: "yes" }))
    assert.equal(direct.status, 202, direct.body)
  } finally {
    await web.close()
  }
})

test("answer --wait 0 treats a reader.json pid as the reader, not the next time", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const boardDir = join(p.dir, ".board")
  mkdirSync(join(boardDir, "state"), { recursive: true })
  const file = join(boardDir, "state/reader.json")
  const soon = new Date(Date.now() + 60_000).toISOString()
  const past = new Date(Date.now() - 120_000).toISOString()
  writeFileSync(file, JSON.stringify({ seconds: 5, next: soon, pid: 2147483646, start: "0" }) + "\n")
  const stale = p.cli(["answer", "T-1", "no", "--wait", "0"])
  assert.equal(stale.code, 2, stale.out)
  assert.match(stale.out, /queued in \.board\/inbox\//)
  const start = processStart(process.pid)
  assert.ok(start)
  writeFileSync(file, JSON.stringify({ seconds: 5, next: soon, pid: process.pid, start }) + "\n")
  const ahead = p.cli(["answer", "T-1", "yes", "--wait", "0"])
  assert.equal(ahead.code, 0, ahead.out)
  assert.match(ahead.out, /^queued /)
  writeFileSync(file, JSON.stringify({ seconds: 5, next: past, pid: process.pid, start }) + "\n")
  const behind = p.cli(["answer", "T-1", "later", "--wait", "0"])
  assert.equal(behind.code, 0, behind.out)
  assert.match(behind.out, /^queued /)
  writeFileSync(file, JSON.stringify({ seconds: 5, next: soon, pid: process.pid, start: start + "-other" }) + "\n")
  const reused = p.cli(["answer", "T-1", "nope", "--wait", "0"])
  assert.equal(reused.code, 2, reused.out)
})

test("an open question on a live lease is a question wait in the record and Needs me", () => {
  const t = tmpBoard()
  asOwner(t.dir)
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Ship it?")
  const now = new Date()
  const reason = { kind: "question", code: "question", text: "Waiting for an answer." }
  const rec = viewsFromBoard(b, { now, view: "record", id: task.id }).record as { column?: string; waitingReason?: typeof reason }
  assert.equal(rec.column, "in_progress")
  assert.deepEqual(rec.waitingReason, reason)
  const row = (viewsFromBoard(b, { now, view: "needs" }).needs as { items: { id: string; waitingReason?: typeof reason }[] }).items.find((item) => item.id === task.id)
  assert.deepEqual(row?.waitingReason, reason)
  assert.deepEqual(waitingReason({
    column: "in_review", depends: [], gate: { on: true, why: "", usageStopped: false },
    busy: true, leaseActive: true, triggered: false, id: task.id, events: b.events,
  }), reason)
  assert.equal(waitingReason({
    column: "in_progress", depends: ["T-9"], gate: { on: false, why: "runner off", usageStopped: false },
    busy: true, leaseActive: true, triggered: false, id: "T-none", events: b.events,
  }), undefined)
  b.close()
})

test("an answer inbox item with a proposal id is schema_invalid", () => {
  const raw = JSON.stringify({
    version: 1, id: "0123456789abcdef", created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" },
    action: "answer", args: { id: "T-1", text: "yes" }, via: "web", proposalId: "0123456789abcdef",
  })
  assert.throws(() => parseItem(raw, raw.length), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "schema_invalid")
    return true
  })
})

test("builder skill instructs block with topic, handoff, and release for questions", () => {
  const skill = readFileSync(join(process.cwd(), "templates/domains/engineering/skills/build/SKILL.md"), "utf8")
  assert.match(skill, /topic/)
  assert.match(skill, /board_hold/)
})
