import { mkdtempSync, mkdirSync, cpSync } from "node:fs"
import { execFileSync, spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"

export function tmpBoard(now: () => Date = () => new Date()) {
  const dir = mkdtempSync(join(tmpdir(), "openboard-"))
  mkdirSync(join(dir, "log"), { recursive: true })
  cpSync(new URL("../templates/board", import.meta.url).pathname, join(dir, "b"), { recursive: true })
  const boardDir = join(dir, "b")
  cpSync(new URL("../templates/domains/code/workflows", import.meta.url).pathname, join(boardDir, "workflows"), { recursive: true })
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

export const ROOT = new URL("..", import.meta.url).pathname
let builtOnce = false
export function built() {
  if (!builtOnce) execFileSync("node", [join(ROOT, "scripts/build.mjs")], { cwd: ROOT, stdio: "pipe" })
  builtOnce = true
  return join(ROOT, "dist")
}
export const tmp = () => mkdtempSync(join(tmpdir(), "openboard-t-"))

/** An installed project (openboard init) and a runner for the CLI from source. */
export function tmpProject() {
  built()
  const dir = tmp()
  const cli = (args: string[], env: Record<string, string> = {}, cwd = dir) => {
    const r = spawnSync(process.execPath, [join(ROOT, "src/main.ts"), ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  return { dir, cli, log: join(dir, ".board/log/events.ndjson") }
}
