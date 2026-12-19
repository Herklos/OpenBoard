import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { lifeOf, noteLife } from "../../src/session-log/life.ts"
import { presentLines } from "../../src/session-log/read.ts"
import { Runner } from "../../src/runner/class.ts"
import type { ActiveSession } from "../../src/runner/types.ts"
import { tmpBoard } from "../helpers.ts"

test("read-only output responses strip clipped and detail with the bodies", () => {
  const t = tmpBoard()
  const [row] = presentLines(t.dir, [{
    ts: "2026-06-01T00:00:00.000Z", id: "t", type: "tool", tool: "bash", status: "completed",
    input: "secret-in", output: "secret-out", diff: "secret-diff", cmd: "secret-cmd",
    clipped: "4 lines", detail: true, target: "echo one",
  }], { readOnly: true, show: ["output"] })
  assert.equal(row?.type, "tool")
  if (row?.type !== "tool") return
  assert.equal(row.input, undefined)
  assert.equal(row.output, undefined)
  assert.equal(row.diff, undefined)
  assert.equal(row.cmd, undefined)
  assert.equal(row.clipped, undefined)
  assert.equal(row.detail, undefined)
  assert.equal(row.tool, "bash")
  assert.equal(row.target, "echo one")
  assert.equal(JSON.stringify(row).includes("secret"), false)
})

test("a stopping parent still owns delegated children until finish", () => {
  const t = tmpBoard()
  const now = new Date("2026-06-01T00:00:00.000Z")
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => now, sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const boardWithTree = runner.deps.board as { worktree: (id: string) => { path: string } | undefined }
  boardWithTree.worktree = (id: string) => id === "card-a" ? { path: "/trees/card-a" } : undefined
  const session = { role: "builder", card: "card-a", lastActivity: 0, startedAt: now.getTime(), steps: 1, noneInARow: 0, progress: true, stepLimit: 30, stopping: false } as ActiveSession
  runner.active.set("parent", session)
  runner.noteChild("parent", "child")
  runner.noteChild("child", "grand")
  session.stopping = true
  assert.equal(runner.cardOf("parent"), undefined)
  assert.equal(runner.owns("parent"), false)
  assert.equal(runner.cardOf("child"), "card-a")
  assert.equal(runner.directoryOf("child"), "/trees/card-a")
  assert.equal(runner.owns("child"), true)
  assert.equal(runner.cardOf("grand"), "card-a")
  assert.equal(runner.directoryOf("grand"), "/trees/card-a")
  assert.equal(runner.owns("grand"), true)
  assert.equal(runner.tracking("child"), true)
})

test("a finished retained child keeps grandchildren off the dead parent", () => {
  const t = tmpBoard()
  const now = new Date("2026-06-01T00:00:00.000Z")
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => now, sandbox: "on", env: {},
    familyOfAgent: async () => "openai",
    client: { create: async () => "nope", prompt: async () => {}, wait: async () => {}, interrupt: async () => {} },
  })
  const boardWithTree = runner.deps.board as { worktree: (id: string) => { path: string } | undefined }
  boardWithTree.worktree = (id: string) => id === "card-a" ? { path: "/trees/card-a" } : undefined
  const session = { role: "builder", card: "card-a", lastActivity: 0, startedAt: now.getTime(), steps: 1, noneInARow: 0, progress: true, stepLimit: 30 } as ActiveSession
  runner.active.set("parent", session)
  runner.noteChild("parent", "child")
  runner.noteChild("child", "grand")
  runner.keepChildren("parent")
  runner.active.delete("parent")
  assert.equal(runner.cardOf("grand"), "card-a")
  assert.equal(runner.tracking("grand"), true)
  runner.childDone("child")
  assert.equal(runner.children.has("grand"), false)
  assert.equal(runner.retained.get("grand"), "card-a")
  assert.equal(runner.cardOf("grand"), "card-a")
  assert.equal(runner.owns("grand"), true)
  assert.equal(runner.directoryOf("grand"), "/trees/card-a")
  assert.equal(runner.tracking("grand"), true)
})

test("noteLife keeps one line per session id", () => {
  const t = tmpBoard()
  const id = "ses_turn"
  noteLife(t.dir, id, { created: "2026-06-01T00:00:00.000Z" })
  noteLife(t.dir, id, { started: "2026-06-01T00:00:01.000Z" })
  noteLife(t.dir, id, { ended: "2026-06-01T00:00:02.000Z", outcome: "done" })
  noteLife(t.dir, "other", { created: "2026-06-01T00:00:03.000Z" })
  noteLife(t.dir, id, { outcome: "" })
  const text = readFileSync(join(t.dir, "state", "sessions", ".life"), "utf8")
  const lines = text.split("\n").filter(Boolean)
  assert.equal(lines.filter((line) => line.includes(`"id":"${id}"`)).length, 1)
  assert.equal(lines.length, 2)
  const life = lifeOf(t.dir, id)
  assert.equal(life?.created, "2026-06-01T00:00:00.000Z")
  assert.equal(life?.started, "2026-06-01T00:00:01.000Z")
  assert.equal(life?.ended, "2026-06-01T00:00:02.000Z")
  assert.equal(life?.outcome, undefined)
})
