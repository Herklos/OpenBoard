import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { tmpProject } from "../helpers.ts"

export function seedParityProject() {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "product"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const board = Board.open(project.log, loadConfig(boardDir))

  const s1 = board.file({ kind: "spec_row", title: "Retry policy bounds", fields: { area: "api", priority: "high" } }, "planner")
  board.claim("planner", { session: "s-plan-1", model: "openai/gpt-6.2-sol", agent: "planner" }, s1.id)
  board.submit("s-plan-1", s1.id, { summary: "Bounded exponential backoff" })
  board.claim("reviewer", { session: "s-rev-1", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, s1.id)
  board.verify("s-rev-1", s1.id, { verdict: "accept" })
  board.decide(s1.id, "approve")
  board.claim("planner", { session: "s-split-1", model: "openai/gpt-6.2-sol", agent: "planner" }, s1.id)
  const t1 = board.file({ kind: "task", title: "Implement bounded retry helper", cites: [s1.id] }, "planner")
  const t2 = board.file({ kind: "task", title: "Add retry unit tests", cites: [s1.id] }, "planner")
  board.submit("s-split-1", s1.id, { summary: "Split into two tasks" })

  board.claim("builder", { session: "s-build-1", model: "openai/gpt-6.2-sol", agent: "builder" }, t1.id)
  board.submit("s-build-1", t1.id, { evidence: { check: "npm test", exit_code: 0 }, summary: "Implemented helper" })
  board.claim("reviewer", { session: "s-rev-2", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, t1.id)
  board.verify("s-rev-2", t1.id, { verdict: "accept" })

  const s2 = board.file({ kind: "spec_row", title: "Dark mode contrast tokens" }, "planner")
  board.claim("planner", { session: "s-plan-2", model: "openai/gpt-6.2-sol", agent: "planner" }, s2.id)
  board.submit("s-plan-2", s2.id, { summary: "AA contrast across surfaces" })
  board.claim("reviewer", { session: "s-rev-3", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, s2.id)
  board.verify("s-rev-3", s2.id, { verdict: "accept" })

  const s3 = board.file({ kind: "spec_row", title: "Offline queue backoff" }, "planner")
  board.claim("planner", { session: "s-plan-3", model: "openai/gpt-6.2-sol", agent: "planner" }, s3.id)
  board.submit("s-plan-3", s3.id, { summary: "Jittered reconnect queue" })
  board.claim("reviewer", { session: "s-rev-4", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, s3.id)
  board.verify("s-rev-4", s3.id, { verdict: "accept" })

  board.claim("builder", { session: "s-build-2", model: "openai/gpt-6.2-sol", agent: "builder" }, t2.id)
  board.block("s-build-2", t2.id, "question", "Default timeout value?", "product")

  board.file({ kind: "feedback", title: "Mobile users report slow initial load", fields: { source: "support", theme: "performance" } }, "owner")
  board.file({ kind: "decision", title: "Adopt Expo Router static export", fields: { status: "decided", rationale: "Single codebase for web and mobile" } }, "owner")
  board.file({ kind: "release", title: "v0.13 Unified App" }, "owner")

  const sessionsDir = join(boardDir, "state", "sessions")
  mkdirSync(sessionsDir, { recursive: true })
  const ts = new Date().toISOString()
  const transcript = [
    JSON.stringify({ ts, id: "tool-1", type: "tool", tool: "bash", status: "completed", target: "npm test -- retry", exit: 0, ms: 420 }),
    JSON.stringify({ ts, id: "step-1", type: "step", n: 1, tokens: { input: 120, output: 45 }, cost: 0.004 }),
  ].join("\n") + "\n"
  for (const id of ["s-plan-1", "s-rev-1", "s-split-1", "s-build-1", "s-rev-2", "s-plan-2", "s-rev-3", "s-plan-3", "s-rev-4", "s-build-2"]) {
    writeFileSync(join(sessionsDir, `${id}.ndjson`), transcript, "utf8")
  }

  writeFileSync(join(boardDir, "context.yaml"), [
    "version: 1",
    "pitch: OpenBoard is a local-first board for agentic software engineering.",
    "stage: Beta",
    "focus: Unified Expo web and mobile app",
    "guidance: Keep files small and ship reviewed code.",
    "notes: Parity fixture context notes.",
  ].join("\n") + "\n", "utf8")

  return { project, board, boardDir, ids: { s1: s1.id, s2: s2.id, s3: s3.id, t1: t1.id, t2: t2.id } }
}
