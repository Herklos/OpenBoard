import { mkdtempSync, mkdirSync, cpSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"

export function tmpBoard(now: () => Date = () => new Date()) {
  const dir = mkdtempSync(join(tmpdir(), "openboard-"))
  mkdirSync(join(dir, "log"), { recursive: true })
  cpSync(new URL("../.board", import.meta.url).pathname, join(dir, "b"), { recursive: true })
  const boardDir = join(dir, "b")
  const logPath = join(dir, "log", "events.ndjson")
  const open = () => Board.open(logPath, loadConfig(boardDir), now)
  return { dir, logPath, board: open(), reopen: open }
}
export const A = { session: "s-builder", model: "openai/gpt-6.2-sol", agent: "builder" }
export const B = { session: "s-review", model: "anthropic/claude-opus-5-5", agent: "reviewer" }
export const PASS = { check: "npm test", exit_code: 0 }

/** A spec row filed, critiqued by a different family and approved, plus a task citing it. */
export function approvedSpecAndTask(t: ReturnType<typeof tmpBoard>) {
  const s = t.board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("s-plan", s.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-crit", s.id, { verdict: "accept" })
  t.board.decide(s.id, "approve")
  const task = t.board.file({ kind: "task", title: "Bound retries", cites: [s.id] }, "builder")
  return { s, task }
}
