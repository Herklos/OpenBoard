import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { spawnSync } from "node:child_process"
import { auditGit } from "../src/gitaudit.ts"
import { tmpProject } from "./helpers.ts"

function repo() {
  const p = tmpProject()
  spawnSync("git", ["init", "-q"], { cwd: p.dir })
  assert.equal(p.cli(["init"]).code, 0)
  return p
}
const at = (p: ReturnType<typeof repo>, path: string) => join(p.dir, path)

test("a fresh init has no tracked local path and no ignored shared path", () => {
  assert.deepEqual(auditGit(repo().dir), [])
})

test("the audit names a shared path git ignores and a local path git tracks", () => {
  const p = repo()
  writeFileSync(at(p, ".gitignore"), readFileSync(at(p, ".gitignore"), "utf8") + ".board/config.yaml\n.opencode/agents/\n")
  mkdirSync(at(p, ".board/inbox"), { recursive: true })
  writeFileSync(at(p, ".board/inbox/x.json"), "{}")
  spawnSync("git", ["add", "-f", ".board/inbox/x.json"], { cwd: p.dir })
  const rows = auditGit(p.dir)!
  assert.deepEqual(rows.map((row) => [row.problem, row.path]).sort(), [
    ["local_tracked", ".board/inbox/x.json"],
    ["shared_ignored", ".board/config.yaml"],
    ["shared_ignored", ".opencode/agents/builder.md"],
    ["shared_ignored", ".opencode/agents/owner.md"],
    ["shared_ignored", ".opencode/agents/planner.md"],
    ["shared_ignored", ".opencode/agents/primary.md"],
    ["shared_ignored", ".opencode/agents/reviewer.md"],
  ])
  assert.equal(rows.find((row) => row.path === ".board/config.yaml")!.rule, ".gitignore:" + (readFileSync(at(p, ".gitignore"), "utf8").split("\n").indexOf(".board/config.yaml") + 1))
  assert.equal(auditGit(join(p.dir, "..")), undefined)
})

test("doctor reports the audit and doctor --fix backs up .gitignore, then lets git see the shared paths", () => {
  const p = repo()
  const before = readFileSync(at(p, ".gitignore"), "utf8") + ".board/config.yaml\n.board/workflows/\n"
  writeFileSync(at(p, ".gitignore"), before)
  const report = p.cli(["doctor"]).out
  assert.match(report, /warn\s+git audit: shared path \.board\/config\.yaml is ignored by \.gitignore:\d+/)
  assert.match(report, /openboard doctor --fix/)
  const fixed = p.cli(["doctor", "--fix"])
  assert.equal(fixed.code, 0, fixed.out)
  const backup = readdirNames(p.dir).find((name) => name.startsWith(".gitignore.bak-"))!
  assert.equal(readFileSync(at(p, backup), "utf8"), before)
  assert.doesNotMatch(readFileSync(at(p, ".gitignore"), "utf8"), /^\.board\/(config\.yaml|workflows\/)$/m)
  assert.deepEqual(auditGit(p.dir), [])
  assert.match(p.cli(["doctor"]).out, /ok\s+git audit:/)
})

const readdirNames = (dir: string) => spawnSync("ls", ["-A", dir], { encoding: "utf8" }).stdout.split("\n")
