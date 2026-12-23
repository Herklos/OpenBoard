import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { loadConfig } from "../src/config.ts"
import { acquireLock, processStart, readLock } from "../src/lock.ts"
import { appendActivity, readActivity } from "../src/activity.ts"
import { mergeFeed } from "../src/web/feed.ts"
import { renderWorking, workingNow } from "../src/web/live.ts"
import { Board } from "../src/store.ts"
import { opencodeServeEnv, runOpencodeReload } from "../src/up.ts"
import { fixturePids, killFixtureChildren, ROOT, tmp, tmpProject } from "./helpers.ts"

const main = join(ROOT, "src/main.ts")
const lockMod = fileURLToPath(new URL("../src/lock.ts", import.meta.url))

function fakeOpencode(dir: string, mode: "lock" | "nolock" = "lock"): string {
  const script = join(dir, mode === "lock" ? "fake-opencode.ts" : "fake-opencode-nolock.ts")
  const body = mode === "lock"
    ? `import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { acquireLock } from ${JSON.stringify(lockMod)};
if (process.argv[2] !== "serve") process.exit(1);
const logDir = join(process.cwd(), ".board/log");
mkdirSync(logDir, { recursive: true });
const lock = acquireLock(logDir);
process.on("SIGTERM", () => { lock.release(); process.exit(0); });
process.on("SIGINT", () => { lock.release(); process.exit(0); });
setInterval(() => {}, 1e9);
`
    : `if (process.argv[2] !== "serve") process.exit(1);
process.on("SIGTERM", () => process.exit(0));
setInterval(() => {}, 1e9);
`
  writeFileSync(script, body)
  const wrapper = join(dir, mode === "lock" ? "fake-opencode" : "fake-opencode-nolock")
  writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
  chmodSync(wrapper, 0o755)
  return wrapper
}

function runUp(t: TestContext, cwd: string, args: string[], env: Record<string, string> = {}): { child: ChildProcess; out: () => string } {
  let out = ""
  const child = spawn(process.execPath, [main, "up", "--port", "0", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  t.after(async () => {
    child.kill("SIGKILL")
    await waitFor(() => child.exitCode !== null || child.signalCode !== null || child.pid === undefined)
    const bin = env.OPENBOARD_OPENCODE_BIN
    if (bin) await killFixtureChildren(bin, bin + ".ts")
  })
  child.stdout?.setEncoding("utf8")
  child.stderr?.setEncoding("utf8")
  child.stdout?.on("data", (c) => { out += c })
  child.stderr?.on("data", (c) => { out += c })
  return { child, out: () => out }
}

async function waitFor(pred: () => boolean, ms = 15_000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error("timeout waiting")
    await new Promise((r) => setTimeout(r, 50))
  }
}

test("opencode serve does not inherit OPENBOARD_PROXY_TOKEN", () => {
  const env = opencodeServeEnv({ ...process.env, OPENBOARD_PROXY_TOKEN: "sekret", OPENCODE_SERVER_PASSWORD: "old" }, "next")
  assert.equal(env.OPENBOARD_PROXY_TOKEN, undefined)
  assert.equal(env.OPENCODE_SERVER_PASSWORD, "next")
  assert.equal(env.PATH, process.env.PATH)
})

test("openboard up spawns fake opencode, prints the status block, and SIGTERM releases the lock", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" })
  await waitFor(() => /Ctrl\+C stops both/.test(out()))
  assert.match(out(), /opencode: pid \d+ on http:\/\/127\.0\.0\.1:\d+ \(started by openboard up\)/)
  assert.match(out(), /web: http:\/\/127\.0\.0\.1:\d+/)
  assert.doesNotMatch(out(), /^  waiting:/m)
  assert.ok(readLock(join(p.dir, ".board/log")))
  const pidMatch = /opencode: pid (\d+)/.exec(out())
  assert.ok(pidMatch)
  const ocPid = Number(pidMatch[1])
  const boardDir = join(p.dir, ".board")
  appendActivity(boardDir, { type: "start", session: "s-stopped", role: "planner" }, new Date())
  child.kill("SIGTERM")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
  await waitFor(() => readLock(join(p.dir, ".board/log")) === undefined)
  try { process.kill(ocPid, 0); assert.fail("child still alive") } catch { /* expected */ }

  assert.equal(readActivity(boardDir, { session: "s-stopped" }).at(-1)?.outcome, "interrupted")

  const now = new Date()
  appendActivity(boardDir, { type: "start", session: "s-interrupted", role: "builder" }, now)
  appendActivity(boardDir, { type: "start", session: "s-done", role: "reviewer" }, now)
  appendActivity(boardDir, { type: "end", session: "s-done", role: "reviewer", outcome: "done" }, now)
  const again = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" })
  await waitFor(() => /web: http:\/\//.test(again.out()) && /opencode: pid /.test(again.out()))
  assert.match(again.out(), /opencode: pid \d+ on http:\/\/127\.0\.0\.1:\d+ \(started by openboard up\)/)
  assert.doesNotMatch(again.out(), /already running here/)
  const activity = readActivity(boardDir)
  assert.deepEqual(activity.filter((row) => row.type === "end").map((row) => [row.session, row.outcome]),
    [["s-stopped", "interrupted"], ["s-done", "done"], ["s-interrupted", "interrupted"]])
  assert.match(mergeFeed([], activity).find((row) => row.session === "s-interrupted")!.sentence, /interrupted/)
  const working = renderWorking(workingNow(activity, { now: Date.now(), showText: false, titles: {}, waiting: [] }))
  assert.match(working, /interrupted/)
  assert.doesNotMatch(working, /work-live/)

  const secondPid = Number(/opencode: pid (\d+)/.exec(again.out())![1])
  assert.notEqual(secondPid, ocPid)
  assert.ok(readLock(join(p.dir, ".board/log")))
  again.child.kill("SIGTERM")
  await waitFor(() => again.child.exitCode !== null || again.child.signalCode !== null)
  assert.equal(again.child.exitCode, 0)
  await waitFor(() => readLock(join(p.dir, ".board/log")) === undefined)
})

test("openboard up with an existing lock holder does not spawn and does not signal the holder", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.file({ kind: "spec_row", title: "Queued work" }, "planner")
  board.close()
  mkdirSync(join(p.dir, ".board/log"), { recursive: true })
  const held = acquireLock(join(p.dir, ".board/log"))
  t.after(() => held.release())
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_RUNNER: "0" })
  await waitFor(() => out().includes("Ctrl+C stops the web page"))
  assert.match(out(), new RegExp(`opencode: already running here \\(pid ${held.owner.pid}`))
  assert.match(out(), /web: http:\/\//)
  assert.match(out(), /Ctrl\+C stops the web page; the existing opencode keeps running/)
  assert.deepEqual(out().match(/^  waiting:.*$/gm), ["  waiting: runner off (disabled by OPENBOARD_RUNNER=0)"])
  child.kill("SIGTERM")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
  assert.equal(readLock(join(p.dir, ".board/log"))?.id, held.owner.id)
})

test("opencode reload uses OPENBOARD_OPENCODE_BIN, times out, and does not throw", () => {
  const dir = tmp()
  const bin = join(dir, "opencode")
  const log = join(dir, "ran")
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\nexit 0\n`)
  chmodSync(bin, 0o755)
  assert.equal(runOpencodeReload({ ...process.env, OPENBOARD_OPENCODE_BIN: bin }), true)
  assert.equal(readFileSync(log, "utf8").trim(), "reload")
  writeFileSync(bin, "#!/bin/sh\nexit 1\n")
  assert.equal(runOpencodeReload({ ...process.env, OPENBOARD_OPENCODE_BIN: bin }), false)
  assert.equal(runOpencodeReload({ ...process.env, OPENBOARD_OPENCODE_BIN: join(dir, "missing") }), false)
  writeFileSync(bin, "#!/bin/sh\nexec sleep 30\n")
  assert.equal(runOpencodeReload({ ...process.env, OPENBOARD_OPENCODE_BIN: bin }, 200), false)
})

test("openboard up refuses a foreign opencode that holds the journal", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const help = join(p.dir, "opencode-help")
  writeFileSync(help, "#!/bin/sh\nif [ \"$1\" = \"--help\" ]; then echo 'service stop'; exit 0; fi\nexit 1\n")
  chmodSync(help, 0o755)
  const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)", "opencode", "serve", "--service"], { stdio: "ignore" })
  t.after(() => holder.kill("SIGKILL"))
  const start = processStart(holder.pid!)
  assert.ok(start)
  mkdirSync(join(p.dir, ".board/log"), { recursive: true })
  writeFileSync(join(p.dir, ".board/log/.lock"), JSON.stringify({ pid: holder.pid, start, id: "service" }))
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: help, OPENBOARD_RUNNER: "0" })
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 1)
  const text = out()
  assert.match(text, new RegExp(`pid ${holder.pid}`))
  assert.match(text, /opencode serve --service/)
  assert.match(text, /openboard stop --force stops it/)
  assert.match(text, /opencode service stop/)
  assert.doesNotMatch(text, /web: http/)
  const lines = text.trim().split("\n").filter((l) => l && !l.startsWith("warning:") && !/NO_COLOR|trace-warnings/.test(l))
  assert.equal(lines.length, 1, text)
  assert.equal(readLock(join(p.dir, ".board/log"))?.id, "service")
  const generic = join(p.dir, "opencode-missing")
  const doctor = p.cli(["doctor"], { OPENBOARD_OPENCODE_BIN: generic })
  assert.match(doctor.out, new RegExp(`pid ${holder.pid}`))
  assert.match(doctor.out, /opencode serve --service/)
  assert.match(doctor.out, /openboard stop --force/)
  assert.match(doctor.out, /stop the opencode service/)
  assert.doesNotMatch(doctor.out, /opencode service stop/)
})

test("openboard up with a missing binary exits 1", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const missing = join(tmp(), "no-such-opencode-bin")
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: missing, OPENBOARD_UP_TIMEOUT_MS: "2000" })
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 1)
  assert.match(out(), /opencode not found: install opencode or set OPENBOARD_OPENCODE_BIN/)
})

test("openboard up times out when the child never takes the lock", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const bin = fakeOpencode(p.dir, "nolock")
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "1500" })
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, 10_000)
  assert.equal(child.exitCode, 1)
  assert.match(out(), /opencode did not take the board within \d+s/)
  assert.equal(readLock(join(p.dir, ".board/log")), undefined)
})

test("openboard up with --host 0.0.0.0 without --read-only exits and releases the lock", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(t, p.dir, ["--host", "0.0.0.0", "--allow-lan"], {
    OPENBOARD_OPENCODE_BIN: bin,
    OPENBOARD_UP_TIMEOUT_MS: "10000",
  })
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, 10_000)
  assert.equal(child.exitCode, 1)
  assert.match(out(), /--read-only.*non-loopback/)
  assert.equal(readLock(join(p.dir, ".board/log")), undefined)
  const pidMatch = /opencode: pid (\d+)/.exec(out())
  if (pidMatch) {
    const ocPid = Number(pidMatch[1])
    try { process.kill(ocPid, 0); assert.fail("child still alive") } catch { /* expected */ }
  }
})

test("openboard up with --token-file inside .board/ exits after spawn and releases the lock", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(t, p.dir, ["--token-file", ".board/token"], {
    OPENBOARD_OPENCODE_BIN: bin,
    OPENBOARD_UP_TIMEOUT_MS: "10000",
  })
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, 10_000)
  assert.notEqual(child.exitCode, 0)
  assert.match(out(), /Refusing a token file inside \.board\/\./)
  assert.equal(readLock(join(p.dir, ".board/log")), undefined)
  const pidMatch = /opencode: pid (\d+)/.exec(out())
  assert.ok(pidMatch)
  const ocPid = Number(pidMatch[1])
  try { process.kill(ocPid, 0); assert.fail("child still alive") } catch { /* expected */ }
})

test("a provider only in a non-role agent file is not checked by doctor or up", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  writeFileSync(join(p.dir, ".opencode/agents/note-taker.md"), "---\nmodel: groq/llama-3.3-70b-versatile\n---\n")
  const home = tmp()
  const key = "sk-SENTINEL-groq-do-not-print"
  const isolated = {
    HOME: home,
    XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home,
    XDG_STATE_HOME: home,
    GROQ_API_KEY: key,
    PATH: "/usr/bin:/bin",
  }
  const doctor = p.cli(["doctor"], isolated)
  assert.equal(doctor.out.includes(key), false)
  assert.doesNotMatch(doctor.out, /groq credential/)
  const bin = fakeOpencode(p.dir)
  const started = runUp(t, p.dir, [], { ...isolated, OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" })
  await waitFor(() => /Ctrl\+C stops both/.test(started.out()))
  assert.equal(started.out().includes(key), false)
  assert.doesNotMatch(started.out(), /groq credential/)
})

test("openboard up skips the model warning when the configured model check is off", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const planner = join(p.dir, ".opencode/agents/planner.md")
  writeFileSync(planner, readFileSync(planner, "utf8").replace(/^model:.*$/m, "model: xai/grok-0-missing"))
  const script = join(p.dir, "oc-models.ts")
  writeFileSync(script, `import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { acquireLock } from ${JSON.stringify(lockMod)};
if (process.argv[2] !== "serve") process.exit(1);
const logDir = join(process.cwd(), ".board/log");
mkdirSync(logDir, { recursive: true });
const lock = acquireLock(logDir);
process.on("SIGTERM", () => { lock.release(); process.exit(0); });
process.on("SIGINT", () => { lock.release(); process.exit(0); });
setInterval(() => {}, 1e9);
`)
  const bin = join(p.dir, "oc-models")
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "models" ]; then printf 'xai/grok-4.5\\n'; exit 0; fi\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
  chmodSync(bin, 0o755)
  const config = join(p.dir, ".board/config.yaml")
  const on = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" })
  await waitFor(() => /Ctrl\+C stops both/.test(on.out()))
  assert.match(on.out(), /role planner: xai\/grok-0-missing is not offered by opencode/)
  on.child.kill("SIGTERM")
  await waitFor(() => on.child.exitCode !== null || on.child.signalCode !== null)
  writeFileSync(config, readFileSync(config, "utf8").replace(/require_configured_model:\s*\S+/, "require_configured_model: false"))
  const off = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" })
  await waitFor(() => /Ctrl\+C stops both/.test(off.out()))
  assert.doesNotMatch(off.out(), /is not offered by opencode/)
  off.child.kill("SIGTERM")
})

test("openboard up exits 0 when SIGTERM arrives with the web line", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const bin = fakeOpencode(p.dir)
  for (let i = 0; i < 5; i++) {
    const { child, out } = runUp(t, p.dir, ["--no-opencode"], { OPENBOARD_OPENCODE_BIN: bin })
    const stop = () => {
      if (!/web: http:\/\//.test(out())) return
      child.stdout?.off("data", stop)
      child.stderr?.off("data", stop)
      child.kill("SIGTERM")
    }
    child.stdout?.on("data", stop)
    child.stderr?.on("data", stop)
    stop()
    await waitFor(() => child.exitCode !== null || child.signalCode !== null)
    assert.equal(child.signalCode, null, out())
    assert.equal(child.exitCode, 0, out())
  }
})

test("openboard up prints a plugin drift warning and keeps running", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const installPath = join(p.dir, ".board/install.json")
  const install = JSON.parse(readFileSync(installPath, "utf8"))
  install.version = "0.0.1"
  writeFileSync(installPath, JSON.stringify(install, null, 2) + "\n")
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(t, p.dir, ["--no-opencode"], { OPENBOARD_OPENCODE_BIN: bin })
  await waitFor(() => /web: http:\/\//.test(out()))
  assert.match(out(), /warning: this project's OpenBoard plugin is 0\.0\.1, the CLI is .+\. Run openboard doctor --fix, then restart openboard up\./)
  child.kill("SIGTERM")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
})

test("openboard up streams journal events and reports SIGINT shutdown", async (t) => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_LOG: "verbose" })
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  await waitFor(() => out().includes("Ctrl+C stops both"))
  const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
  assert.ok(out().includes(`OpenBoard ${version} · ${basename(p.dir)}\n`))
  assert.match(out(), /^OpenBoard \S+ · .+\n  domains +.+\n  models +.+\n  runner +.+\n.*opencode: pid /m)
  const token = /#t=([^\s]+)/.exec(out())?.[1]
  assert.ok(token)
  const ts = new Date().toISOString()
  appendFileSync(p.log, [
    { ts, type: "runner_started", data: { role: "builder", session: "ses_fake" } },
    { ts, type: "runner_stopped", data: { role: "builder", session: "ses_fake", steps: 14, outcome: "advanced" } },
    { ts, type: "filed", data: { id: "T-1", kind: "task", title: `token ${token}` } },
  ].map((e) => JSON.stringify(e) + "\n").join(""))
  await waitFor(() => out().includes("filed T-1"))
  assert.equal(out().split(token).length, 2)
  assert.match(out(), /runner +builder started \(ses_fake\)/)
  assert.match(out(), /runner +builder done · advanced · 14 steps · 0s/)
  child.kill("SIGINT")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
  assert.match(out(), /up +stopping: web closed/)
  assert.match(out(), /up +stopping opencode \(pid \d+\)…/)
  assert.match(out(), /up +stopped in [\d.]+s/)
})

test("up logging flags override the environment and are exclusive to up", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  assert.match(p.cli(["up", "--quiet", "--verbose"]).out, /cannot be combined/)
  assert.match(p.cli(["web", "--quiet"]).out, /Unknown flag --quiet/)
  const { child, out } = runUp(t, p.dir, ["--quiet", "--no-opencode"], { OPENBOARD_LOG: "verbose" })
  await waitFor(() => out().includes("Ctrl+C stops the web page"))
  child.kill("SIGTERM")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
  assert.doesNotMatch(out(), /^OpenBoard |  (domains|models|runner|stopping|stopped) /m)
})

const gone = (pid: number) => { try { process.kill(pid, 0); return false } catch { return true } }

test("a killed up does not leave its detached fake opencode running", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const script = join(p.dir, "fake-opencode.ts")
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" })
  await waitFor(() => /opencode: pid (\d+)/.test(out()))
  child.kill("SIGKILL")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.ok(fixturePids(script).length > 0)
  t.after(() => assert.deepEqual(fixturePids(script), []))
})

test("openboard up stops opencode when startup fails after the serve is spawned", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const pidFile = join(p.dir, "oc.pid")
  const script = join(p.dir, "fake-opencode-eisdir.ts")
  writeFileSync(script, `import { writeFileSync } from "node:fs"; if (process.argv[3] !== "serve") process.exit(1); writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1e9);\n`)
  const bin = join(p.dir, "fake-opencode-eisdir")
  writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(pidFile)} "$@"\n`)
  chmodSync(bin, 0o755)
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "8000" })
  const spawned = Date.now()
  while (!existsSync(pidFile) || !existsSync(join(p.dir, ".board/state/up-serve.json"))) {
    if (child.exitCode !== null || Date.now() - spawned > 8000) throw new Error(out() || "serve did not start")
    await new Promise((r) => setTimeout(r, 30))
  }
  const oc = Number(readFileSync(pidFile, "utf8"))
  mkdirSync(join(p.dir, ".board/log/.lock"), { recursive: true })
  const began = Date.now()
  while (child.exitCode === null && child.signalCode === null) {
    if (Date.now() - began > 8000) break
    await new Promise((r) => setTimeout(r, 30))
  }
  assert.notEqual(child.exitCode, null, out())
  assert.match(out(), /EISDIR/)
  let gone = false
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    try { process.kill(oc, 0) } catch { gone = true; break }
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.equal(gone, true)
  assert.equal(existsSync(join(p.dir, ".board/state/up-serve.json")), false)
})

test("openboard up stops its opencode when the terminal closes (SIGHUP)", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const { child, out } = runUp(t, p.dir, [], { OPENBOARD_OPENCODE_BIN: fakeOpencode(p.dir), OPENBOARD_UP_TIMEOUT_MS: "10000" })
  await waitFor(() => /Ctrl\+C stops both/.test(out()))
  const ocPid = Number(/opencode: pid (\d+)/.exec(out())![1])
  child.kill("SIGHUP")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
  assert.ok(gone(ocPid))
  assert.equal(readLock(join(p.dir, ".board/log")), undefined)
  assert.equal(existsSync(join(p.dir, ".board/state/up-serve.json")), false)
})

test("openboard up stops an opencode left behind by a killed up before it starts its own", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const env = { OPENBOARD_OPENCODE_BIN: fakeOpencode(p.dir), OPENBOARD_UP_TIMEOUT_MS: "10000" }
  const first = runUp(t, p.dir, [], env)
  await waitFor(() => /Ctrl\+C stops both/.test(first.out()))
  const orphan = Number(/opencode: pid (\d+)/.exec(first.out())![1])
  first.child.kill("SIGKILL")
  await waitFor(() => first.child.exitCode !== null || first.child.signalCode !== null)
  assert.equal(gone(orphan), false)
  const second = runUp(t, p.dir, [], env)
  await waitFor(() => /Ctrl\+C stops both/.test(second.out()))
  assert.match(second.out(), new RegExp(`stopped orphaned opencode serve \\(pid ${orphan}`))
  assert.ok(gone(orphan))
  assert.doesNotMatch(second.out(), /already running here/)
  second.child.kill("SIGTERM")
  await waitFor(() => second.child.exitCode !== null || second.child.signalCode !== null)
  assert.equal(second.child.exitCode, 0)
})
