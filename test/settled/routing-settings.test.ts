process.env.TZ = "UTC"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { readSettings, writeSettings } from "../../src/settings.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { loadRoutingConfig, parseRoutingConfig } from "../../src/routing/config.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import { A, approvedSpecAndTask, tmpBoard, tmpProject } from "../helpers.ts"

const PLANNER = { session: "s-plan", model: "anthropic/claude", agent: "planner" }

test("routing defaults to planner_first and thirty minutes", () => {
  assert.deepEqual(parseRoutingConfig(undefined), { questions: "planner_first", timeout_minutes: 30 })
  assert.deepEqual(parseRoutingConfig({}), { questions: "planner_first", timeout_minutes: 30 })
  const dir = mkdtempSync(join(tmpdir(), "ob-route-"))
  assert.deepEqual(loadRoutingConfig(dir), { questions: "planner_first", timeout_minutes: 30 })
})

test("settings read and write routing.questions and routing.timeout_minutes", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const root = project.dir
  const read = readSettings(root)
  assert.equal(read.defaults["routing.questions"], "planner_first")
  assert.equal(read.defaults["routing.timeout_minutes"], 30)
  assert.equal(read.apply["routing.questions"], "live")
  assert.equal(read.apply["routing.timeout_minutes"], "live")
  assert.equal(read.values["routing.questions"], undefined)
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root, host: "127.0.0.1", port: 0, write: true })
  const headers = { authorization: `Bearer ${web.token}`, "content-type": "application/json", origin: `http://127.0.0.1:${web.port}` }
  try {
    const got = await fetch(`http://127.0.0.1:${web.port}/api/settings`, { headers })
    assert.equal(got.status, 200)
    const body = await got.json() as { version: string; path: string; defaults: Record<string, unknown>; values: Record<string, unknown>; apply: Record<string, string> }
    assert.equal(body.defaults["routing.questions"], "planner_first")
    assert.equal(body.defaults["routing.timeout_minutes"], 30)
    assert.equal(body.apply["routing.questions"], "live")
    const put = await fetch(`http://127.0.0.1:${web.port}/api/settings`, {
      method: "PUT", headers,
      body: JSON.stringify({ files: { [body.path]: body.version }, changes: [{ key: "routing.questions", value: "owner" }, { key: "routing.timeout_minutes", value: 15 }] }),
    })
    assert.equal(put.status, 200)
    const yaml = readFileSync(join(root, ".board/config.yaml"), "utf8")
    assert.match(yaml, /questions: owner/)
    assert.match(yaml, /timeout_minutes: 15/)
    assert.equal(loadRoutingConfig(join(root, ".board")).questions, "owner")
    const again = readSettings(root)
    const bad = await fetch(`http://127.0.0.1:${web.port}/api/settings`, {
      method: "PUT", headers,
      body: JSON.stringify({ files: { [body.path]: again.version }, changes: [{ key: "routing.questions", value: "auto" }] }),
    })
    assert.equal(bad.status, 400)
    const badTime = await fetch(`http://127.0.0.1:${web.port}/api/settings`, {
      method: "PUT", headers,
      body: JSON.stringify({ files: { [body.path]: again.version }, changes: [{ key: "routing.timeout_minutes", value: 0 }] }),
    })
    assert.equal(badTime.status, 400)
    assert.equal(loadRoutingConfig(join(root, ".board")).questions, "owner")
  } finally {
    await web.close()
  }
  assert.throws(() => writeSettings(root, { files: { ".board/config.yaml": readSettings(root).version }, changes: [{ key: "routing.timeout_minutes", value: -1 }] }))
})

test("needs.settled reports mode and askedBy on every row", () => {
  const t = tmpBoard()
  const boardDir = t.dir
  writeFileSync(join(boardDir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n")
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A, task.id)
  t.board.block(A.session, task.id, "question", "Which library?", "technical")
  const ref = foldQuestions(t.board.events, task.id)[0]!.ref
  t.board.release(A.session, task.id)
  plannerAnswerQuestion(t.board, boardDir, task.id, ref, "None.", PLANNER)
  const needs = viewsFromBoard(t.board, { now: new Date(), view: "needs" }).needs as {
    settled: { mode?: string; rows: { askedBy?: string; question: string }[] }
  }
  assert.equal(needs.settled.mode, "planner_first")
  assert.equal(needs.settled.rows.length, 1)
  assert.equal(needs.settled.rows[0]?.askedBy, "builder")
  assert.equal(needs.settled.rows[0]?.question, "Which library?")
  writeFileSync(join(boardDir, "config.yaml"), "routing:\n  questions: owner\n  timeout_minutes: 30\n")
  const owner = viewsFromBoard(t.board, { now: new Date(), view: "needs" }).needs as { settled: { mode?: string } }
  assert.equal(owner.settled.mode, "owner")
  t.board.close()
})
