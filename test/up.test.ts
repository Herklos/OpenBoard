import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { acquireLock, readLock } from "../src/lock.ts"
import { ROOT, tmp, tmpProject } from "./helpers.ts"

const main = join(ROOT, "src/main.ts")
const lockMod = fileURLToPath(new URL("../src/lock.ts", import.meta.url))

function fakeOpencode(dir: string, mode: "lock" | "nolock" = "lock"): string {
  const script = join(dir, mode === "lock" ? "fake-opencode.ts" : "fake-opencode-nolock.ts")
  const body = mode === "lock"
    ? `import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { acquireLock } from ${JSON.stringify(lockMod)};
const logDir = join(process.cwd(), ".board/log");
mkdirSync(logDir, { recursive: true });
const lock = acquireLock(logDir);
process.on("SIGTERM", () => { lock.release(); process.exit(0); });
process.on("SIGINT", () => { lock.release(); process.exit(0); });
setInterval(() => {}, 1e9);
`
    : `process.on("SIGTERM", () => process.exit(0));
setInterval(() => {}, 1e9);
`
  writeFileSync(script, body)
  const wrapper = join(dir, mode === "lock" ? "fake-opencode" : "fake-opencode-nolock")
  writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
  chmodSync(wrapper, 0o755)
  return wrapper
}

function runUp(cwd: string, args: string[], env: Record<string, string> = {}): { child: ChildProcess; out: () => string } {
  let out = ""
  const child = spawn(process.execPath, [main, "up", "--port", "0", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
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

test("openboard up spawns fake opencode, prints the status block, and SIGTERM releases the lock", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" })
  await waitFor(() => /web: http:\/\//.test(out()) && /opencode: pid /.test(out()))
  assert.match(out(), /opencode: pid \d+ on http:\/\/127\.0\.0\.1:\d+ \(started by openboard up\)/)
  assert.match(out(), /web: http:\/\/127\.0\.0\.1:\d+/)
  assert.match(out(), /Ctrl\+C stops both/)
  assert.ok(readLock(join(p.dir, ".board/log")))
  const pidMatch = /opencode: pid (\d+)/.exec(out())
  assert.ok(pidMatch)
  const ocPid = Number(pidMatch[1])
  child.kill("SIGTERM")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
  await waitFor(() => readLock(join(p.dir, ".board/log")) === undefined)
  try { process.kill(ocPid, 0); assert.fail("child still alive") } catch { /* expected */ }

  const again = runUp(p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" })
  t.after(() => { try { again.child.kill("SIGTERM") } catch { /* gone */ } })
  await waitFor(() => /web: http:\/\//.test(again.out()) && /opencode: pid /.test(again.out()))
  assert.match(again.out(), /opencode: pid \d+ on http:\/\/127\.0\.0\.1:\d+ \(started by openboard up\)/)
  assert.doesNotMatch(again.out(), /already running here/)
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
  mkdirSync(join(p.dir, ".board/log"), { recursive: true })
  const held = acquireLock(join(p.dir, ".board/log"))
  t.after(() => held.release())
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(p.dir, [], { OPENBOARD_OPENCODE_BIN: bin })
  await waitFor(() => /already running here/.test(out()) && /web: http:\/\//.test(out()))
  assert.match(out(), new RegExp(`opencode: already running here \\(pid ${held.owner.pid}`))
  assert.match(out(), /Ctrl\+C stops the web page; the existing opencode keeps running/)
  child.kill("SIGTERM")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
  assert.equal(readLock(join(p.dir, ".board/log"))?.id, held.owner.id)
})

test("openboard up with a missing binary exits 1", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const missing = join(tmp(), "no-such-opencode-bin")
  const { child, out } = runUp(p.dir, [], { OPENBOARD_OPENCODE_BIN: missing, OPENBOARD_UP_TIMEOUT_MS: "2000" })
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 1)
  assert.match(out(), /opencode not found: install opencode or set OPENBOARD_OPENCODE_BIN/)
})

test("openboard up times out when the child never takes the lock", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const bin = fakeOpencode(p.dir, "nolock")
  const { child, out } = runUp(p.dir, [], { OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "1500" })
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
  const { child, out } = runUp(p.dir, ["--host", "0.0.0.0", "--allow-lan"], {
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
  const { child, out } = runUp(p.dir, ["--token-file", ".board/token"], {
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

test("openboard up prints a plugin drift warning and keeps running", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init"]).code, 0)
  const installPath = join(p.dir, ".board/install.json")
  const install = JSON.parse(readFileSync(installPath, "utf8"))
  install.version = "0.0.1"
  writeFileSync(installPath, JSON.stringify(install, null, 2) + "\n")
  const bin = fakeOpencode(p.dir)
  const { child, out } = runUp(p.dir, ["--no-opencode"], { OPENBOARD_OPENCODE_BIN: bin })
  await waitFor(() => /web: http:\/\//.test(out()))
  assert.match(out(), /warning: this project's OpenBoard plugin is 0\.0\.1, the CLI is .+\. Run openboard doctor --fix, then restart openboard up\./)
  child.kill("SIGTERM")
  await waitFor(() => child.exitCode !== null || child.signalCode !== null)
  assert.equal(child.exitCode, 0)
})
