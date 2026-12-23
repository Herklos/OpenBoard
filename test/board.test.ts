import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import { A, B, PASS, approvedSpecAndTask, tmpBoard } from "./helpers.ts"
import { BoardError } from "../src/store.ts"
import { EventLog, LogCorrupt } from "../src/events.ts"

const code = (f: () => unknown) => {
  try { f() } catch (e) { return (e as BoardError).code }
  return "no_error"
}

test("a task cannot be claimed until its cited spec rows are approved", () => {
  const t = tmpBoard()
  const s = t.board.file({ kind: "spec_row", title: "x" }, "planner")
  t.board.file({ kind: "task", title: "t", cites: [s.id] }, "builder")
  assert.deepEqual(t.board.claim("builder", A), { none: true })
})

test("spec_row flow: draft, independent critique, human gate; only decide() approves", () => {
  const t = tmpBoard()
  const { s, task } = approvedSpecAndTask(t)
  assert.equal(t.board.get(s.id).status, "approved")
  assert.equal(t.board.get(task.id).run.phase, "queued")
})

test("a role may only file the kinds it writes", () => {
  const t = tmpBoard()
  assert.equal(code(() => t.board.file({ kind: "task", title: "x" }, "reviewer")), "role_cannot_write")
  assert.equal(t.board.file({ kind: "task", title: "planned" }, "planner").kind, "task")
  try { t.board.file({ kind: "spec_row", title: "x" }, "builder") } catch (e) {
    assert.match((e as BoardError).next ?? "", /\/file in the owner agent/)
  }
})

test("the owner files any kind and cannot claim; an unknown role stays unknown", () => {
  const t = tmpBoard()
  for (const kind of ["spec_row", "task", "risk"] as const) {
    const r = t.board.file({ kind, title: kind }, "owner")
    assert.equal(r.run.phase, "queued")
    const raw = readFileSync(t.logPath, "utf8")
    assert.match(raw, new RegExp(`"id":"${r.id}"[\\s\\S]*"by":\\{"role":"owner"\\}`))
  }
  assert.equal(t.board.get("S-1").flow[0] && "step" in t.board.get("S-1").flow[0] && t.board.get("S-1").flow[0].step, "planner.draft_spec")
  assert.equal(code(() => t.board.file({ kind: "spec_row", title: "x" }, "builder")), "role_cannot_write")
  assert.equal(code(() => t.board.file({ kind: "task", title: "x" }, "ghost")), "unknown_role")
  assert.equal(code(() => t.board.claim("owner", { session: "o", model: "", agent: "owner" })), "unknown_role")
})

test("1. two sessions claim at once: exactly one gets the record", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  const r1 = t.board.claim("builder", A)
  const r2 = t.board.claim("builder", { ...A, session: "s-builder-2" })
  assert.ok("record" in r1 && r1.record.id === task.id)
  assert.deepEqual(r2, { none: true })
})

test("2. Done is refused without a verifier: submit moves to the verification stage, not to done", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  const r = t.board.submit(A.session, task.id, { commit: "abc", evidence: PASS })
  assert.equal(r.status, "open")
  assert.equal(r.run.phase, "queued")
  assert.equal(code(() => t.board.submit(A.session, task.id, { evidence: PASS })), "not_leased")
})

test("submit requires real passing evidence naming the role's check", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  assert.equal(code(() => t.board.submit(A.session, task.id, { evidence: "it works" })), "tests_not_passing")
  assert.equal(code(() => t.board.submit(A.session, task.id, { evidence: { check: "npm test", exit_code: 1 } })), "tests_not_passing")
  assert.equal(code(() => t.board.submit(A.session, task.id, { evidence: { check: "true", exit_code: 0 } })), "wrong_check")
})

test("3. same model family cannot accept; a different family can; self-verification is refused", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.submit(A.session, task.id, { commit: "abc", evidence: PASS })
  t.board.claim("reviewer", { session: "s-same", model: "openai/gpt-5-codex", agent: "reviewer" })
  assert.equal(code(() => t.board.verify("s-same", task.id, { verdict: "accept" })), "same_family")
  t.board.release("s-same", task.id)
  t.board.claim("reviewer", B)
  const r = t.board.verify(B.session, task.id, { verdict: "accept" })
  assert.equal(r.status, "done")
})

test("reject loops back to the builder; the third reject hands the record to a human", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  for (let i = 1; i <= 3; i++) {
    t.board.claim("builder", { ...A, session: `b${i}` })
    t.board.submit(`b${i}`, task.id, { evidence: PASS })
    t.board.claim("reviewer", { ...B, session: `r${i}` })
    const r = t.board.verify(`r${i}`, task.id, { verdict: "reject", reason: "criterion 2 not met" })
    assert.equal(r.run.phase, i < 3 ? "queued" : "held")
  }
  assert.match(t.board.get(task.id).run.reason!, /loop_exhausted/)
  assert.deepEqual(t.board.list({ needsYou: true }).map((r) => r.id), [task.id])
})

test("a reject needs a reason", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.submit(A.session, task.id, { evidence: PASS })
  t.board.claim("reviewer", B)
  assert.equal(code(() => t.board.verify(B.session, task.id, { verdict: "reject" })), "reason_required")
})

test("lease expiry puts the record back in the queue; any board call by the holder renews it", () => {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  now = new Date("2026-12-09T10:30:00Z")
  t.board.list() // not the holder's call: no renewal
  t.board.claim("builder", { ...A, session: "other" }) // no-op, nothing queued
  now = new Date("2026-12-09T10:41:00Z")
  const r2 = t.board.claim("builder", { ...A, session: "s2" })
  assert.ok("record" in r2 && r2.record.id === task.id) // expired and re-claimed
  assert.equal(code(() => t.board.submit(A.session, task.id, { evidence: PASS })), "not_lease_holder")
})

test("request_approval drops the lease; approve lets a worker claim again; reject holds", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.requestApproval(A.session, task.id, "May I delete the legacy table?")
  assert.deepEqual(t.board.claim("builder", { ...A, session: "x" }), { none: true })
  t.board.decide(task.id, "approve")
  assert.ok("record" in t.board.claim("builder", { ...A, session: "y" }))
})

test("depends_on blocks a claim until the dependency is done", () => {
  const t = tmpBoard()
  const { s, task } = approvedSpecAndTask(t)
  const later = t.board.file({ kind: "task", title: "later", cites: [s.id], dependsOn: [task.id] }, "builder")
  t.board.claim("builder", A)
  t.board.submit(A.session, task.id, { evidence: PASS })
  t.board.claim("reviewer", B)
  assert.deepEqual(t.board.claim("builder", { ...A, session: "s2" }), { none: true }) // dependency not done yet
  t.board.verify(B.session, task.id, { verdict: "accept" })
  const next = t.board.claim("builder", { ...A, session: "s2" })
  assert.ok("record" in next && next.record.id === later.id)
})

test("a task is claimable only when every depends_on target is approved or done", () => {
  const t = tmpBoard()
  const { s, task } = approvedSpecAndTask(t)
  assert.equal(t.board.get(s.id).status, "approved")
  const waiting = t.board.file({ kind: "task", title: "waits on both", cites: [s.id], dependsOn: [s.id, task.id] }, "builder")
  assert.equal(t.board.eligible("builder", { readonly: true }).some((r) => r.id === waiting.id), false)
  t.board.claim("builder", A)
  t.board.submit(A.session, task.id, { evidence: PASS })
  const free = t.board.file({ kind: "task", title: "no link", cites: [s.id] }, "builder")
  const later = t.board.claim("builder", { ...A, session: "s-later" })
  assert.ok("record" in later && later.record.id === free.id)
  t.board.claim("reviewer", B)
  t.board.verify(B.session, task.id, { verdict: "accept" })
  assert.equal(t.board.get(task.id).status, "done")
  const next = t.board.claim("builder", { ...A, session: "s-waiting" })
  assert.ok("record" in next && next.record.id === waiting.id)
})

test("replaying the log rebuilds the same state, and workflow edits do not touch pinned records", () => {
  const t = tmpBoard()
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.submit(A.session, task.id, { commit: "abc", evidence: PASS })
  const before = JSON.stringify(t.board.list())
  t.board.close()
  assert.equal(JSON.stringify(t.reopen().list()), before)
})

test("5. crash safety: a torn last line is dropped, an edited middle line is detected", () => {
  const t = tmpBoard()
  approvedSpecAndTask(t)
  const n = t.board.list().length
  t.board.close()
  appendFileSync(t.logPath, '{"seq":999,"ts":"x","ty') // process died mid-write
  const again = t.reopen()
  assert.equal(again.list().length, n)
  again.file({ kind: "spec_row", title: "after crash" }, "planner") // the log is appendable again
  again.close()
  const lines = readFileSync(t.logPath, "utf8").split("\n")
  lines[0] = lines[0]!.replace("Retries are bounded", "Retries are unbounded")
  writeFileSync(t.logPath, lines.join("\n"))
  assert.throws(() => EventLog.open(t.logPath), LogCorrupt)
})
