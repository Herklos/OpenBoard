process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "../../src/config.ts"
import { Presence } from "../../src/presence.ts"
import { tmp } from "../helpers.ts"

test("a reader close leaves the writer's writer.json", async (t) => {
  const dir = tmp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, "log"), { recursive: true })
  const logPath = join(dir, "log", "events.ndjson")
  const config = loadConfig(dir)
  const readerStatePath = join(dir, "state", "reader.json")
  const writerPath = join(dir, "state", "writer.json")
  const writer = await Presence.open({
    logPath, config, eager: true, readerStatePath,
    onWriter: () => {},
    onDemote: () => {},
  })
  t.after(() => writer.close())
  assert.equal(writer.mode, "writer")
  const body = JSON.parse(readFileSync(writerPath, "utf8")) as { pid: number; start: string }
  assert.equal(body.pid, process.pid)
  assert.equal(typeof body.start, "string")
  const reader = await Presence.open({
    logPath, config, eager: false, readerStatePath,
    onWriter: () => {},
    onDemote: () => {},
  })
  assert.equal(reader.mode, "reader")
  await reader.close()
  assert.deepEqual(JSON.parse(readFileSync(writerPath, "utf8")), body)
})
