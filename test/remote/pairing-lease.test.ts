import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import {  tmpProject , shellLeaseRegistry } from "../helpers.ts"

const { ensurePairingStateDir, passwdHome, recordActiveShell } = await import("../../src/web/remote/pair-runtime.ts")
const { startWeb } = await import("../../src/web/server.ts")
const { PairingManager, PAIR_MAX_FAILURES, PAIR_RATE_LIMIT } = await import("../../src/web/remote/pairing.ts")
const TMP = realpathSync(tmpdir())
const SERVER = join(process.cwd(), "src/web/server.ts")
const RUNTIME = join(process.cwd(), "src/web/remote/pair-runtime.ts")

function project() {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  return p
}

function fresh() {
  return mkdtempSync(join(TMP, "openboard-lease-"))
}

function runChild(home: string, code: string, env: Record<string, string>): Promise<{ status: number | null; out: string; err: string }> {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code], {
    env: { ...process.env, HOME: home, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  return collect(child)
}

function collect(child: ChildProcess): Promise<{ status: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout?.on("data", (chunk) => out.push(chunk))
    child.stderr?.on("data", (chunk) => err.push(chunk))
    child.once("error", reject)
    child.once("exit", (status) => resolve({ status, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }))
  })
}

describe("pairing registry and shell leases", { concurrency: 1 }, () => {
  test("a live shell blocks a new custom state dir until it drains, and the default root stays allowed", () => {
    const p = project()
    const regDir = fresh()
    mkdirSync(regDir, { recursive: true, mode: 0o700 })
    const custom = join(fresh(), "custom-state")
    mkdirSync(custom, { recursive: true, mode: 0o700 })
    const unrelated = join(fresh(), "unrelated")
    mkdirSync(unrelated, { recursive: true, mode: 0o700 })
    const home = passwdHome()
    assert.ok(home)
    const homeState = join(home, ".local", "state", "openboard")
    const covered = join(homeState, `lease-${process.pid}-${Date.now()}`)
    mkdirSync(covered, { recursive: true, mode: 0o700 })
    const release = recordActiveShell([unrelated], [unrelated], regDir)
    try {
      assert.throws(() => ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: regDir }), /active sandboxed shells must drain/)
      release()
      ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: regDir })
      const hold = recordActiveShell([homeState], [homeState], regDir)
      try {
        ensurePairingStateDir(p.dir, { stateDir: covered, registryParent: regDir })
      } finally {
        hold()
        rmSync(covered, { recursive: true, force: true })
      }
    } finally {
      release()
      rmSync(regDir, { recursive: true, force: true })
    }
  })

  test("two homes share one registry for the same board", async () => {
    const p = project()
    const homeA = fresh()
    const homeB = fresh()
    const homeC = fresh()
    const stateA = join(fresh(), "state-a")
    const stateB = join(fresh(), "state-b")
    mkdirSync(stateA, { recursive: true, mode: 0o700 })
    mkdirSync(stateB, { recursive: true, mode: 0o700 })
    const hold = `import { startWeb } from ${JSON.stringify(SERVER)}\nconst web = await startWeb({ root: process.env.OB_ROOT, host: "127.0.0.1", port: 0, stateDir: process.env.OB_STATE, registryParent: process.env.OB_REG })\nconsole.log(JSON.stringify({ port: web.port }))\nawait new Promise((resolve) => { process.once("SIGTERM", () => { void web.close().then(() => resolve(0)) }) })\n`
    const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", hold], {
      env: { ...process.env, HOME: homeA, OB_ROOT: p.dir, OB_STATE: stateA, OB_REG: shellLeaseRegistry() },
      stdio: ["ignore", "pipe", "pipe"],
    })
    const started = new Promise<void>((resolve, reject) => {
      let buf = ""
      const err: Buffer[] = []
      child.stderr?.on("data", (chunk) => err.push(chunk))
      child.stdout?.on("data", (chunk) => {
        buf += chunk.toString()
        if (buf.includes("{")) resolve()
      })
      child.once("exit", (status) => reject(new Error(`holder exited ${status}: ${Buffer.concat(err).toString()}`)))
    })
    try {
      await started
      const conflict = `import { startWeb } from ${JSON.stringify(SERVER)}\ntry { await startWeb({ root: process.env.OB_ROOT, host: "127.0.0.1", port: 0, stateDir: process.env.OB_STATE, registryParent: process.env.OB_REG }); console.log(JSON.stringify({ ok: true })) } catch (err) { console.log(JSON.stringify({ error: err instanceof Error ? err.message : String(err) })) }\n`
      const rejected = await runChild(homeB, conflict, { OB_ROOT: p.dir, OB_STATE: stateB, OB_REG: shellLeaseRegistry() })
      assert.equal(rejected.status, 0, rejected.err)
      const message = JSON.parse(rejected.out.trim().split("\n").pop()!) as { error?: string }
      assert.match(message.error ?? "", /conflicting state directory/)
      const look = `import { openboardProtectedDirs } from ${JSON.stringify(RUNTIME)}\nconst dirs = openboardProtectedDirs(process.env, false, undefined, { parent: process.env.OB_REG })\nconsole.log(JSON.stringify({ seen: dirs.includes(process.env.OB_DIR) }))\n`
      const seen = await runChild(homeC, look, { OB_DIR: stateA, OB_REG: shellLeaseRegistry() })
      assert.equal(seen.status, 0, seen.err)
      assert.equal(JSON.parse(seen.out.trim().split("\n").pop()!).seen, true)
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
        child.kill("SIGTERM")
        await exited
      }
    }
  })
})

test("an unreadable, corrupt, or linked shell lease blocks pairing", () => {
  const p = project()
  const parent = join(fresh(), "registry")
  const custom = join(fresh(), "custom-state")
  const shells = join(parent, "shells")
  mkdirSync(shells, { recursive: true, mode: 0o700 })
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  const enable = () => ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: parent })
  const hidden = join(shells, "hidden.json")
  const corrupt = join(shells, "corrupt.json")
  const linked = join(shells, "linked.json")
  const target = join(parent, "target.json")
  try {
    writeFileSync(hidden, "{}\n", { mode: 0o600 })
    chmodSync(hidden, 0o000)
    assert.throws(enable, /shell lease registry is unavailable/)
    chmodSync(hidden, 0o600)
    rmSync(hidden)
    writeFileSync(corrupt, "{", { mode: 0o600 })
    assert.throws(enable, /shell lease registry is unavailable/)
    rmSync(corrupt)
    writeFileSync(target, "{}\n", { mode: 0o600 })
    symlinkSync(target, linked)
    assert.throws(enable, /shell lease registry is unavailable/)
  } finally {
    try { chmodSync(hidden, 0o600) } catch { /* already removed */ }
    rmSync(parent, { recursive: true, force: true })
    rmSync(custom, { recursive: true, force: true })
  }
})

test("an exchange admitted before a new session does not spend the replacement code", async () => {
  const mgr = new PairingManager()
  const fp = "a".repeat(64)
  const first = mgr.start({ access: "read", host: "127.0.0.1", fingerprint: fp })
  const admitted = await mgr.admitExchangeAsync()
  assert.equal(admitted.ok, true)
  if (!admitted.ok) return
  const second = mgr.start({ access: "write", host: "127.0.0.1", fingerprint: fp })
  const stale = await mgr.exchangeDeviceAsync("0000-0000", { name: "Phone", platform: "ios" }, undefined, { alreadyAdmitted: true, admittedSessionId: admitted.sessionId, admittedRateEpoch: admitted.rateEpoch })
  assert.equal(stale.ok, false)
  if (stale.ok) return
  assert.equal(stale.status, 401)
  assert.equal(stale.error, "invalid_code")
  for (let i = 0; i < PAIR_MAX_FAILURES - 1; i++) {
    const miss = await mgr.exchangeDeviceAsync("1111-1111", { name: "Phone", platform: "ios" })
    assert.equal(miss.ok, false)
    if (!miss.ok) assert.equal(miss.status, 401)
  }
  const kept = await mgr.exchangeDeviceAsync(second.code, { name: "Phone", platform: "ios" })
  assert.equal(kept.ok, true, JSON.stringify(kept))
  const rate = new PairingManager()
  const prior = rate.start({ access: "read", host: "127.0.0.1", fingerprint: fp })
  const ticket = await rate.admitExchangeAsync()
  assert.equal(ticket.ok, true)
  if (!ticket.ok) return
  rate.start({ access: "read", host: "127.0.0.1", fingerprint: fp })
  const charged = await rate.exchangeDeviceAsync("0000-0000", { name: "Phone", platform: "ios" }, undefined, { alreadyAdmitted: true, admittedSessionId: ticket.sessionId, admittedRateEpoch: ticket.rateEpoch })
  assert.equal(charged.ok, false)
  if (!charged.ok) assert.equal(charged.status, 401)
  for (let i = 0; i < PAIR_RATE_LIMIT - 1; i++) {
    const miss = await rate.exchangeDeviceAsync("2222-2222", { name: "Phone", platform: "ios" })
    assert.equal(miss.ok, false)
    if (!miss.ok) assert.notEqual(miss.status, 429)
  }
  const limited = await rate.exchangeDeviceAsync("3333-3333", { name: "Phone", platform: "ios" })
  assert.equal(limited.ok, false)
  if (!limited.ok) {
    assert.equal(limited.status, 429)
    assert.equal(limited.error, "rate_limited")
  }
  assert.notEqual(prior.code, second.code)
})

test("a missing registered state dir stays masked and is not recreated under a live shell", async () => {
  const { readRegisteredStateDirs, registerStateDir } = await import("../../src/web/remote/pair-runtime.ts")
  const { openStateDir } = await import("../../src/web/remote/instance.ts")
  const parent = join(fresh(), "registry")
  mkdirSync(join(parent, "dirs"), { recursive: true, mode: 0o700 })
  const absent = join(fresh(), "absent-state")
  assert.equal(registerStateDir(absent, parent), true)
  assert.equal(readRegisteredStateDirs({ parent }).includes(absent), true)
  const p = project()
  const custom = join(fresh(), "custom-state")
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: shellLeaseRegistry() })
  rmSync(custom, { recursive: true, force: true })
  const unrelated = join(fresh(), "unrelated")
  mkdirSync(unrelated, { recursive: true, mode: 0o700 })
  const release = recordActiveShell([unrelated], [unrelated])
  try {
    assert.throws(() => openStateDir(custom), /active sandboxed shells must drain/)
    assert.equal(existsSync(custom), false)
  } finally {
    release()
  }
})

test("a shell lease does not cover a custom state dir that was missing when the shell launched", async () => {
  const { registerStateDir } = await import("../../src/web/remote/pair-runtime.ts")
  const p = project()
  const regDir = fresh()
  mkdirSync(regDir, { recursive: true, mode: 0o700 })
  const custom = join(fresh(), "custom-state")
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  assert.equal(registerStateDir(custom, regDir), true)
  rmSync(custom, { recursive: true, force: true })
  const release = recordActiveShell([custom], [custom], regDir)
  try {
    mkdirSync(custom, { recursive: true, mode: 0o700 })
    if (process.platform === "darwin") ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: regDir })
    else assert.throws(() => ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: regDir }), /active sandboxed shells must drain/)
  } finally {
    release()
    rmSync(regDir, { recursive: true, force: true })
    rmSync(custom, { recursive: true, force: true })
  }
})

test("a missing custom state dir is created and registered before the registry lock releases", async () => {
  const { ensurePairingStateDir, openboardProtectedDirs, readRegisteredStateDirs } = await import("../../src/web/remote/pair-runtime.ts")
  const p = project()
  const custom = join(fresh(), "custom-missing")
  const parent = shellLeaseRegistry()
  ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: parent })
  const canon = realpathSync(custom)
  assert.equal(statSync(canon).mode & 0o777, 0o700)
  assert.equal(openboardProtectedDirs(process.env, false, undefined, { parent }).includes(canon), true)
  assert.equal(readRegisteredStateDirs({ parent }).includes(canon), true)
  rmSync(custom, { recursive: true, force: true })
})

test("consuming a code between admission and exchange does not double-charge the quota", async () => {
  const mgr = new PairingManager()
  const fp = "c".repeat(64)
  const started = mgr.start({ access: "read", host: "127.0.0.1", fingerprint: fp })
  const admitted = await mgr.admitExchangeAsync()
  assert.equal(admitted.ok, true)
  if (!admitted.ok) return
  assert.equal(mgr.cancel(started.session_id), true)
  const spent = await mgr.exchangeDeviceAsync(started.code, { name: "Phone", platform: "ios" }, undefined, { alreadyAdmitted: true, admittedSessionId: admitted.sessionId, admittedRateEpoch: admitted.rateEpoch })
  assert.equal(spent.ok, false)
  if (!spent.ok) assert.equal(spent.status, 401)
  for (let i = 0; i < PAIR_RATE_LIMIT - 1; i++) {
    const miss = await mgr.exchangeDeviceAsync("4444-4444", { name: "Phone", platform: "ios" })
    assert.equal(miss.ok, false)
    if (!miss.ok) assert.notEqual(miss.status, 429)
  }
  const limited = await mgr.exchangeDeviceAsync("5555-5555", { name: "Phone", platform: "ios" })
  assert.equal(limited.ok, false)
  if (!limited.ok) {
    assert.equal(limited.status, 429)
    assert.equal(limited.error, "rate_limited")
  }
})

test("out-of-order shell completion keeps the still-running shell lease", async () => {
  const { createShellLeaseTracker, ensurePairingStateDir } = await import("../../src/web/remote/pair-runtime.ts")
  const p = project()
  const isolatedRegDir = join(fresh(), "registry")
  const custom = join(fresh(), "custom-state")
  const unrelated = join(fresh(), "unrelated")
  mkdirSync(isolatedRegDir, { recursive: true, mode: 0o700 })
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  mkdirSync(unrelated, { recursive: true, mode: 0o700 })
  const tracker = createShellLeaseTracker(isolatedRegDir)
  const lease = (command: string) => ({ protectedDirs: [unrelated], readDeniedDirs: [unrelated], value: command })
  const open = () => ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: isolatedRegDir })
  try {
    const hook = (command: string) => ({ env: {}, command, cwd: p.dir, timeout: 1000, shell: "/bin/sh" })
    tracker.acquire(hook("echo one"), () => lease("one"))
    tracker.acquire(hook("echo two"), () => lease("two"))
    tracker.release({ id: "call-2", tool: "bash", sessionID: "s1", input: { command: "echo two" } })
    assert.throws(open, /active sandboxed shells must drain/)
    tracker.release({ id: "call-1", tool: "bash", sessionID: "s1", input: { command: "echo one" } })
    open()
  } finally {
    tracker.releaseAll()
    rmSync(custom, { recursive: true, force: true })
    rmSync(isolatedRegDir, { recursive: true, force: true })
    rmSync(unrelated, { recursive: true, force: true })
  }
})

test("identical commands without a call id keep every lease until the last shell finishes", async () => {
  const { createShellLeaseTracker, ensurePairingStateDir } = await import("../../src/web/remote/pair-runtime.ts")
  const p = project()
  const isolatedRegDir = join(fresh(), "registry")
  const custom = join(fresh(), "custom-state")
  const unrelated = join(fresh(), "unrelated")
  mkdirSync(isolatedRegDir, { recursive: true, mode: 0o700 })
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  mkdirSync(unrelated, { recursive: true, mode: 0o700 })
  const tracker = createShellLeaseTracker(isolatedRegDir)
  const command = "echo same"
  const hook = () => ({ env: {}, command, cwd: p.dir, timeout: 1000, shell: "/bin/sh" })
  const open = () => ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: isolatedRegDir })
  try {
    tracker.acquire(hook(), () => ({ protectedDirs: [unrelated], readDeniedDirs: [unrelated], value: "old" }))
    tracker.acquire(hook(), () => ({ protectedDirs: [unrelated, custom], readDeniedDirs: [unrelated, custom], value: "new" }))
    tracker.release({ tool: "bash", sessionID: "", input: { command } })
    assert.throws(open, /active sandboxed shells must drain/)
    tracker.release({ tool: "bash", sessionID: "", input: { command } })
    open()
  } finally {
    tracker.releaseAll()
    rmSync(custom, { recursive: true, force: true })
    rmSync(isolatedRegDir, { recursive: true, force: true })
    rmSync(unrelated, { recursive: true, force: true })
  }
})

test("a symlinked or group-writable registry fails closed for shell launch and a missing one does not", async () => {
  const { openboardProtectedDirs, readRegisteredStateDirs } = await import("../../src/web/remote/pair-runtime.ts")
  const { readDenies } = await import("../../src/sandbox.ts")
  const parent = join(fresh(), "registry")
  const missing = join(fresh(), "missing-registry")
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const real = join(parent, "real-dirs")
  mkdirSync(real, { mode: 0o700 })
  symlinkSync(real, join(parent, "dirs"))
  const linked = { strict: true, parent }
  try {
    assert.throws(() => readRegisteredStateDirs(linked), /registry cannot be loaded safely/)
    assert.throws(() => openboardProtectedDirs(process.env, false, undefined, linked), /registry cannot be loaded safely/)
    assert.throws(() => readDenies(process.env, [], [], process.platform, linked), /registry cannot be loaded safely/)
    rmSync(join(parent, "dirs"))
    mkdirSync(join(parent, "dirs"), { mode: 0o700 })
    chmodSync(join(parent, "dirs"), 0o770)
    assert.throws(() => readDenies(process.env, [], [], process.platform, { strict: true, parent }), /registry cannot be loaded safely/)
    assert.deepEqual(readRegisteredStateDirs({ strict: true, parent: missing }), [])
    assert.equal(Array.isArray(openboardProtectedDirs(process.env, false, undefined, { strict: true, parent: missing })), true)
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test("a symlinked or group-writable shells directory fails closed", async () => {
  const { acquireShellLease, ensurePairingStateDir } = await import("../../src/web/remote/pair-runtime.ts")
  const p = project()
  const parent = join(fresh(), "registry")
  const custom = join(fresh(), "custom-state")
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  const real = join(parent, "real-shells")
  mkdirSync(real, { mode: 0o700 })
  symlinkSync(real, join(parent, "shells"))
  const lease = () => acquireShellLease(() => ({ protectedDirs: [custom], readDeniedDirs: [custom], value: 1 }), parent)
  const enable = () => ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: parent })
  try {
    assert.throws(lease, /shell lease registry is unavailable/)
    assert.throws(enable, /shell lease registry is unavailable/)
    rmSync(join(parent, "shells"))
    mkdirSync(join(parent, "shells"), { mode: 0o700 })
    chmodSync(join(parent, "shells"), 0o770)
    assert.throws(lease, /shell lease registry is unavailable/)
    assert.throws(enable, /shell lease registry is unavailable/)
  } finally {
    rmSync(parent, { recursive: true, force: true })
    rmSync(custom, { recursive: true, force: true })
  }
})

function request(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; body: string; cache: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers, ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), cache: String(res.headers["cache-control"] ?? "") }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

test("an active shell blocks pairing without stopping the web listener", async () => {
  const p = project()
  const regDir = fresh()
  mkdirSync(regDir, { recursive: true, mode: 0o700 })
  const custom = join(fresh(), "custom-state")
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  const unrelated = join(fresh(), "unrelated")
  mkdirSync(unrelated, { recursive: true, mode: 0o700 })
  const release = recordActiveShell([unrelated], [unrelated], regDir)
  const warnings: string[] = []
  try {
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, stateDir: custom, registryParent: regDir, warn: (line) => warnings.push(line) })
    try {
      const inst = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
      assert.equal(inst.capabilities.pairing, false)
      const start = await request(web.port, "POST", "/api/pair/start", { authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))
      assert.equal(start.status, 503)
      assert.equal(start.cache, "no-store")
      const exchange = await request(web.port, "POST", "/api/pair/exchange", {}, JSON.stringify({ code: "1111-1111", device_name: "A", platform: "web" }))
      assert.equal(exchange.status, 503)
      assert.equal(exchange.cache, "no-store")
      const cancel = await request(web.port, "POST", "/api/pair/cancel", { authorization: `Bearer ${web.pairToken}` }, "{}")
      assert.equal(cancel.status, 503)
      assert.equal(cancel.cache, "no-store")
      const hits = (dir: string): string[] => {
        const out: string[] = []
        for (const name of readdirSync(dir, { withFileTypes: true })) {
          const child = join(dir, name.name)
          if (name.isDirectory()) out.push(...hits(child))
          else if (name.isFile() && readFileSync(child, "utf8").includes(web.pairToken)) out.push(child)
        }
        return out
      }
      assert.equal(hits(custom).length, 0)
      assert.match(warnings.join("\n"), /active sandboxed shells must drain/)
    } finally { await web.close() }
  } finally {
    release()
    rmSync(regDir, { recursive: true, force: true })
    rmSync(custom, { recursive: true, force: true })
  }
})

test("removing the shells directory blocks custom state pairing", () => {
  const p = project()
  const parent = join(fresh(), "registry")
  const custom = join(fresh(), "custom-state")
  const unrelated = join(fresh(), "unrelated")
  const shells = join(parent, "shells")
  mkdirSync(shells, { recursive: true, mode: 0o700 })
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  mkdirSync(unrelated, { recursive: true, mode: 0o700 })
  const release = recordActiveShell([unrelated], [unrelated], parent)
  try {
    release()
    rmSync(shells, { recursive: true, force: true })
    assert.throws(() => ensurePairingStateDir(p.dir, { stateDir: custom, registryParent: parent }), /shell lease registry is unavailable/)
    assert.equal(existsSync(shells), false)
  } finally {
    release()
    rmSync(parent, { recursive: true, force: true })
    rmSync(custom, { recursive: true, force: true })
    rmSync(unrelated, { recursive: true, force: true })
  }
})

test("corrupt, malformed, or symlinked board bindings are rejected without being overwritten", async () => {
  const { bindBoardStateDir } = await import("../../src/web/remote/pair-runtime.ts")
  const { instanceStateKey } = await import("../../src/web/remote/state.ts")
  const p = project()
  const parent = fresh()
  const custom = join(fresh(), "custom-state")
  mkdirSync(join(parent, "boards"), { recursive: true, mode: 0o700 })
  mkdirSync(custom, { recursive: true, mode: 0o700 })
  const file = join(parent, "boards", `${instanceStateKey(p.dir)}.json`)
  const bind = () => bindBoardStateDir(p.dir, { stateDir: custom, runtimeId: "rt-review", registryParent: parent })
  const keep = (body: string) => {
    writeFileSync(file, body, { mode: 0o600 })
    assert.throws(bind, /unsafe board binding file/)
    assert.equal(readFileSync(file, "utf8"), body)
  }
  try {
    keep("{")
    keep(JSON.stringify({ version: 2, bindings: [] }) + "\n")
    keep(JSON.stringify({ version: 1, bindings: { runtime_id: "x" } }) + "\n")
    keep(JSON.stringify({ version: 1, bindings: [{ runtime_id: "x", pid: 1, start: "s" }] }) + "\n")
    rmSync(file)
    const target = join(parent, "target.json")
    writeFileSync(target, JSON.stringify({ version: 1, bindings: [] }) + "\n", { mode: 0o600 })
    symlinkSync(target, file)
    assert.throws(bind, /unsafe board binding file/)
    assert.equal(lstatSync(file).isSymbolicLink(), true)
    assert.equal(readFileSync(target, "utf8"), JSON.stringify({ version: 1, bindings: [] }) + "\n")
  } finally {
    rmSync(parent, { recursive: true, force: true })
    rmSync(custom, { recursive: true, force: true })
  }
})
