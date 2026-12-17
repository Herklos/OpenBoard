import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { applyItem, deposit } from "../../src/inbox.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { TOOLS } from "../../src/tools.ts"
import { putBytes } from "../../src/attachments/store.ts"
import { A, ROOT, tmpProject } from "../helpers.ts"

const LINE = "If the claim lists attachments, read each path with your read tool before you start; images are viewable."

test("board_claim returns absolute attachment paths and the skills say to read them", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(p.log, loadConfig(boardDir))
  try {
    const spec = board.file({ kind: "spec_row", title: "Spec" }, "planner")
    board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
    board.submit("s-plan", spec.id, { summary: "draft" })
    board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
    board.verify("s-crit", spec.id, { verdict: "accept" })
    board.decide(spec.id, "approve")
    board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
    const task = board.file({ kind: "task", title: "Build", cites: [spec.id] }, "planner")
    board.submit("s-split", spec.id, { summary: "tasks" })
    const stored = putBytes(boardDir, Buffer.from("see me"))
    applyItem(board, deposit(boardDir, "attach", { id: task.id, files: [{ sha256: stored.sha256, name: "note.txt" }] }).item)
    const claim = TOOLS.find((tool) => tool.name === "board_claim")!
    const got = claim.run(board, A, {}) as { id?: string; attachments?: { name: string; type: string; bytes: number; path: string }[] }
    assert.equal(got.id, task.id)
    assert.equal(got.attachments?.length, 1)
    assert.equal(got.attachments![0]!.name, "note.txt")
    assert.equal(got.attachments![0]!.type, "text/plain")
    assert.equal(got.attachments![0]!.bytes, 6)
    assert.equal(existsSync(got.attachments![0]!.path), true)
    assert.ok(got.attachments![0]!.path.startsWith("/"))
    const other = board.file({ kind: "spec_row", title: "Plain" }, "owner")
    const read = TOOLS.find((tool) => tool.name === "board_get")!
    const plain = read.run(board, A, { id: other.id }) as { attachments?: unknown }
    assert.equal(plain.attachments, undefined)
  } finally { board.close() }
  for (const skill of [
    "templates/domains/engineering/skills/plan/SKILL.md",
    "templates/domains/engineering/skills/build/SKILL.md",
    "templates/domains/engineering/skills/verify/SKILL.md",
    "templates/domains/product/skills/draft/SKILL.md",
  ]) assert.ok(readFileSync(join(ROOT, skill), "utf8").includes(LINE), skill)
})
