process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, B, PASS, approvedSpecAndTask, tmpBoard, tmpProject } from "../helpers.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { EventLog } from "../../src/events.ts"
import { deposit, drainInbox } from "../../src/inbox.ts"
import { waitingReason } from "../../src/observe/wait.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { TOOLS, runTool } from "../../src/tools.ts"

const gate = { on: true, why: "", usageStopped: false }

test("an answer receipt stays at the phase from answer time after a later claim", async () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  const boardDir = join(t.dir, "b")
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "SQLite or JSON?")
  b.release(A.session, task.id)
  deposit(boardDir, "answer", { id: task.id, text: "Use SQLite." })
  await drainInbox(b, boardDir)
  const applied = b.events.find((event) => event.type === "inbox_applied" && event.data.action === "answer")
  assert.ok(applied)
  const result = applied.data.result as { run?: { phase?: string } }
  const phase = result.run?.phase
  assert.equal(phase, "queued")
  const claimed = b.claim("builder", { ...A, session: "s-after" }, task.id)
  assert.ok("record" in claimed)
  assert.equal(b.get(task.id).run.phase, "leased")
  assert.equal((applied.data.result as { run?: { phase?: string } }).run?.phase, phase)
  b.close()
  const verified = EventLog.verify(t.logPath)
  assert.equal(verified.ok, true)
})

test("answer --wait 0 exits 2 when reader.json is malformed or has no pid and no next", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const boardDir = join(p.dir, ".board")
  const file = join(boardDir, "state/reader.json")
  mkdirSync(join(boardDir, "state"), { recursive: true })
  const queued = () => readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json"))
  writeFileSync(file, "{not json\n")
  const broken = p.cli(["answer", "T-1", "no", "--wait", "0"])
  assert.equal(broken.code, 2, broken.out)
  assert.match(broken.out, /queued in \.board\/inbox\//)
  assert.equal(queued().length, 1)
  writeFileSync(file, "{\"seconds\":5}\n")
  const bare = p.cli(["answer", "T-1", "still", "--wait", "0"])
  assert.equal(bare.code, 2, bare.out)
  assert.match(bare.out, /queued in \.board\/inbox\//)
  assert.equal(queued().length, 2)
})

test("a failed card with an open question waits on that question in the record view", () => {
  const t = tmpBoard()
  const step = t.board.config.workflows["coding-task"]!.flow.find((entry) => "step" in entry && entry.step === "reviewer.verify")
  if (step && "step" in step) step.on_exhausted = "fail"
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  for (let i = 1; i <= 2; i++) {
    b.claim("builder", { ...A, session: `b${i}` }, task.id)
    b.submit(`b${i}`, task.id, { evidence: PASS })
    b.claim("reviewer", { ...B, session: `r${i}` }, task.id)
    b.verify(`r${i}`, task.id, { verdict: "reject", reason: "no" })
  }
  b.claim("builder", { ...A, session: "b3" }, task.id)
  b.submit("b3", task.id, { evidence: PASS })
  b.claim("reviewer", { ...B, session: "r3" }, task.id)
  b.block("r3", task.id, "question", "Ship it?")
  b.verify("r3", task.id, { verdict: "reject", reason: "no" })
  assert.equal(b.get(task.id).run.phase, "failed")
  const reason = { kind: "question", code: "question", text: "Waiting for an answer." }
  const rec = viewsFromBoard(b, { now: new Date(), view: "record", id: task.id }).record as { column?: string; waitingReason?: typeof reason }
  assert.equal(rec.column, "failed")
  assert.deepEqual(rec.waitingReason, reason)
  assert.equal(waitingReason({
    column: "failed", depends: [], gate, busy: false, leaseActive: false, triggered: false, id: task.id, events: b.events,
  })?.kind, "question")
  assert.equal(waitingReason({
    column: "failed", depends: ["T-9"], gate, busy: true, leaseActive: false, triggered: false, id: "T-none", events: b.events,
  }), undefined)
  b.close()
})

test("owner notes keep the submitted answer line breaks", () => {
  const t = tmpBoard()
  writeFileSync(join(t.dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Layout?")
  b.release(A.session, task.id)
  const submitted = "keep\r\ncrlf\rcr\u0085next\u2028line\u2029para\tok\u0007x\u000bvt\u001b[31mred\u001b[0m"
  const kept = "keep\r\ncrlf\rcr\u0085next\u2028line\u2029para\tokxvtred"
  b.answer(task.id, submitted, { answeredBy: "owner" })
  const note = b.ownerNotes(task.id).find((item) => item.decision === "answer")?.note ?? ""
  assert.equal(note, `[owner answer] ${kept}\n[question] "Layout?"`)
  const def = TOOLS.find((tool) => tool.name === "board_get")
  assert.ok(def)
  const got = JSON.parse(runTool(def, b, A, { id: task.id }).text) as { owner_notes: { decision: string; note: string }[] }
  const delivered = got.owner_notes.find((item) => item.decision === "answer")?.note ?? ""
  assert.equal(delivered, `[owner answer] ${kept}\n[question] "Layout?"`)
  assert.ok(delivered.includes(kept))
  b.close()
})

test("overrule sendBack moves a queued review card back to the step that asked", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  writeFileSync(join(boardDir, "config.yaml"), readFileSync(join(boardDir, "config.yaml"), "utf8") + "\nrouting:\n  questions: planner_first\n  timeout_minutes: 30\n")
  const { task } = approvedSpecAndTask(t)
  const b = t.board
  b.claim("builder", A, task.id)
  b.block(A.session, task.id, "question", "Which parser?", "technical")
  const ref = b.events.find((event) => event.type === "block" && event.data.cause === "Which parser?")!.seq
  b.release(A.session, task.id)
  plannerAnswerQuestion(b, boardDir, task.id, ref, "The stdlib.", { session: "s-plan", model: "anthropic/claude", agent: "planner" })
  b.claim("builder", A, task.id)
  b.submit(A.session, task.id, { summary: "done", evidence: PASS, files_changed: ["src/a.ts"] })
  assert.equal(b.get(task.id).run.pos, 1)
  assert.equal(b.get(task.id).run.phase, "queued")
  const sent = b.overrule({ id: task.id, ref, text: "Use the other parser.", sendBack: true })
  assert.equal(sent.sentBack, true)
  assert.equal(b.get(task.id).run.pos, 0)
  assert.equal(b.get(task.id).run.phase, "queued")
  const claimed = b.claim("builder", { ...A, session: "s-again" }, task.id)
  assert.equal("record" in claimed, true)
  assert.match(b.ownerNotes(task.id).map((item) => item.note).join("\n"), /Use the other parser\./)
  b.close()
})
