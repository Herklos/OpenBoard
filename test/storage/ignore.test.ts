import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { auditGit } from "../../src/gitaudit.ts"
import { gitignoreText, ignoreLines, missingIgnoreLines } from "../../src/install.ts"
import { tmpProject } from "../helpers.ts"

test("ignore text drops attachment lines when committing and always ignores the cache", () => {
  const custom = "# mine\nnotes/\n.board/attachments/\n.board/attachments\n/.board/attachments/\nkeep-me\n"
  const on = gitignoreText(custom, { attachments: true })
  assert.match(on, /^# mine$/m)
  assert.match(on, /^notes\/$/m)
  assert.match(on, /^keep-me$/m)
  assert.match(on, /^\.board\/attachments\/\.tmp\/$/m)
  assert.match(on, /^\.board\/cache\/$/m)
  assert.doesNotMatch(on, /^\.board\/attachments\/$/m)
  assert.doesNotMatch(on, /^\.board\/attachments$/m)
  assert.doesNotMatch(on, /^\/\.board\/attachments\/$/m)
  const off = gitignoreText(on, {})
  assert.match(off, /^\.board\/attachments\/$/m)
  assert.match(off, /^\.board\/cache\/$/m)
  assert.match(off, /^notes\/$/m)
  assert.deepEqual(missingIgnoreLines("", { journal: true, attachments: true }).filter((line) => line.startsWith(".board/log") || line.includes("attachments") || line.includes("cache")), [
    ".board/log/*.tmp", ".board/log/.lock", ".board/attachments/.tmp/", ".board/cache/",
  ])
  assert.ok(ignoreLines({}).includes(".board/attachments/"))
  assert.ok(ignoreLines({}).includes(".board/cache/"))
  assert.equal(ignoreLines({ attachments: true }).includes(".board/attachments/"), false)
})

test("the audit treats attachment blobs as local or shared with the commit flag", () => {
  const p = tmpProject()
  spawnSync("git", ["init", "-q"], { cwd: p.dir })
  assert.equal(p.cli(["init"]).code, 0)
  const blob = join(p.dir, ".board/attachments/a.bin")
  mkdirSync(join(p.dir, ".board/attachments"), { recursive: true })
  writeFileSync(blob, "blob")
  spawnSync("git", ["add", "-f", "--", ".board/attachments/a.bin"], { cwd: p.dir })
  assert.ok(auditGit(p.dir)!.some((row) => row.path === ".board/attachments/a.bin" && row.problem === "local_tracked"))
  writeFileSync(join(p.dir, ".board/config.yaml"), readFileSync(join(p.dir, ".board/config.yaml"), "utf8") + "attachments:\n  commit: true\n")
  writeFileSync(join(p.dir, ".gitignore"), readFileSync(join(p.dir, ".gitignore"), "utf8") + ".board/attachments/\n")
  spawnSync("git", ["rm", "--cached", "-q", "--", ".board/attachments/a.bin"], { cwd: p.dir })
  const hidden = auditGit(p.dir)!.find((row) => row.path === ".board/attachments/a.bin")
  assert.equal(hidden?.problem, "shared_ignored")
})
