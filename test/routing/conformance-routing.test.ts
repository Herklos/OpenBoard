process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { A, PASS, ROOT, approvedSpecAndTask, readyTask, tmpBoard } from "../helpers.ts"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import { syncRoutingQuestions } from "../../src/routing/runner.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { settledView } from "../../src/routing/settled.ts"
import { snapshotOf } from "../../src/projections.ts"

const PLANNER = { session: "s-plan", model: "anthropic/claude", agent: "planner" }

function routing(dir: string, questions: "owner" | "planner_first") {
  writeFileSync(join(dir, "config.yaml"), readFileSync(join(dir, "config.yaml"), "utf8") + `\nrouting:\n  questions: ${questions}\n  timeout_minutes: 30\n`)
}

function ask(board: Board, id: string, cause: string, topic?: string) {
  board.claim("builder", A, id)
  board.block(A.session, id, "question", cause, topic)
  const ref = foldQuestions(board.events, id).find((item) => item.question === cause)!.ref
  board.release(A.session, id)
  return ref
}

test("each escalation rule, owner mode, and overrule sendBack", () => {
  const now = new Date("2026-12-19T12:00:00.000Z")
  const product = tmpBoard(() => now)
  const productDir = join(product.dir, "b")
  routing(productDir, "planner_first")
  const pid = readyTask(product, "Product")
  ask(product.board, pid, "Ship it?", "product")
  syncRoutingQuestions(product.board, productDir, now)
  assert.equal(foldQuestions(product.board.events, pid)[0]?.escalated?.rule, "tagged_product")

  const kept = tmpBoard(() => now)
  const keptDir = join(kept.dir, "b")
  routing(keptDir, "planner_first")
  kept.board.config.approvals = { ...kept.board.config.approvals, keep: [{ kind: "task", field: "risk", equals: "high" }] }
  const kid = readyTask(kept, "Kept", { risk: "high" })
  ask(kept.board, kid, "How?", "technical")
  syncRoutingQuestions(kept.board, keptDir, now)
  assert.equal(foldQuestions(kept.board.events, kid)[0]?.escalated?.rule, "keep_rule")

  const cited = tmpBoard(() => now)
  const citedDir = join(cited.dir, "b")
  routing(citedDir, "planner_first")
  cited.board.config.approvals = { ...cited.board.config.approvals, keep: [{ kind: "decision", field: "impact", equals: "architecture" }] }
  const decision = cited.board.file({ kind: "decision", title: "Keep the boundary", fields: { impact: "architecture" } }, "planner")
  const cid = readyTask(cited, "Cites")
  ask(cited.board, cid, "Follow it?", "technical")
  cited.board.link(cid, { type: "depends_on", target: decision.id }, "owner")
  syncRoutingQuestions(cited.board, citedDir, now)
  assert.equal(foldQuestions(cited.board.events, cid)[0]?.escalated?.rule, "keep_rule")

  const named = tmpBoard(() => now)
  const namedDir = join(named.dir, "b")
  routing(namedDir, "planner_first")
  const nid = readyTask(named, "Named")
  ask(named.board, nid, "Does OB7 still apply?", "technical")
  syncRoutingQuestions(named.board, namedDir, now)
  assert.equal(foldQuestions(named.board.events, nid)[0]?.escalated?.rule, "rule_cited")

  const timed = tmpBoard(() => now)
  const timedDir = join(timed.dir, "b")
  routing(timedDir, "planner_first")
  const tid = readyTask(timed, "Timed")
  ask(timed.board, tid, "Still?", "technical")
  syncRoutingQuestions(timed.board, timedDir, new Date(now.getTime() + 30 * 60_000))
  assert.equal(foldQuestions(timed.board.events, tid)[0]?.escalated?.rule, "timeout")

  const failed = tmpBoard(() => now)
  const failedDir = join(failed.dir, "b")
  routing(failedDir, "planner_first")
  const fid = readyTask(failed, "Failed")
  const fref = ask(failed.board, fid, "How many?", "technical")
  failed.board.escalate(fid, fref, "Planner session failed before answering.", "planner_failed")
  assert.equal(foldQuestions(failed.board.events, fid)[0]?.escalated?.rule, "planner_failed")

  const loop = tmpBoard(() => now)
  const loopDir = join(loop.dir, "b")
  routing(loopDir, "planner_first")
  const lid = readyTask(loop, "Loop")
  const first = ask(loop.board, lid, "First?", "technical")
  plannerAnswerQuestion(loop.board, loopDir, lid, first, "A", PLANNER)
  const second = ask(loop.board, lid, "Second?", "technical")
  plannerAnswerQuestion(loop.board, loopDir, lid, second, "B", PLANNER)
  ask(loop.board, lid, "Third?", "technical")
  syncRoutingQuestions(loop.board, loopDir, now)
  assert.equal(foldQuestions(loop.board.events, lid).find((item) => item.question === "Third?")?.escalated?.rule, "loop_guard")

  const owner = tmpBoard(() => now)
  const ownerDir = join(owner.dir, "b")
  routing(ownerDir, "owner")
  writeFileSync(join(owner.dir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  const oid = readyTask(owner, "Owner")
  ask(owner.board, oid, "Which store?", "technical")
  const synced = syncRoutingQuestions(owner.board, ownerDir, new Date(now.getTime() + 60 * 60_000))
  assert.deepEqual(synced, { enabled: false, pending: [] })
  assert.equal(foldQuestions(owner.board.events, oid)[0]?.state, "open")

  const back = tmpBoard(() => now)
  const backDir = join(back.dir, "b")
  routing(backDir, "planner_first")
  const { task } = approvedSpecAndTask(back)
  back.board.claim("builder", A, task.id)
  back.board.block(A.session, task.id, "question", "Which parser?", "technical")
  const ref = foldQuestions(back.board.events, task.id)[0]!.ref
  back.board.release(A.session, task.id)
  plannerAnswerQuestion(back.board, backDir, task.id, ref, "stdlib", PLANNER)
  back.board.claim("builder", A, task.id)
  back.board.submit(A.session, task.id, { summary: "done", evidence: PASS, files_changed: ["src/a.ts"] })
  const view = settledView(back.board, backDir)
  assert.equal(view.rows[0]?.canSendBack, true)
  const sent = back.board.overrule({ id: task.id, ref, text: "Use the other parser.", sendBack: true })
  assert.equal(sent.sentBack, true)
  assert.equal(back.board.get(task.id).run.pos, 0)
  assert.equal(back.board.get(task.id).run.phase, "queued")
})

test("overrule send-back on a leased card restores in a snapshot and under 0.12.6", async () => {
  const now = new Date("2026-12-19T12:00:00.000Z")
  const back = tmpBoard(() => now)
  const backDir = join(back.dir, "b")
  routing(backDir, "planner_first")
  const { task } = approvedSpecAndTask(back)
  back.board.claim("builder", A, task.id)
  back.board.block(A.session, task.id, "question", "Which parser?", "technical")
  const ref = foldQuestions(back.board.events, task.id)[0]!.ref
  back.board.release(A.session, task.id)
  plannerAnswerQuestion(back.board, backDir, task.id, ref, "stdlib", PLANNER)
  back.board.claim("builder", A, task.id)
  back.board.submit(A.session, task.id, { summary: "done", evidence: PASS, files_changed: ["src/a.ts"] })
  back.board.claim("reviewer", A, task.id)
  assert.equal(back.board.get(task.id).run.phase, "leased")
  const sent = back.board.overrule({ id: task.id, ref, text: "Use the other parser.", sendBack: true })
  assert.equal(sent.sentBack, true)
  assert.equal(back.board.get(task.id).run.phase, "queued")
  assert.equal(back.board.get(task.id).run.pos, 0)
  assert.equal(back.board.get(task.id).run.lease, undefined)
  assert.equal(back.board.events.some((event) => event.type === "advanced" && event.data.phase === "queued" && event.data.pos === 0), true)
  const snapDir = join(back.dir, "state")
  mkdirSync(snapDir, { recursive: true })
  writeFileSync(join(snapDir, "snapshot.json"), snapshotOf(back.board))
  back.board.close()
  const restored = Board.open(back.logPath, loadConfig(backDir), () => now)
  assert.ok(restored.fromSnapshot > 0)
  assert.equal(restored.get(task.id).run.phase, "queued")
  assert.equal(restored.get(task.id).run.pos, 0)
  assert.equal(restored.get(task.id).run.lease, undefined)
  restored.close()
  const replay = Board.openReadOnly(back.logPath, loadConfig(backDir), () => now, false)
  assert.equal(replay.get(task.id).run.phase, "queued")
  assert.equal(replay.get(task.id).run.pos, 0)
  replay.close()
  let reachable = true
  try { execFileSync("git", ["cat-file", "-e", "a651e36^{commit}"], { cwd: ROOT, stdio: "ignore" }) } catch { reachable = false }
  if (!reachable) return
  const v0126 = join(back.dir, "v0126")
  mkdirSync(v0126)
  const archive = join(v0126, "src.tar")
  execFileSync("git", ["archive", "-o", archive, "a651e36", "package.json", "src", "templates"], { cwd: ROOT })
  execFileSync("tar", ["-x", "-C", v0126, "-f", archive])
  symlinkSync(resolve(ROOT, "node_modules"), join(v0126, "node_modules"))
  const oldStore = await import(pathToFileURL(join(v0126, "src/store.ts")).href) as { Board: { openReadOnly: typeof Board.openReadOnly } }
  const oldConfig = await import(pathToFileURL(join(v0126, "src/config.ts")).href) as { loadConfig: typeof loadConfig }
  const legacy = oldStore.Board.openReadOnly(back.logPath, oldConfig.loadConfig(backDir), () => now, false)
  assert.equal(legacy.get(task.id).run.phase, "queued")
  assert.equal(legacy.get(task.id).run.pos, 0)
  legacy.close()
})

test("a 0.13 journal with escalated and ref-scoped unblock replays like 0.12.6", async () => {
  const t = tmpBoard()
  const id = readyTask(t, "Replay")
  const before = { pos: t.board.get(id).run.pos, phase: t.board.get(id).run.phase, status: t.board.get(id).status, fields: structuredClone(t.board.get(id).fields) }
  t.board.claim("builder", A, id)
  t.board.block(A.session, id, "question", "Which parser?", "technical")
  const ref = foldQuestions(t.board.events, id)[0]!.ref
  t.board.release(A.session, id)
  const parked = { pos: t.board.get(id).run.pos, phase: t.board.get(id).run.phase, status: t.board.get(id).status, fields: structuredClone(t.board.get(id).fields) }
  t.board.escalate(id, ref, "product call", "planner")
  t.board.answer(id, "The stdlib.", { ref, answeredBy: "owner" })
  const again = ask(t.board, id, "Library?", "technical")
  plannerAnswerQuestion(t.board, join(t.dir, "b"), id, again, "none", PLANNER)
  t.board.overrule({ id, ref: again, text: "Use the stdlib." })
  assert.equal(t.board.events.some((event) => event.type === "block" && event.data.topic === "technical"), true)
  assert.equal(t.board.events.some((event) => event.type === "escalated"), true)
  assert.equal(t.board.events.some((event) => event.type === "unblock" && event.data.ref === ref), true)
  assert.equal(t.board.events.some((event) => event.type === "unblock" && event.data.supersedes !== undefined), true)
  t.board.close()
  const replay = (open: typeof Board.openReadOnly, config: typeof loadConfig) => {
    const full = open(t.logPath, config(join(t.dir, "b")))
    assert.equal(full.get(id).run.phase, parked.phase)
    assert.equal(full.get(id).run.pos, parked.pos)
    assert.equal(full.get(id).status, parked.status)
    assert.deepEqual(full.get(id).fields, parked.fields)
    assert.deepEqual(full.get(id).fields, before.fields)
    full.close()
  }
  replay(Board.openReadOnly, loadConfig)
  const legacy = tmpBoard()
  const legacyId = readyTask(legacy, "Legacy")
  legacy.board.claim("builder", A, legacyId)
  legacy.board.block(A.session, legacyId, "question", "Which store?")
  legacy.board.unblock(A.session, legacyId, "the stdlib")
  const legacyParked = { phase: legacy.board.get(legacyId).run.phase, pos: legacy.board.get(legacyId).run.pos, status: legacy.board.get(legacyId).status, fields: structuredClone(legacy.board.get(legacyId).fields) }
  legacy.board.close()
  const legacyFull = Board.openReadOnly(legacy.logPath, loadConfig(join(legacy.dir, "b")))
  assert.equal(legacyFull.get(legacyId).run.phase, legacyParked.phase)
  assert.equal(legacyFull.get(legacyId).run.pos, legacyParked.pos)
  assert.equal(legacyFull.get(legacyId).status, legacyParked.status)
  assert.deepEqual(legacyFull.get(legacyId).fields, legacyParked.fields)
  legacyFull.close()
  let reachable = true
  try { execFileSync("git", ["cat-file", "-e", "a651e36^{commit}"], { cwd: ROOT, stdio: "ignore" }) } catch { reachable = false }
  if (!reachable) return
  const v0126 = join(t.dir, "v0126")
  mkdirSync(v0126)
  const archive = join(v0126, "src.tar")
  execFileSync("git", ["archive", "-o", archive, "a651e36", "package.json", "src", "templates"], { cwd: ROOT })
  execFileSync("tar", ["-x", "-C", v0126, "-f", archive])
  symlinkSync(resolve(ROOT, "node_modules"), join(v0126, "node_modules"))
  const oldStore = await import(pathToFileURL(join(v0126, "src/store.ts")).href) as { Board: { openReadOnly: typeof Board.openReadOnly } }
  const oldConfig = await import(pathToFileURL(join(v0126, "src/config.ts")).href) as { loadConfig: typeof loadConfig }
  replay(oldStore.Board.openReadOnly, oldConfig.loadConfig)
})
