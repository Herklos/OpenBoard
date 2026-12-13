import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { run } from "../src/cli.ts"
import { processStart, readLock } from "../src/lock.ts"
import { tmpProject } from "./helpers.ts"

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const spawnProc = (...words: string[]): ChildProcess =>
  spawn(process.execPath, ["-e", "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000)", ...words], { stdio: "ignore", detached: true })

function board() {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const lines: string[] = []
  const stop = async (...args: string[]) => ({ code: await run(["stop", ...args], p.dir, (s) => lines.push(s), (s) => lines.push(s)), text: () => lines.join("\n") })
  const lock = (proc: ChildProcess) => { mkdirSync(join(p.dir, ".board/log"), { recursive: true }); writeFileSync(join(p.dir, ".board/log/.lock"), JSON.stringify({ pid: proc.pid, start: processStart(proc.pid!), id: "holder" })) }
  const record = (serve: ChildProcess, up: { pid: number; start: string }, start = processStart(serve.pid!)) => {
    mkdirSync(join(p.dir, ".board/state"), { recursive: true })
    writeFileSync(join(p.dir, ".board/state/up-serve.json"), JSON.stringify({ pid: serve.pid, start, port: 1, up }))
  }
  return { ...p, stop, lock, record, recordFile: join(p.dir, ".board/state/up-serve.json"), done: () => rmSync(p.dir, { recursive: true, force: true }) }
}

test("stop with nothing running says so and exits 0", async (t) => {
  const b = board()
  t.after(b.done)
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), /nothing running/)
})

test("stop ends an orphaned opencode serve that up spawned and clears the record", async (t) => {
  const b = board()
  t.after(b.done)
  const serve = spawnProc("opencode", "serve")
  t.after(() => serve.kill("SIGKILL"))
  b.lock(serve)
  b.record(serve, { pid: 2 ** 22, start: "gone" })
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), new RegExp(`stopped orphaned opencode serve \\(pid ${serve.pid},`))
  assert.equal(alive(serve.pid!), false)
  assert.equal(readLock(join(b.dir, ".board/log")), undefined)
  assert.equal(existsSync(b.recordFile), false)
})

test("stop ends a running openboard up first and its serve with it", async (t) => {
  const b = board()
  t.after(b.done)
  const up = spawnProc("openboard", "up")
  const serve = spawnProc("opencode", "serve")
  t.after(() => { up.kill("SIGKILL"); serve.kill("SIGKILL") })
  b.lock(serve)
  b.record(serve, { pid: up.pid!, start: processStart(up.pid!)! })
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), new RegExp(`stopped openboard up \\(pid ${up.pid}\\) and its opencode serve \\(pid ${serve.pid}\\)`))
  assert.equal(alive(up.pid!), false)
  assert.equal(alive(serve.pid!), false)
})

test("stop never signals a reused pid: a record with another start is ignored", async (t) => {
  const b = board()
  t.after(b.done)
  const other = spawnProc("opencode", "serve")
  t.after(() => other.kill("SIGKILL"))
  b.record(other, { pid: 2 ** 22, start: "gone" }, "another start")
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), /nothing running/)
  assert.equal(alive(other.pid!), true)
})

test("stop refuses a holder that up did not spawn unless --force", async (t) => {
  const b = board()
  t.after(b.done)
  const foreign = spawnProc("opencode", "serve", "--service")
  t.after(() => foreign.kill("SIGKILL"))
  b.lock(foreign)
  const refused = await b.stop()
  assert.equal(refused.code, 1)
  assert.match(refused.text(), new RegExp(`pid ${foreign.pid} \\(.*opencode serve --service.*started .*\\).*--force`))
  assert.equal(alive(foreign.pid!), true)
  const forced = await b.stop("--force")
  assert.equal(forced.code, 0)
  assert.match(forced.text(), new RegExp(`stopped pid ${foreign.pid}`))
  assert.equal(alive(foreign.pid!), false)
})

test("doctor --fix points at openboard stop when a holder is live, and ignores a stale lock", async (t) => {
  const b = board()
  t.after(b.done)
  const foreign = spawnProc("opencode", "serve")
  t.after(() => foreign.kill("SIGKILL"))
  b.lock(foreign)
  const lines: string[] = []
  assert.equal(await run(["doctor", "--fix"], b.dir, (s) => lines.push(s), (s) => lines.push(s)), 1)
  assert.match(lines.join("\n"), new RegExp(`server_running: the journal is held by pid ${foreign.pid} \\(.*opencode serve.*started .*\\)\\. Run \`openboard stop\` to stop it\\.`))
  writeFileSync(join(b.dir, ".board/log/.lock"), JSON.stringify({ pid: foreign.pid, start: "reused", id: "holder" }))
  lines.length = 0
  await run(["doctor", "--fix"], b.dir, (s) => lines.push(s), (s) => lines.push(s))
  assert.doesNotMatch(lines.join("\n"), /server_running/)
})
