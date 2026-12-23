import assert from "node:assert/strict"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { run } from "../src/cli.ts"
import { processStart, readLock } from "../src/lock.ts"
import { gitEnv } from "../src/root.ts"
import { reapOrphanedServe, upCandidatePids } from "../src/stop.ts"
import { killFixtureChildren, ROOT, tmp, tmpProject } from "./helpers.ts"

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

test("ps listing keeps only openboard up candidates", () => {
  const ps = [
    "  11 /usr/local/bin/openboard up",
    "  12 node /repo/src/main.ts up --no-opencode",
    "  13 node /repo/dist/main.js up",
    "  14 node /repo/src/server.ts",
    "  15 /usr/local/bin/openboard stop",
    "  16 up /usr/local/bin/openboard",
    "  17 node /other/dist/main.js serve",
  ].join("\n")
  assert.deepEqual(upCandidatePids(ps), [11, 12, 13])
})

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

test("stop --force does not signal a lock whose start is unknown", async (t) => {
  const b = board()
  t.after(b.done)
  const foreign = spawnProc("opencode", "serve")
  t.after(() => foreign.kill("SIGKILL"))
  mkdirSync(join(b.dir, ".board/log"), { recursive: true })
  writeFileSync(join(b.dir, ".board/log/.lock"), JSON.stringify({ pid: foreign.pid, start: "unknown", id: "holder" }))
  const forced = await b.stop("--force")
  assert.equal(forced.code, 0, forced.text())
  assert.match(forced.text(), /nothing running/)
  assert.equal(alive(foreign.pid!), true)
})

test("stop --force waits until the holder exits and kills it after five seconds", async (t) => {
  const b = board()
  t.after(b.done)
  const lockFile = join(b.dir, ".board/log/.lock")
  mkdirSync(join(b.dir, ".board/log"), { recursive: true })
  const ready = join(b.dir, "ready")
  const script = join(b.dir, "linger.js")
  writeFileSync(script, `const fs=require('node:fs'); fs.writeFileSync(process.argv[3], '1'); process.on('SIGTERM', () => { try { fs.unlinkSync(process.argv[2]) } catch {} }); setInterval(() => {}, 1000)\n`)
  const foreign = spawn(process.execPath, [script, lockFile, ready], { stdio: ["ignore", "pipe", "pipe"], detached: true })
  foreign.stdout?.resume()
  foreign.stderr?.resume()
  t.after(() => foreign.kill("SIGKILL"))
  const readyAt = Date.now()
  while (!existsSync(ready)) {
    if (Date.now() - readyAt > 3000) throw new Error("linger did not start")
    await new Promise((r) => setTimeout(r, 20))
  }
  writeFileSync(lockFile, JSON.stringify({ pid: foreign.pid, start: processStart(foreign.pid!), id: "linger" }))
  const started = Date.now()
  const forced = await b.stop("--force")
  assert.equal(forced.code, 0, forced.text())
  assert.match(forced.text(), new RegExp(`stopped pid ${foreign.pid}`))
  const deadline = Date.now() + 2000
  while (alive(foreign.pid!) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
  assert.equal(alive(foreign.pid!), false)
  assert.equal(existsSync(lockFile), false)
  assert.ok(Date.now() - started >= 5000)
})

test("stop treats the child of a recorded wrapper as the serve up started", async (t) => {
  const b = board()
  t.after(b.done)
  const childFile = join(b.dir, "child-pid")
  const wrapper = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000)", process.argv[1]], { stdio: "ignore" });
    fs.writeFileSync(process.argv[1], String(child.pid));
    process.on("SIGTERM", () => { try { child.kill("SIGTERM") } catch {} process.exit(0) });
    setInterval(() => {}, 1000);
  `, childFile], { stdio: "ignore" })
  t.after(async () => {
    if (wrapper.exitCode === null && wrapper.signalCode === null) {
      const exited = once(wrapper, "exit")
      wrapper.kill("SIGKILL")
      await exited
    }
    await killFixtureChildren(childFile)
  })
  const start = Date.now()
  while (!existsSync(childFile)) {
    if (Date.now() - start > 5000) throw new Error("wrapper child did not start")
    await new Promise((r) => setTimeout(r, 20))
  }
  const childPid = Number(readFileSync(childFile, "utf8"))
  mkdirSync(join(b.dir, ".board/log"), { recursive: true })
  writeFileSync(join(b.dir, ".board/log/.lock"), JSON.stringify({ pid: childPid, start: processStart(childPid), id: "child" }))
  b.record(wrapper, { pid: 2 ** 22, start: "gone" })
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), new RegExp(`stopped orphaned opencode serve \\(pid ${wrapper.pid},`))
  assert.doesNotMatch(r.text(), /did not start it/)
  assert.equal(alive(wrapper.pid!), false)
  assert.equal(alive(childPid), false)
})

test("a record without a port is not a serve and is not signalled", async (t) => {
  const b = board()
  t.after(b.done)
  const serve = spawnProc("opencode", "serve")
  t.after(() => serve.kill("SIGKILL"))
  mkdirSync(join(b.dir, ".board/state"), { recursive: true })
  writeFileSync(b.recordFile, JSON.stringify({ pid: serve.pid, start: processStart(serve.pid!), up: { pid: 2 ** 22, start: "gone" } }))
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), /nothing running/)
  assert.equal(alive(serve.pid!), true)
})

test("orphan cleanup keeps the record when it is interrupted after SIGTERM", async (t) => {
  const b = board()
  t.after(b.done)
  const marker = join(b.dir, "termed")
  const serve = spawn(process.execPath, ["-e", "const fs=require('node:fs'); process.on('SIGTERM', () => fs.writeFileSync(process.argv[1], '1')); setInterval(() => {}, 1000)", marker], { stdio: "ignore", detached: true })
  serve.unref()
  t.after(() => serve.kill("SIGKILL"))
  mkdirSync(join(b.dir, ".board/state"), { recursive: true })
  writeFileSync(b.recordFile, JSON.stringify({ pid: serve.pid, start: processStart(serve.pid!), port: 1, up: { pid: 2 ** 22, start: "gone" } }))
  const reaper = spawn(process.execPath, ["--experimental-strip-types", "-e", `
    import { reapOrphanedServe } from ${JSON.stringify(fileURLToPath(new URL("../src/stop.ts", import.meta.url)))};
    await reapOrphanedServe(${JSON.stringify(join(b.dir, ".board"))});
  `], { stdio: "ignore" })
  const start = Date.now()
  while (!existsSync(marker)) {
    if (Date.now() - start > 5000) throw new Error("reaper did not signal")
    await new Promise((r) => setTimeout(r, 20))
  }
  reaper.kill("SIGKILL")
  await new Promise((r) => reaper.once("exit", r))
  assert.equal(existsSync(b.recordFile), true)
  assert.equal(alive(serve.pid!), true)
  const again = await reapOrphanedServe(join(b.dir, ".board"))
  assert.equal(again?.pid, serve.pid)
  const deadline = Date.now() + 2000
  while (alive(serve.pid!) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
  assert.equal(alive(serve.pid!), false)
  assert.equal(existsSync(b.recordFile), false)
})

test("a later up keeps an earlier serve record when it shuts down", async (t) => {
  const b = board()
  t.after(b.done)
  const first = spawnProc("opencode", "serve")
  const second = spawnProc("opencode", "serve")
  t.after(() => { first.kill("SIGKILL"); second.kill("SIGKILL") })
  const boardDir = join(b.dir, ".board")
  const call = (cmd: string, pid: number, port: number) => new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "-e", `
      import { writeServeRecord, clearServeRecord } from ${JSON.stringify(fileURLToPath(new URL("../src/stop.ts", import.meta.url)))};
      if (process.env.CMD === "write") writeServeRecord(process.env.DIR, { pid: Number(process.env.PID), port: Number(process.env.PORT) });
      else clearServeRecord(process.env.DIR);
    `], { env: { ...process.env, CMD: cmd, DIR: boardDir, PID: String(pid), PORT: String(port) } })
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`)))
  })
  await call("write", first.pid!, 1)
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "-e", `
      import { writeServeRecord, clearServeRecord } from ${JSON.stringify(fileURLToPath(new URL("../src/stop.ts", import.meta.url)))};
      writeServeRecord(process.env.DIR, { pid: Number(process.env.PID), port: Number(process.env.PORT) });
      clearServeRecord(process.env.DIR);
    `], { env: { ...process.env, DIR: boardDir, PID: String(second.pid), PORT: "2" } })
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`overlap exited ${code}`)))
  })
  assert.equal(existsSync(b.recordFile), true)
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), new RegExp(`stopped orphaned opencode serve \\(pid ${first.pid},`))
  assert.equal(alive(first.pid!), false)
  assert.equal(alive(second.pid!), true)
})

test("stop ends openboard up --no-opencode when the journal is free", async (t) => {
  const b = board()
  t.after(b.done)
  const main = join(ROOT, "src/main.ts")
  const up = spawn(process.execPath, [main, "up", "--port", "0", "--no-opencode"], { cwd: b.dir, stdio: ["ignore", "pipe", "pipe"] })
  t.after(() => up.kill("SIGKILL"))
  let out = ""
  up.stdout?.setEncoding("utf8")
  up.stderr?.setEncoding("utf8")
  up.stdout?.on("data", (c) => { out += c })
  up.stderr?.on("data", (c) => { out += c })
  const start = Date.now()
  while (!/Ctrl\+C stops the web page/.test(out)) {
    if (Date.now() - start > 15000) throw new Error(out || "up did not start")
    await new Promise((r) => setTimeout(r, 50))
  }
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), new RegExp(`stopped openboard up \\(pid ${up.pid}\\)`))
  const exited = Date.now()
  while (up.exitCode === null && up.signalCode === null) {
    if (Date.now() - exited > 8000) break
    await new Promise((r) => setTimeout(r, 30))
  }
  assert.equal(alive(up.pid!), false)
})

test("stop does not signal an unrelated node main.js up in the board directory", async (t) => {
  const b = board()
  t.after(b.done)
  const script = join(b.dir, "main.js")
  writeFileSync(script, "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000)\n")
  const other = spawn(process.execPath, [script, "up"], { cwd: b.dir, stdio: "ignore" })
  t.after(() => other.kill("SIGKILL"))
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), /nothing running/)
  assert.equal(alive(other.pid!), true)
})

test("stop finds a web-only up started from a git subdirectory or linked worktree", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  const git = (cwd: string, args: string[]) => spawnSync("git", args, { cwd, env: gitEnv() })
  git(p.dir, ["init", "-q"])
  git(p.dir, ["config", "user.email", "t@example.invalid"])
  git(p.dir, ["config", "user.name", "t"])
  writeFileSync(join(p.dir, "README"), "x\n")
  git(p.dir, ["add", "README"])
  git(p.dir, ["commit", "-qm", "init"])
  assert.equal(p.cli(["init"]).code, 0)
  const main = join(ROOT, "src/main.ts")
  const startUp = async (cwd: string) => {
    let out = ""
    const up = spawn(process.execPath, [main, "up", "--port", "0", "--no-opencode"], { cwd, stdio: ["ignore", "pipe", "pipe"] })
    up.stdout?.setEncoding("utf8")
    up.stderr?.setEncoding("utf8")
    up.stdout?.on("data", (c) => { out += c })
    up.stderr?.on("data", (c) => { out += c })
    const began = Date.now()
    while (!/Ctrl\+C stops the web page/.test(out)) {
      if (up.exitCode !== null || Date.now() - began > 15000) throw new Error(out || "up did not start")
      await new Promise((r) => setTimeout(r, 30))
    }
    return up
  }
  const sub = join(p.dir, "nested")
  mkdirSync(sub)
  const fromSub = await startUp(sub)
  t.after(() => fromSub.kill("SIGKILL"))
  const lines: string[] = []
  assert.equal(await run(["stop"], p.dir, (s) => lines.push(s), (s) => lines.push(s)), 0)
  assert.match(lines.join("\n"), new RegExp(`stopped openboard up \\(pid ${fromSub.pid}\\)`))
  const left = Date.now()
  while (alive(fromSub.pid!) && Date.now() - left < 8000) await new Promise((r) => setTimeout(r, 30))
  assert.equal(alive(fromSub.pid!), false)
  const wt = mkdtempSync(join(tmpdir(), "ob-stop-wt-"))
  t.after(() => rmSync(wt, { recursive: true, force: true }))
  assert.equal(git(p.dir, ["worktree", "add", "-b", "board/stop-wt", wt, "HEAD"]).status, 0)
  const fromWt = await startUp(wt)
  t.after(() => fromWt.kill("SIGKILL"))
  lines.length = 0
  assert.equal(await run(["stop"], p.dir, (s) => lines.push(s), (s) => lines.push(s)), 0)
  assert.match(lines.join("\n"), new RegExp(`stopped openboard up \\(pid ${fromWt.pid}\\)`))
  const leftWt = Date.now()
  while (alive(fromWt.pid!) && Date.now() - leftWt < 8000) await new Promise((r) => setTimeout(r, 30))
  assert.equal(alive(fromWt.pid!), false)
})

test("orphan cleanup waits for the child that still holds the journal", async (t) => {
  const b = board()
  t.after(b.done)
  const childFile = join(b.dir, "child-pid")
  const marker = join(b.dir, "child-term")
  const wrapper = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const child = spawn(process.execPath, ["-e", "const fs=require('node:fs'); process.on('SIGTERM', () => fs.writeFileSync(process.argv[1], '1')); setInterval(() => {}, 1000)", process.argv[2]], { detached: true, stdio: "ignore" });
    child.unref();
    fs.writeFileSync(process.argv[1], String(child.pid));
    process.on("SIGTERM", () => process.exit(0));
    setInterval(() => {}, 1000);
  `, childFile, marker], { stdio: "ignore" })
  t.after(async () => {
    if (wrapper.exitCode === null && wrapper.signalCode === null) {
      const exited = once(wrapper, "exit")
      wrapper.kill("SIGKILL")
      await exited
    }
    await killFixtureChildren(marker)
  })
  const began = Date.now()
  while (!existsSync(childFile)) {
    if (Date.now() - began > 5000) throw new Error("wrapper child did not start")
    await new Promise((r) => setTimeout(r, 20))
  }
  const childPid = Number(readFileSync(childFile, "utf8"))
  mkdirSync(join(b.dir, ".board/log"), { recursive: true })
  writeFileSync(join(b.dir, ".board/log/.lock"), JSON.stringify({ pid: childPid, start: processStart(childPid), id: "child" }))
  b.record(wrapper, { pid: 2 ** 22, start: "gone" })
  const reap = reapOrphanedServe(join(b.dir, ".board"))
  const exited = Date.now()
  while (alive(wrapper.pid!) && Date.now() - exited < 4000) await new Promise((r) => setTimeout(r, 20))
  assert.equal(alive(wrapper.pid!), false)
  assert.equal(alive(childPid), true)
  assert.equal(existsSync(b.recordFile), true)
  const stopped = await reap
  assert.equal(stopped?.pid, wrapper.pid)
  assert.equal(alive(childPid), false)
  assert.equal(existsSync(b.recordFile), false)
})

test("orphan cleanup keeps a serve record written while it waits", async (t) => {
  const b = board()
  t.after(b.done)
  const marker = join(b.dir, "termed")
  const ready = join(b.dir, "serve-ready")
  const serve = spawn(process.execPath, ["-e", "const fs=require('node:fs'); fs.writeFileSync(process.argv[2], '1'); process.on('SIGTERM', () => { fs.writeFileSync(process.argv[1], '1') }); setInterval(() => {}, 1000)", marker, ready], { stdio: "ignore", detached: true })
  serve.unref()
  t.after(() => serve.kill("SIGKILL"))
  const readyAt = Date.now()
  while (!existsSync(ready)) {
    if (Date.now() - readyAt > 4000) throw new Error("serve did not start")
    await new Promise((r) => setTimeout(r, 20))
  }
  b.record(serve, { pid: 2 ** 22, start: "gone" })
  const other = spawnProc("opencode", "serve")
  t.after(() => other.kill("SIGKILL"))
  const reap = reapOrphanedServe(join(b.dir, ".board"))
  const began = Date.now()
  while (!existsSync(marker)) {
    if (Date.now() - began > 4000) throw new Error("reaper did not signal")
    await new Promise((r) => setTimeout(r, 20))
  }
  const boardDir = join(b.dir, ".board")
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "-e", `
      import { writeServeRecord } from ${JSON.stringify(fileURLToPath(new URL("../src/stop.ts", import.meta.url)))};
      writeServeRecord(process.env.DIR, { pid: Number(process.env.PID), port: 2 });
    `], { env: { ...process.env, DIR: boardDir, PID: String(other.pid) } })
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`write exited ${code}`)))
  })
  const stopped = await reap
  assert.equal(stopped?.pid, serve.pid)
  assert.equal(alive(serve.pid!), false)
  assert.equal(alive(other.pid!), true)
  assert.equal(existsSync(b.recordFile), true)
  assert.match(readFileSync(b.recordFile, "utf8"), new RegExp(`"pid":${other.pid}`))
})

test("stop stops the board up and leaves a foreign holder unless --force", async (t) => {
  const main = join(ROOT, "src/main.ts")
  const startUp = async (dir: string) => {
    let out = ""
    const up = spawn(process.execPath, [main, "up", "--port", "0", "--no-opencode"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] })
    up.stdout?.setEncoding("utf8")
    up.stderr?.setEncoding("utf8")
    up.stdout?.on("data", (c) => { out += c })
    up.stderr?.on("data", (c) => { out += c })
    const began = Date.now()
    while (!/Ctrl\+C stops the web page/.test(out)) {
      if (up.exitCode !== null || Date.now() - began > 15000) throw new Error(out || "up did not start")
      await new Promise((r) => setTimeout(r, 30))
    }
    return up
  }
  const b = board()
  t.after(b.done)
  const up = await startUp(b.dir)
  t.after(() => up.kill("SIGKILL"))
  const foreign = spawnProc("opencode", "serve", "--service")
  t.after(() => foreign.kill("SIGKILL"))
  b.lock(foreign)
  const refused = await b.stop()
  assert.equal(refused.code, 1)
  assert.match(refused.text(), new RegExp(`stopped openboard up \\(pid ${up.pid}\\)`))
  assert.match(refused.text(), /did not start it/)
  assert.equal(alive(up.pid!), false)
  assert.equal(alive(foreign.pid!), true)
  const again = board()
  t.after(again.done)
  const up2 = await startUp(again.dir)
  t.after(() => up2.kill("SIGKILL"))
  const foreign2 = spawnProc("opencode", "serve", "--service")
  t.after(() => foreign2.kill("SIGKILL"))
  again.lock(foreign2)
  const forced = await again.stop("--force")
  assert.equal(forced.code, 0, forced.text())
  assert.match(forced.text(), new RegExp(`stopped openboard up \\(pid ${up2.pid}\\)`))
  assert.match(forced.text(), new RegExp(`stopped pid ${foreign2.pid}`))
  assert.equal(alive(up2.pid!), false)
  assert.equal(alive(foreign2.pid!), false)
})

test("stop --force does not deliver a signal after the holder pid is reused", async (t) => {
  const dir = tmp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = join(dir, "race.mts")
  writeFileSync(script, `
    import { spawn } from "node:child_process";
    import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { processStart } from ${JSON.stringify(fileURLToPath(new URL("../src/lock.ts", import.meta.url)))};
    import { stopBoard } from ${JSON.stringify(fileURLToPath(new URL("../src/stop.ts", import.meta.url)))};
    const board = join(${JSON.stringify(dir)}, "board");
    const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
    holder.unref();
    if (!holder.pid) process.exit(2);
    const start = processStart(holder.pid);
    if (!start) process.exit(3);
    mkdirSync(join(board, "log"), { recursive: true });
    writeFileSync(join(board, "log", ".lock"), JSON.stringify({ pid: holder.pid, start, id: "holder" }));
    let probes = 0;
    const orig = process.kill;
    process.kill = ((pid, sig) => {
      if (pid === holder.pid && sig === 0) {
        probes++;
        if (probes >= 3) {
          try { orig.call(process, pid, "SIGKILL"); } catch { /* already gone */ }
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline) {
            try { readFileSync("/proc/" + pid + "/stat"); } catch { break; }
          }
        }
      }
      if (pid === holder.pid && (sig === "SIGTERM" || sig === "SIGKILL")) {
        console.log("SIGNALLED");
        return true;
      }
      return orig.call(process, pid, sig);
    });
    const code = await stopBoard(board, true, () => {}, (s) => console.error(s));
    console.log("code", code, "probes", probes);
    try { orig.call(process, holder.pid, "SIGKILL"); } catch { /* gone */ }
  `)
  const runRace = spawn(process.execPath, ["--experimental-strip-types", script], { stdio: ["ignore", "pipe", "pipe"] })
  let out = ""
  runRace.stdout?.setEncoding("utf8")
  runRace.stderr?.setEncoding("utf8")
  runRace.stdout?.on("data", (c) => { out += c })
  runRace.stderr?.on("data", (c) => { out += c })
  const exit = await new Promise<number | null>((resolve) => runRace.once("exit", resolve))
  assert.equal(exit, 0, out)
  assert.doesNotMatch(out, /SIGNALLED/)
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
