import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { run } from "../src/cli.ts"
import { loadConfig } from "../src/config.ts"
import { EventLog } from "../src/events.ts"
import { Board } from "../src/store.ts"
import { ROOT, tmp, tmpProject } from "./helpers.ts"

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

test("backup rejects a complete final event with a bad hash", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.file({ kind: "spec_row", title: "First" }, "planner")
  board.file({ kind: "spec_row", title: "Second" }, "planner")
  board.close()
  const lines = readFileSync(p.log, "utf8").trimEnd().split("\n")
  const last = JSON.parse(lines.at(-1)!) as { hash: string }
  last.hash = "0".repeat(64)
  lines[lines.length - 1] = JSON.stringify(last)
  writeFileSync(p.log, `${lines.join("\n")}\n`)
  const dest = join(tmp(), "backups")
  const out: string[] = []
  assert.equal(await run(["backup", dest], p.dir, (s) => out.push(s), (s) => out.push(s)), 1)
  assert.match(out.join("\n"), /BROKEN at line 2/)
  assert.equal(existsSync(dest) && readdirSync(dest).some((name) => name.startsWith("events-")), false)
})

test("backup ends with a newline so a restore can be appended to", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.file({ kind: "spec_row", title: "Keep me" }, "planner")
  board.close()
  const whole = readFileSync(p.log)
  writeFileSync(p.log, whole.subarray(0, whole.length - 1))
  const dest = join(tmp(), "backups")
  assert.equal(await run(["backup", dest], p.dir, () => {}, () => {}), 0)
  const [copy] = readdirSync(dest)
  const backed = readFileSync(join(dest, copy!))
  assert.ok(backed[backed.length - 1] === 0x0a)
  assert.equal(backed.toString("utf8"), whole.toString("utf8"))
  writeFileSync(p.log, backed)
  const again = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  again.file({ kind: "spec_row", title: "After restore" }, "planner")
  again.close()
  const verified = EventLog.verify(p.log)
  assert.equal(verified.ok, true)
  if (verified.ok) assert.equal(verified.events, 2)
})

test("a failed backup leaves no file under a completed backup name", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.file({ kind: "spec_row", title: "Keep me" }, "planner")
  board.close()
  const dest = join(tmp(), "backups")
  mkdirSync(dest)
  const child = spawnSync("sh", ["-c", 'ulimit -f 0; exec "$0" "$@"', process.execPath, join(ROOT, "src/main.ts"), "backup", dest], { cwd: p.dir, encoding: "utf8" })
  assert.notEqual(child.status, 0)
  assert.deepEqual(readdirSync(dest).filter((name) => /^events-.*\.ndjson$/.test(name)), [])
})

test("backup keeps the journal mode", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.file({ kind: "spec_row", title: "Keep me" }, "planner")
  board.close()
  chmodSync(p.log, 0o600)
  const dest = join(tmp(), "backups")
  const prev = process.umask(0o022)
  try {
    assert.equal(await run(["backup", dest], p.dir, () => {}, () => {}), 0)
    const [copy] = readdirSync(dest)
    assert.equal(statSync(join(dest, copy!)).mode & 0o777, 0o600)
  } finally {
    process.umask(prev)
  }
})
