import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { enforceReadTools, readConfinementLine, readToolAllow } from "../../src/sandbox.ts"

test("a worktree session may read attachment blobs and nothing else under .board", () => {
  const root = mkdtempSync(join(tmpdir(), "ob-att-root-"))
  const work = mkdtempSync(join(tmpdir(), "ob-att-wt-"))
  const outside = mkdtempSync(join(tmpdir(), "ob-att-out-"))
  const attach = join(root, ".board", "attachments")
  mkdirSync(join(root, ".board", "log"), { recursive: true })
  mkdirSync(attach, { recursive: true })
  const blob = join(attach, "abc.txt")
  writeFileSync(blob, "see me")
  writeFileSync(join(root, ".board", "config.yaml"), "cfg")
  writeFileSync(join(root, ".board", "log", "events.ndjson"), "{}\n")
  writeFileSync(join(outside, "secret.txt"), "no")
  symlinkSync(join(outside, "secret.txt"), join(attach, "leak"))
  const allow = readToolAllow(root)
  try {
    assert.deepEqual(readToolAllow(), [])
    assert.match(readConfinementLine("on", work, allow), /\.board\/attachments/)
    for (const role of ["builder", "reviewer", "planner"] as const) {
      assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role, tool: "read", root: work, input: { path: blob }, allow }))
      assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role, tool: "glob", root: work, input: { pattern: "**/*", path: blob }, allow }))
    }
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "builder", tool: "read", root: work, input: { path: join(root, ".board", "log", "events.ndjson") }, allow }))
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "reviewer", tool: "read", root: work, input: { path: join(root, ".board", "config.yaml") }, allow }))
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "planner", tool: "grep", root: work, input: { pattern: "cfg", path: join(attach, "..", "config.yaml") }, allow }))
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "builder", tool: "read", root: work, input: { path: join(attach, "leak") }, allow }))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})
