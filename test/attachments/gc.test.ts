import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { applyItem, deposit } from "../../src/inbox.ts"
import { Board } from "../../src/store.ts"
import { putBytes } from "../../src/attachments/store.ts"
import { tmpProject } from "../helpers.ts"

test("init ignores attachments and doctor --fix drops orphan blobs", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  assert.match(readFileSync(join(p.dir, ".gitignore"), "utf8"), /^\.board\/attachments\/$/m)
  const gitignore = readFileSync(join(p.dir, ".gitignore"), "utf8").replace(".board/attachments/\n", "")
  writeFileSync(join(p.dir, ".gitignore"), gitignore)
  const report = p.cli(["doctor"])
  assert.match(report.out, /missing .*\.board\/attachments\//)
  const fixed = p.cli(["doctor", "--fix"])
  assert.equal(fixed.code, 0, fixed.out)
  assert.match(readFileSync(join(p.dir, ".gitignore"), "utf8"), /^\.board\/attachments\/$/m)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(p.log, loadConfig(boardDir))
  const id = board.file({ kind: "spec_row", title: "Keep" }, "owner").id
  const old = putBytes(boardDir, Buffer.from("old-orphan"))
  const young = putBytes(boardDir, Buffer.from("young"))
  const kept = putBytes(boardDir, Buffer.from("kept"))
  applyItem(board, deposit(boardDir, "attach", { id, files: [{ sha256: kept.sha256, name: "kept.txt" }] }).item)
  board.close()
  const dir = join(boardDir, "attachments")
  const hours = (n: number) => new Date(Date.now() - n * 3600 * 1000)
  utimesSync(join(dir, `${old.sha256}.txt`), hours(25), hours(25))
  utimesSync(join(dir, `${kept.sha256}.txt`), hours(25), hours(25))
  mkdirSync(join(dir, ".tmp"), { recursive: true })
  const leftover = join(dir, ".tmp", "stale")
  writeFileSync(leftover, "x")
  utimesSync(leftover, hours(2), hours(2))
  const dry = p.cli(["doctor", "--fix", "--dry-run"])
  assert.match(dry.out, new RegExp(old.sha256))
  assert.equal(existsSync(join(dir, `${old.sha256}.txt`)), true)
  const repair = p.cli(["doctor", "--fix"])
  assert.equal(repair.code, 0, repair.out)
  assert.equal(existsSync(join(dir, `${old.sha256}.txt`)), false)
  assert.equal(existsSync(join(dir, `${young.sha256}.txt`)), true)
  assert.equal(existsSync(join(dir, `${kept.sha256}.txt`)), true)
  assert.equal(existsSync(leftover), false)
})
