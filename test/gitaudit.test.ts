import assert from "node:assert/strict"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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
  writeFileSync(at(p, ".board/state/example.json"), "{}\n")
  spawnSync("git", ["add", "-f", ".board/state/example.json"], { cwd: p.dir })
  rmSync(at(p, ".board/state/example.json"))
  assert.ok(auditGit(p.dir)!.some((row) => row.problem === "local_tracked" && row.path === ".board/state/example.json"))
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

test("doctor --fix with journal.commit removes the shared rule and keeps the local state rule", () => {
  const p = repo()
  writeFileSync(at(p, ".board/config.yaml"), readFileSync(at(p, ".board/config.yaml"), "utf8") + "journal:\n  commit: true\n")
  const before = readFileSync(at(p, ".gitignore"), "utf8") + ".board/config.yaml\n"
  writeFileSync(at(p, ".gitignore"), before)
  writeFileSync(at(p, ".board/state/example.json"), "{}\n")
  const fixed = p.cli(["doctor", "--fix"])
  assert.equal(fixed.code, 0, fixed.out)
  const text = readFileSync(at(p, ".gitignore"), "utf8")
  assert.match(text, /^\.board\/state\/$/m)
  assert.match(text, /^\.board\/log\/\*\.tmp$/m)
  assert.match(text, /^\.board\/log\/\.lock$/m)
  assert.doesNotMatch(text, /^\.board\/config\.yaml$/m)
  assert.equal(spawnSync("git", ["check-ignore", "-q", "--", ".board/state/example.json"], { cwd: p.dir }).status, 0)
  assert.equal(spawnSync("git", ["check-ignore", "-q", "--", ".board/config.yaml"], { cwd: p.dir }).status, 1)
})

test("doctor suggests --fix only for a root .gitignore rule", () => {
  const p = repo()
  mkdirSync(at(p, ".git/info"), { recursive: true })
  writeFileSync(at(p, ".git/info/exclude"), ".board/config.yaml\n")
  writeFileSync(at(p, ".board/.gitignore"), "workflows/\n")
  const lines = p.cli(["doctor"]).out.split("\n").filter((line) => line.includes("git audit"))
  assert.ok(lines.some((line) => /\.git\/info\/exclude:\d+/.test(line)))
  assert.ok(lines.some((line) => /\.board\/\.gitignore:\d+/.test(line)))
  for (const line of lines) assert.doesNotMatch(line, /doctor --fix/)
  assert.match(lines.join("\n"), /remove the rule from \.git\/info\/exclude/)
  assert.match(lines.join("\n"), /remove the rule from \.board\/\.gitignore/)
})

const readdirNames = (dir: string) => spawnSync("ls", ["-A", dir], { encoding: "utf8" }).stdout.split("\n")
