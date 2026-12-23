import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { suspensionFacts } from "../../src/fallback/bits.ts"
import { resumeRole } from "../../src/fallback/resume.ts"
import { Runner } from "../../src/runner.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { bannerLine2 } from "../../src/web/app/fallback/model.ts"
import { A, PASS, readyTask, tmpBoard, tmpProject } from "../helpers.ts"

const now = new Date("2026-12-09T12:00:00.000Z")
const UNTIL = "2026-12-09T18:00:00.000Z"
const LATER = "2026-12-09T20:00:00.000Z"

function openedBoard() {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  mkdirSync(join(opened.dir, ".opencode/agents"), { recursive: true })
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const boardDir = join(opened.dir, ".board")
  const board = Board.open(opened.log, loadConfig(boardDir), () => now)
  return { opened, boardDir, board }
}

test("a temporary switch needs a future deadline and cannot adopt a newer suspension", () => {
  const { board } = openedBoard()
  assert.throws(() => resumeRole(board, "builder", "google/gemini-2.5-pro", "cli"), /temporary switch needs a deadline/)
  assert.equal(board.runner.overrides?.builder, undefined)
  assert.throws(() => resumeRole(board, "builder", "google/gemini-2.5-pro", "cli", "2026-12-09T11:00:00.000Z"), /already past/)
  board.note("runner_suspended", { role: "builder", failures: 1, until: LATER, level: 1, cause: { kind: "quota", message: "quota" } })
  assert.throws(() => resumeRole(board, "builder", "google/gemini-2.5-pro", "cli", UNTIL), /does not match the current suspension/)
  assert.equal(board.runner.suspended.builder?.until, LATER)
  assert.equal(board.runner.overrides?.builder, undefined)
  resumeRole(board, "builder", "google/gemini-2.5-pro", "cli", LATER)
  assert.equal(board.runner.overrides?.builder?.until, LATER)
  board.close()
})

test("scheduling uses the saved model family before opencode reloads", async () => {
  const project = tmpProject().dir
  mkdirSync(join(project, ".opencode/agents"), { recursive: true })
  writeFileSync(join(project, ".opencode/agents/reviewer.md"), "---\ndescription: reviewer\nmodel: openai/gpt-5\n---\n")
  const clock = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => clock)
  const id = readyTask(t)
  t.board.claim("builder", A, id)
  t.board.submit(A.session, id, { evidence: PASS })
  const created: { model?: { providerID: string; id: string } }[] = []
  const runner = new Runner({
    board: t.board,
    boardDir: join(t.dir, "b"),
    project,
    now: () => clock,
    sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "google",
    modelOf: async () => "anthropic/claude-opus-5-5",
    config: () => t.board.config.runner,
    client: {
      async create(_agent: string, _title: string, _directory?: string, model?: { providerID: string; id: string }) {
        created.push({ ...(model ? { model } : {}) })
        return "ses-1"
      },
      async prompt() {},
      wait: () => new Promise(() => {}),
      async interrupt() {},
    },
  })
  await runner.trigger()
  assert.equal(created.length, 0)
  writeFileSync(join(project, ".opencode/agents/reviewer.md"), "---\ndescription: reviewer\nmodel: google/gemini-2.5-pro\n---\n")
  const staleSameFamily = runner.deps
  staleSameFamily.familyOfAgent = async () => "openai"
  await runner.trigger()
  assert.deepEqual(created[0]?.model, { providerID: "google", id: "gemini-2.5-pro" })
  t.board.close()
})

test("a successful fallback is not counted as a failed attempt of the current suspension", () => {
  const events = [
    { type: "runner_fallback", ts: "2026-12-09T10:00:00.000Z", data: { role: "builder", model: "google/gemini-2.5-pro", cause: { kind: "quota" } } },
    { type: "runner_stopped", ts: "2026-12-09T10:05:00.000Z", data: { role: "builder", model: "google/gemini-2.5-pro", outcome: "advanced" } },
    { type: "runner_fallback", ts: "2026-12-09T11:00:00.000Z", data: { role: "builder", model: "openai/gpt-5", cause: { kind: "quota" } } },
    { type: "runner_fallback", ts: "2026-12-09T11:02:00.000Z", data: { role: "builder", model: "openai/gpt-5", cause: { kind: "quota" } } },
    { type: "runner_stopped", ts: "2026-12-09T11:03:00.000Z", data: { role: "builder", model: "openai/gpt-5", outcome: "failed", retrying: true } },
  ]
  const facts = suspensionFacts(events, "builder", "quota", 2)
  assert.deepEqual(facts.triedFallbacks?.map((row) => row.model), ["openai/gpt-5"])
  const line = bannerLine2({ cause: "quota", role: "builder", provider: "anthropic", fallbackCount: facts.fallbackCount, triedCount: facts.triedFallbacks?.length ?? 0 })
  assert.match(line?.text ?? "", /1 of 2 fallbacks failed/)
  assert.equal(/every fallback failed/.test(line?.text ?? ""), false)
})
