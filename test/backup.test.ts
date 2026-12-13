import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { run } from "../src/cli.ts"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { tmp, tmpProject } from "./helpers.ts"

test("backup copies the verified journal into a directory, and refuses without one", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const empty: string[] = []
  assert.equal(await run(["backup", join(tmp(), "none")], p.dir, (s) => empty.push(s), (s) => empty.push(s)), 1)
  assert.match(empty.join("\n"), /no journal yet/)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.file({ kind: "spec_row", title: "Keep me" }, "planner")
  board.close()
  const dest = join(tmp(), "backups")
  const lines: string[] = []
  assert.equal(await run(["backup", dest], p.dir, (s) => lines.push(s), (s) => lines.push(s)), 0)
  const [copy] = readdirSync(dest)
  assert.match(copy!, /^events-\d{8}T\d{9}Z(?:-\d+)?\.ndjson$/)
  assert.equal(readFileSync(join(dest, copy!), "utf8"), readFileSync(p.log, "utf8"))
  assert.match(lines.join("\n"), /backed up \d+ events to /)
  lines.length = 0
  assert.equal(await run(["backup"], p.dir, (s) => lines.push(s), (s) => lines.push(s)), 1)
  assert.match(lines.join("\n"), /Usage: openboard backup <dir>/)
  assert.equal(existsSync(join(p.dir, "backups")), false)
})

test("backup writes the verified bytes and keeps an earlier copy", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.file({ kind: "spec_row", title: "Keep me" }, "planner")
  board.close()
  const verified = readFileSync(p.log)
  writeFileSync(p.log, Buffer.concat([verified, Buffer.from("{\"torn\"")]))
  const dest = join(tmp(), "backups")
  const lines: string[] = []
  assert.equal(await run(["backup", dest], p.dir, (s) => lines.push(s), (s) => lines.push(s)), 0)
  const first = readdirSync(dest)
  assert.equal(first.length, 1)
  assert.deepEqual(readFileSync(join(dest, first[0]!)), verified)
  const again = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  again.file({ kind: "spec_row", title: "Second" }, "planner")
  again.close()
  const second = readFileSync(p.log)
  assert.equal(await run(["backup", dest], p.dir, (s) => lines.push(s), (s) => lines.push(s)), 0)
  const copies = readdirSync(dest).map((name) => readFileSync(join(dest, name)))
  assert.equal(copies.length, 2)
  assert.ok(copies.some((body) => body.equals(verified)))
  assert.ok(copies.some((body) => body.equals(second)))
})
