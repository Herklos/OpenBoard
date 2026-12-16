import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { EventLog } from "../src/events.ts"
import { Board, BoardError } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { ROOT, tmpBoard, tmpProject } from "./helpers.ts"

const HINT = "This board was migrated by OpenBoard a newer version; update OpenBoard (install.sh) to write to it."

function stamp(logPath: string, version: number) {
  const log = EventLog.open(logPath)
  log.append("board_format", { version }, "2026-12-16T00:00:00.000Z")
  log.close()
}

function project() {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  return p
}

test("a newer board_format refuses writes and keeps reads", () => {
  const p = project()
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const filed = board.file({ kind: "spec_row", title: "Keep this" }, "planner")
  board.close()
  stamp(p.log, 2)

  const opened = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  assert.equal(opened.format, 2)
  assert.throws(() => opened.file({ kind: "spec_row", title: "Nope" }, "planner"), (e: BoardError) => {
    assert.equal(e.code, "board_format_newer")
    assert.match(`${e.message} ${e.next ?? ""}`, new RegExp(HINT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    return true
  })
  opened.close()

  const file = p.cli(["file", "--kind", "spec_row", "--title", "From the cli"])
  assert.equal(file.code, 1)
  assert.match(file.out, /board_format_newer/)
  assert.match(file.out, /a newer version/)
  assert.match(file.out, /install\.sh/)

  const list = p.cli(["list"])
  assert.equal(list.code, 0)
  assert.match(list.out, new RegExp(filed.id))
  const show = p.cli(["show", filed.id])
  assert.equal(show.code, 0)
  assert.match(show.out, /Keep this/)

  const doctor = p.cli(["doctor"])
  assert.match(doctor.out, /FAIL\s+board format:/)
  assert.match(doctor.out, /a newer version/)
  assert.match(doctor.out, /install\.sh/)

  const status = p.cli(["status"])
  assert.equal(status.code, 0)
  assert.match(status.out, /board_format_newer: This board was migrated by OpenBoard a newer version/)

  const up = spawnSync(process.execPath, [join(ROOT, "src/main.ts"), "up", "--no-opencode"], {
    cwd: p.dir, encoding: "utf8", timeout: 5000, env: process.env,
  })
  assert.equal(up.status, 1)
  assert.match((up.stdout ?? "") + (up.stderr ?? ""), /board_format_newer/)
  assert.match((up.stdout ?? "") + (up.stderr ?? ""), /install\.sh/)
})

test("board_format 1 and a journal with no format event still write", () => {
  const current = tmpBoard()
  assert.equal(current.board.format, 1)
  const filed = current.board.file({ kind: "spec_row", title: "Plain" }, "planner")
  assert.equal(filed.title, "Plain")
  current.board.close()

  const marked = tmpBoard()
  marked.board.close()
  stamp(marked.logPath, 1)
  const again = marked.reopen()
  assert.equal(again.format, 1)
  assert.equal(again.file({ kind: "spec_row", title: "Still current" }, "planner").title, "Still current")
  again.close()
})
