import assert from "node:assert/strict"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { test } from "node:test"
import { setAttachmentsCommit } from "../../src/attachments/commit.ts"
import { tmpProject } from "../helpers.ts"

const versionOf = (dir: string) => createHash("sha256").update(readFileSync(join(dir, ".board/config.yaml"))).digest("hex")

test("setAttachmentsCommit rewrites config and gitignore and backs up once", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  rmSync(join(p.dir, ".gitignore"))
  const created = setAttachmentsCommit(p.dir, true, versionOf(p.dir))
  assert.equal(created.commit, true)
  assert.equal(created.backup, undefined)
  const text = readFileSync(join(p.dir, ".gitignore"), "utf8")
  assert.match(text, /^\.board\/attachments\/\.tmp\/$/m)
  assert.match(text, /^\.board\/cache\/$/m)
  assert.doesNotMatch(text, /^\.board\/attachments\/$/m)
  assert.match(readFileSync(join(p.dir, ".board/config.yaml"), "utf8"), /attachments:\n  commit: true\n/)
  writeFileSync(join(p.dir, ".gitignore"), "custom\n" + text)
  const first = setAttachmentsCommit(p.dir, false, versionOf(p.dir))
  assert.match(first.backup ?? "", /^\.gitignore\.bak-/)
  assert.match(readFileSync(join(p.dir, first.backup!), "utf8"), /^custom$/m)
  assert.match(readFileSync(join(p.dir, ".gitignore"), "utf8"), /^\.board\/attachments\/$/m)
  const second = setAttachmentsCommit(p.dir, true, versionOf(p.dir))
  assert.equal(second.backup, undefined)
  assert.equal(readFileSync(join(p.dir, first.backup!), "utf8").includes("custom\n"), true)
})

test("a failed gitignore write restores the config", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const before = readFileSync(join(p.dir, ".board/config.yaml"), "utf8")
  rmSync(join(p.dir, ".gitignore"))
  mkdirSync(join(p.dir, ".gitignore"))
  assert.throws(() => setAttachmentsCommit(p.dir, true, versionOf(p.dir)))
  assert.equal(readFileSync(join(p.dir, ".board/config.yaml"), "utf8"), before)
})
