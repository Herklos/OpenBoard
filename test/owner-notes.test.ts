import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { A, B, PASS, approvedSpecAndTask, tmpBoard } from "./helpers.ts"
import { snapshotSum } from "../src/store.ts"
import { canonical } from "../src/events.ts"
import { deposit, drainInbox, pendingHash } from "../src/inbox.ts"
import { sanitizeProviderText } from "../src/cause.ts"
import { OWNER_TOOLS, TOOLS, runTool } from "../src/tools.ts"

const tool = (name: string) => [...TOOLS, ...OWNER_TOOLS].find((item) => item.name === name)!
const call = (t: ReturnType<typeof tmpBoard>, name: string, who: { session: string; model: string; agent?: string }, input: Record<string, unknown> = {}) => {
  const result = runTool(tool(name), t.board, who, input)
  return { ok: result.ok, body: JSON.parse(result.text) }
}
const planner = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }
const builder = { session: "b", model: "openai/gpt-6.2-sol", agent: "builder" }
const reviewer = { session: "r", model: "anthropic/claude-opus-5-5", agent: "reviewer" }

function specAtGate(t: ReturnType<typeof tmpBoard>) {
  const spec = t.board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  t.board.claim("planner", planner)
  t.board.submit(planner.session, spec.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-crit", spec.id, { verdict: "accept" })
  return spec
}

test("a CLI requeue note is on the reviewer's claim, not only the next builder claim", async () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.requestApproval(A.session, task.id, "stuck")
  const boardDir = join(t.dir, "b")
  deposit(boardDir, "requeue", { id: task.id, note: "look at the index" })
  await drainInbox(t.board, boardDir)
  t.board.claim("builder", { ...A, session: "b2" })
  t.board.submit("b2", task.id, { evidence: PASS })
  const claimed = call(t, "board_claim", reviewer)
  assert.equal(claimed.body.you_are_verifying, true)
  assert.deepEqual(claimed.body.owner_notes, [
    { at: claimed.body.owner_notes[0].at, via: "cli", decision: "requeue", note: "look at the index" },
  ])
  t.board.close()
})

test("approve and reject notes are on board_get and the next claim", () => {
  const t = tmpBoard()
  const spec = specAtGate(t)
  t.board.runStamped({ via: "owner_agent" }, () => t.board.decide(spec.id, "approve", "no Minors"))
  const approved = t.board.events.filter((event) => event.type === "advanced" && event.data.id === spec.id && event.data.note === "no Minors")
  assert.equal(approved.length, 1)
  const split = call(t, "board_claim", { ...planner, session: "split" })
  assert.equal(split.body.owner_notes.at(-1).decision, "approve")
  assert.equal(split.body.owner_notes.at(-1).note, "no Minors")
  assert.equal(split.body.owner_notes.at(-1).via, "owner_agent")
  const filed = t.board.file({ kind: "task", title: "Bound retries", cites: [spec.id] }, "planner")
  t.board.submit("split", spec.id, { summary: "tasks" })
  t.board.claim("builder", builder)
  t.board.requestApproval(builder.session, filed.id, "check")
  t.board.runStamped({ via: "form" }, () => t.board.decide(filed.id, "reject", "not this scope"))
  const got = call(t, "board_get", builder, { id: filed.id })
  assert.deepEqual(got.body.owner_notes, [
    { at: got.body.owner_notes[0].at, via: "form", decision: "reject", note: "not this scope" },
  ])
  assert.deepEqual(got.body.review_notes, [])
  t.board.close()
})

test("owner_notes keeps the last five, keeps a decision note up to 2000 characters, and strips control text", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  for (let i = 1; i <= 6; i++) {
    t.board.claim("builder", { ...A, session: `b${i}` })
    t.board.requestApproval(`b${i}`, task.id, "q")
    const long = `ok\u0001 Bearer secret ${"keep this note. ".repeat(40)}`
    const note = i === 6 ? long : `n${i}`
    t.board.decide(task.id, "approve", note)
  }
  const notes = t.board.ownerNotes(task.id)
  assert.deepEqual(notes.map((item) => item.decision), ["approve", "approve", "approve", "approve", "approve"])
  assert.deepEqual(notes.slice(0, 4).map((item) => item.note), ["n2", "n3", "n4", "n5"])
  const long = `ok\u0001 Bearer secret ${"keep this note. ".repeat(40)}`
  assert.equal(notes[4]!.note, sanitizeProviderText(long, 2000))
  assert.ok(notes[4]!.note.length > 500)
  assert.equal(notes[4]!.note.includes("\u0001"), false)
  assert.match(notes[4]!.note, /Bearer \[redacted\]/)
  const stored = [...t.board.events].reverse().find((event) => event.data.note)
  assert.equal(String(stored?.data.note), sanitizeProviderText(long, 2000))
  t.board.close()
})

test("a format 4 snapshot without via matches a journal that has a CLI requeue", async () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.requestApproval(A.session, task.id, "stuck")
  const boardDir = join(t.dir, "b")
  deposit(boardDir, "requeue", { id: task.id, note: "look at the index" })
  await drainInbox(t.board, boardDir)
  const requeued = t.board.events.filter((event) => event.type === "requeued" && event.data.id === task.id)
  assert.equal(requeued.length, 1)
  assert.equal(requeued[0]!.data.via, "cli")
  const live = t.board.ownerNotes(task.id)
  const snap = t.board.snapshotState()
  for (const history of Object.values(snap.state.history)) {
    for (const entry of history.entries) {
      assert.equal(Object.hasOwn(entry, "via"), false)
      assert.equal(Object.hasOwn(entry, "note"), false)
    }
  }
  const path = join(t.dir, "state/snapshot.json")
  mkdirSync(join(t.dir, "state"), { recursive: true })
  writeFileSync(path, canonical({ format: 4, seq: snap.seq, hash: snap.hash, sum: snapshotSum(snap.state), state: snap.state }) + "\n")
  t.board.close()
  const fromSnapshot = t.reopen()
  assert.equal(fromSnapshot.matchesSnapshot(path), true)
  assert.deepEqual(fromSnapshot.ownerNotes(task.id), live)
  fromSnapshot.close()
  rmSync(path)
  const replayed = t.reopen()
  assert.equal(replayed.fromSnapshot, 0)
  assert.deepEqual(replayed.ownerNotes(task.id), live)
  replayed.close()
})

test("pendingHash of the same card is unchanged by an approve note", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const ask = (session: string) => {
    t.board.claim("builder", { ...A, session })
    t.board.requestApproval(session, task.id, "check")
    return pendingHash(t.board.get(task.id))
  }
  const without = ask("b1")
  t.board.decide(task.id, "approve")
  const beforeNote = ask("b2")
  assert.equal(beforeNote, without)
  t.board.decide(task.id, "approve", "no Minors")
  assert.equal(t.board.ownerNotes(task.id).at(-1)?.note, "no Minors")
  const afterNote = ask("b3")
  assert.equal(afterNote, without)
  t.board.close()
})

test("a work role cannot write an owner note through submit, verify, file or link", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const before = t.board.ownerNotes(task.id)
  call(t, "board_file", builder, { kind: "task", title: "side", note: "inject", cites: [task.id] })
  t.board.claim("builder", builder)
  call(t, "board_submit", builder, { id: task.id, evidence: PASS, summary: "done", note: "inject" })
  call(t, "board_link", builder, { id: task.id, type: "related_to", target: task.id, note: "inject" })
  t.board.claim("reviewer", reviewer)
  call(t, "board_verify", reviewer, { id: task.id, verdict: "reject", reason: "the bar", note: "inject" })
  assert.deepEqual(t.board.ownerNotes(task.id), before)
  const got = call(t, "board_get", reviewer, { id: task.id })
  assert.deepEqual(got.body.owner_notes, before)
  t.board.close()
})

function rejectReview(t: ReturnType<typeof tmpBoard>, id: string, reason: string) {
  t.board.claim("builder", A)
  t.board.submit(A.session, id, { evidence: PASS })
  t.board.claim("reviewer", B)
  t.board.verify(B.session, id, { verdict: "reject", reason })
}

test("the builder claim and board_get show both review rejections in order", () => {
  let time = Date.parse("2026-01-01T00:00:00Z")
  const t = tmpBoard(() => new Date(time))
  const { task } = approvedSpecAndTask(t)
  rejectReview(t, task.id, "cover the empty input")
  time += 1000
  rejectReview(t, task.id, "check the retry limit")

  const claimed = call(t, "board_claim", builder)
  assert.equal(claimed.body.id, task.id)
  assert.deepEqual(claimed.body.review_notes, [
    { at: "2026-01-01T00:00:00.000Z", loop: 1, role: "reviewer", reason: "cover the empty input" },
    { at: "2026-01-01T00:00:01.000Z", loop: 2, role: "reviewer", reason: "check the retry limit" },
  ])
  assert.deepEqual(claimed.body.owner_notes, [])
  t.board.close()
  const reopened = t.reopen()
  const got = call({ ...t, board: reopened }, "board_get", builder, { id: task.id })
  assert.deepEqual(got.body.review_notes, claimed.body.review_notes)
  reopened.close()
})

test("loop exhaustion stays in Needs me and is the last review note", () => {
  const at = "2026-01-01T00:00:00.000Z"
  const t = tmpBoard(() => new Date(at))
  const { task } = approvedSpecAndTask(t)
  for (let i = 1; i <= 3; i++) rejectReview(t, task.id, `clause ${i}`)

  const needsMe = call(t, "board_list", builder, { needs_you: true }).body
  const parked = needsMe.find((record: { id: string }) => record.id === task.id)
  assert.equal(parked?.phase, "held")
  assert.equal(parked.reason, "loop_exhausted: clause 3")
  const got = call(t, "board_get", builder, { id: task.id })
  assert.deepEqual(got.body.review_notes, [
    { at, loop: 1, role: "reviewer", reason: "clause 1" },
    { at, loop: 2, role: "reviewer", reason: "clause 2" },
    { at, loop: 3, role: "reviewer", reason: "loop_exhausted: clause 3" },
  ])
  t.board.close()
})

test("review_notes keeps the last five and sanitizes and caps reason text", () => {
  const t = tmpBoard()
  const step = t.board.config.workflows["coding-task"]!.flow.find((entry) => "step" in entry && entry.step === "reviewer.verify")
  assert.ok(step && "step" in step)
  step.max_loops = 7
  const { task } = approvedSpecAndTask(t)
  const long = `ok\u0001 Bearer secret ${"check this clause. ".repeat(40)}`
  for (let loop = 1; loop <= 6; loop++) {
    rejectReview(t, task.id, loop === 6 ? long : `clause ${loop}`)
  }

  const notes = call(t, "board_get", builder, { id: task.id }).body.review_notes
  assert.deepEqual(notes.map((note: { loop: number }) => note.loop), [2, 3, 4, 5, 6])
  assert.deepEqual(notes.slice(0, 4).map((note: { reason: string }) => note.reason), [
    "clause 2", "clause 3", "clause 4", "clause 5",
  ])
  assert.equal(notes[4].reason, sanitizeProviderText(long, 500))
  assert.equal(notes[4].reason.length, 500)
  assert.equal(notes[4].reason.includes("\u0001"), false)
  assert.match(notes[4].reason, /Bearer \[redacted\]/)
  t.board.close()
})
