import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, tmpProject } from "./helpers.ts"
import { VERIFIED_OPENCODE } from "../src/versions.ts"

const command = (name: string) => readFileSync(join(ROOT, "templates/opencode/commands", name), "utf8")

function body(text: string): string {
  const parts = text.split(/^---$/m)
  return parts.slice(2).join("---")
}

test("/board and /runner run as the owner and name only read tools", () => {
  for (const name of ["board.md", "runner.md"]) {
    const text = command(name)
    assert.match(text, /^agent: owner$/m)
    const prompt = body(text)
    assert.match(prompt, /board_status/)
    assert.doesNotMatch(prompt, /board_decide|board_file|board_claim|board_submit|board_verify|board_link|board_tag/)
  }
  assert.match(body(command("board.md")), /board_list/)
  assert.match(body(command("runner.md")), /only `board_status`/)
})

test("init records the new commands, and the docs list every verified opencode", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const files = JSON.parse(readFileSync(join(p.dir, ".board/install.json"), "utf8")).files
  assert.equal(typeof files[".opencode/commands/board.md"], "string")
  assert.equal(typeof files[".opencode/commands/runner.md"], "string")
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  const plan = readFileSync(join(ROOT, "docs/PLAN-STATUS.md"), "utf8")
  for (const version of VERIFIED_OPENCODE) {
    assert.ok(readme.includes(version), version)
    assert.ok(plan.includes("2.5.1") || version !== "2.5.1")
  }
  assert.match(readme, /\/board/)
  assert.match(readme, /\/runner/)
  assert.doesNotMatch(plan, /\bto do\b/i)
  for (const version of VERIFIED_OPENCODE) assert.ok(plan.includes(version), version)
})

test("doctor and init --force track the board and runner commands", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = join(p.dir, ".opencode/commands/board.md")
  const original = readFileSync(board, "utf8")
  writeFileSync(board, "tampered\n")
  const warned = p.cli(["doctor"])
  assert.match(warned.out, /warn\s+install: \.opencode\/commands\/board\.md is modified/)
  assert.doesNotMatch(warned.out, /FAIL\s+install: \.opencode\/commands\/board\.md/)
  writeFileSync(board, original)
  const again = p.cli(["init", "--force"])
  assert.equal(again.code, 0)
  const files = JSON.parse(readFileSync(join(p.dir, ".board/install.json"), "utf8")).files
  assert.equal(typeof files[".opencode/commands/board.md"], "string")
  assert.equal(typeof files[".opencode/commands/runner.md"], "string")
  const clean = p.cli(["doctor"])
  assert.match(clean.out, /ok\s+install:/)
  assert.doesNotMatch(clean.out, /commands\/board\.md/)
})
