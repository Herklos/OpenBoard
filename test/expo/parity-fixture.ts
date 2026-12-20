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
  const recent = Board.open(project.log, loadConfig(boardDir))

  const s1 = recent.file({ kind: "spec_row", title: "Retry policy bounds", fields: { area: "api", priority: "high" } }, "planner")
  recent.claim("planner", { session: "s-plan-1", model: "openai/gpt-6.2-sol", agent: "planner" }, s1.id)
  recent.submit("s-plan-1", s1.id, { summary: "Bounded exponential backoff" })
  recent.claim("reviewer", { session: "s-rev-1", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, s1.id)
  recent.verify("s-rev-1", s1.id, { verdict: "accept" })
  recent.decide(s1.id, "approve")
  recent.claim("planner", { session: "s-split-1", model: "openai/gpt-6.2-sol", agent: "planner" }, s1.id)
  const t1 = recent.file({ kind: "task", title: "Implement bounded retry helper", cites: [s1.id] }, "planner")
  const t2 = recent.file({ kind: "task", title: "Add retry unit tests", cites: [s1.id] }, "planner")
  recent.submit("s-split-1", s1.id, { summary: "Split into two tasks" })

  recent.claim("builder", { session: "s-build-1", model: "openai/gpt-6.2-sol", agent: "builder" }, t1.id)
  recent.submit("s-build-1", t1.id, { evidence: { check: "npm test", exit_code: 0 }, summary: "Implemented helper" })
  recent.claim("reviewer", { session: "s-rev-2", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, t1.id)
  recent.verify("s-rev-2", t1.id, { verdict: "accept" })

  const s2 = recent.file({ kind: "spec_row", title: "Dark mode contrast tokens" }, "planner")
  recent.claim("planner", { session: "s-plan-2", model: "openai/gpt-6.2-sol", agent: "planner" }, s2.id)
  recent.submit("s-plan-2", s2.id, { summary: "AA contrast across surfaces" })
  recent.claim("reviewer", { session: "s-rev-3", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, s2.id)
  recent.verify("s-rev-3", s2.id, { verdict: "accept" })

  const s3 = recent.file({ kind: "spec_row", title: "Offline queue backoff" }, "planner")
  recent.claim("planner", { session: "s-plan-3", model: "openai/gpt-6.2-sol", agent: "planner" }, s3.id)
  recent.submit("s-plan-3", s3.id, { summary: "Jittered reconnect queue" })
  recent.claim("reviewer", { session: "s-rev-4", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, s3.id)
  recent.verify("s-rev-4", s3.id, { verdict: "accept" })

  recent.claim("builder", { session: "s-build-2", model: "openai/gpt-6.2-sol", agent: "builder" }, t2.id)
  recent.block("s-build-2", t2.id, "question", "Default timeout value?", "product")

  recent.file({ kind: "feedback", title: "Mobile users report slow initial load", fields: { source: "support", theme: "performance" } }, "owner")
  recent.file({ kind: "decision", title: "Adopt Expo Router static export", fields: { status: "decided", rationale: "Single codebase for web and mobile" } }, "owner")
  recent.file({ kind: "release", title: "v0.13 Unified App" }, "owner")
  recent.close()

  let tick = Date.now() - 15 * 864e5
  const early = Board.open(project.log, loadConfig(boardDir), () => new Date(tick += 1000))
  const old = early.file({ kind: "spec_row", title: "Fifteen-day finished card" }, "planner")
  early.claim("planner", { session: "s-old-plan", model: "openai/gpt-6.2-sol", agent: "planner" }, old.id)
  early.submit("s-old-plan", old.id, { summary: "Older plan" })
  early.claim("reviewer", { session: "s-old-rev", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, old.id)
  early.verify("s-old-rev", old.id, { verdict: "accept" })
  early.decide(old.id, "approve")
  early.claim("planner", { session: "s-old-split", model: "openai/gpt-6.2-sol", agent: "planner" }, old.id)
  early.file({ kind: "task", title: "Fifteen-day follow-up", cites: [old.id] }, "planner")
  early.submit("s-old-split", old.id, { summary: "Split older work" })
  early.close()

  const board = Board.open(project.log, loadConfig(boardDir))

  const sessionsDir = join(boardDir, "state", "sessions")
  mkdirSync(sessionsDir, { recursive: true })
  const ts = new Date().toISOString()
  const otherTranscript = [
    JSON.stringify({ ts, id: "tool-1", type: "tool", tool: "bash", status: "completed", target: "npm test -- retry", exit: 0, ms: 420 }),
    JSON.stringify({ ts, id: "step-1", type: "step", n: 1, tokens: { input: 120, output: 45 }, cost: 0.004 }),
  ].join("\n") + "\n"
  const buildTranscript = [
    JSON.stringify({ ts, id: "tool-build-1", type: "tool", tool: "bash", status: "completed", target: "parity-build-1 npm test -- retry-helper", exit: 0, ms: 420 }),
    JSON.stringify({ ts, id: "step-build-1", type: "step", n: 1, tokens: { input: 120, output: 45 }, cost: 0.004 }),
  ].join("\n") + "\n"
  for (const id of ["s-plan-1", "s-rev-1", "s-split-1", "s-rev-2", "s-plan-2", "s-rev-3", "s-plan-3", "s-rev-4", "s-build-2", "s-old-plan", "s-old-rev", "s-old-split"]) {
    writeFileSync(join(sessionsDir, `${id}.ndjson`), otherTranscript, "utf8")
  }
  writeFileSync(join(sessionsDir, "s-build-1.ndjson"), buildTranscript, "utf8")

  writeFileSync(join(boardDir, "context.yaml"), [
    "version: 1",
    "pitch: OpenBoard is a local-first board for agentic software engineering.",
    "stage: Beta",
    "focus: Unified Expo web and mobile app",
    "guidance: Keep files small and ship reviewed code.",
    "notes: Parity fixture context notes.",
  ].join("\n") + "\n", "utf8")

  return { project, board, boardDir, ids: { s1: s1.id, s2: s2.id, s3: s3.id, t1: t1.id, t2: t2.id, old: old.id } }
}
