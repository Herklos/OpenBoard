process.env.TZ = "UTC"
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import test from "node:test"
import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpProject } from "../helpers.ts"
import { processStart } from "../../src/lock.ts"

const queued = (boardDir: string) => readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json") && !name.startsWith("."))

test("answer --wait 0 trusts a live lock only when it is the plugin writer", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  const boardDir = join(p.dir, ".board")
  const child: ChildProcess = spawn("sleep", ["30"])
  try {
    const start = processStart(child.pid!)
    assert.ok(start)
    mkdirSync(join(boardDir, "log"), { recursive: true })
    writeFileSync(join(boardDir, "log", ".lock"), JSON.stringify({ pid: child.pid, start, id: "sleep" }))
    const foreign = p.cli(["answer", "T-1", "no", "--wait", "0"])
    assert.equal(foreign.code, 2, foreign.out)
    assert.match(foreign.out, /queued in \.board\/inbox\//)
    assert.equal(queued(boardDir).length, 1)
    const stopped = p.cli(["runner", "stop", "--wait", "0"])
    assert.equal(stopped.code, 0, stopped.out)
    mkdirSync(join(boardDir, "state"), { recursive: true })
    writeFileSync(join(boardDir, "state", "writer.json"), JSON.stringify({ pid: child.pid, start }) + "\n")
    const owned = p.cli(["answer", "T-1", "yes", "--wait", "0"])
    assert.equal(owned.code, 0, owned.out)
    assert.match(owned.out, /^queued /)
  } finally {
    child.kill()
  }
})
