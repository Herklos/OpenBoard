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

test("stop with nothing running says so and exits 0", async (t) => {
  const b = board()
  t.after(b.done)
  const r = await b.stop()
  assert.equal(r.code, 0)
  assert.match(r.text(), /nothing running/)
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
