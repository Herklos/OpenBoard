import assert from "node:assert/strict"
import http from "node:http"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { acquireLock, processStart } from "../../src/lock.ts"
import { writePluginSandbox } from "../../src/web/remote/plugin-sandbox.ts"
import { passwdHome } from "../../src/web/remote/pair-runtime.ts"
import { spawn, type ChildProcess } from "node:child_process"
import { runPairCli } from "../../src/web/remote/pair-cli.ts"
import {  tmpProject , shellLeaseRegistry } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())

function stateDir(): string {
  const dir = mkdtempSync(join(TMP, "openboard-sandbox-"))
  const state = join(dir, "instances")
  mkdirSync(state, { recursive: true, mode: 0o700 })
  return state
}

function request(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers, ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

function filesContaining(dir: string, needle: string): string[] {
  const hits: string[] = []
  const walk = (current: string) => {
    for (const name of readdirSync(current, { withFileTypes: true })) {
      const child = join(current, name.name)
      if (name.isDirectory()) walk(child)
      else if (name.isFile() && readFileSync(child, "utf8").includes(needle)) hits.push(child)
    }
  }
  try { walk(dir) } catch { /* missing */ }
  return hits
}

function projectPlugin() {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const installed = JSON.parse(readFileSync(join(p.dir, ".board", "install.json"), "utf8")) as { version: string }
  const plugin = readFileSync(join(p.dir, ".opencode", "plugins", "openboard.js"))
  return { p, version: installed.version, plugin }
}

test("pairing stays unpublished when the installed plugin does not match the running CLI", async () => {
  const { p, version } = projectPlugin()
  const state = stateDir()
  const warnings: string[] = []
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin: Buffer.from("replacement-plugin"), stateDir: state, warn: (line) => warnings.push(line), registryParent: shellLeaseRegistry() })
  try {
    const inst = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
    assert.equal(inst.capabilities.pairing, false)
    const start = await request(web.port, "POST", "/api/pair/start", { authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))
    assert.equal(start.status, 503)
    assert.equal(filesContaining(state, web.pairToken).length, 0)
    assert.match(warnings.join("\n"), /Sandbox plugin is outdated/)
  } finally {
    await web.close()
    rmSync(state, { recursive: true, force: true })
  }
})

test("pairing stays unpublished while a live opencode has no matching sandbox marker", async () => {
  const { p, version, plugin } = projectPlugin()
  const state = stateDir()
  mkdirSync(join(p.dir, ".board", "log"), { recursive: true })
  const lock = acquireLock(join(p.dir, ".board", "log"))
  const warnings: string[] = []
  try {
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin, stateDir: state, warn: (line) => warnings.push(line), registryParent: shellLeaseRegistry() })
    try {
      const inst = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
      assert.equal(inst.capabilities.pairing, false)
      assert.equal((await request(web.port, "POST", "/api/pair/start", { authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))).status, 503)
      assert.equal(filesContaining(state, web.pairToken).length, 0)
      assert.match(warnings.join("\n"), /older sandbox plugin/)
    } finally { await web.close() }
  } finally {
    lock.release()
    rmSync(state, { recursive: true, force: true })
  }
})

test("pairing works when the plugin matches and the live opencode recorded the sandbox marker", async () => {
  const { p, version, plugin } = projectPlugin()
  const state = stateDir()
  const idle = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin, stateDir: state, registryParent: shellLeaseRegistry() })
  try {
    const inst = JSON.parse((await request(idle.port, "GET", "/api/instance", { authorization: `Bearer ${idle.token}` })).body) as { capabilities: { pairing: boolean } }
    assert.equal(inst.capabilities.pairing, true)
    assert.equal((await request(idle.port, "POST", "/api/pair/start", { authorization: `Bearer ${idle.pairToken}` }, JSON.stringify({ access: "read" }))).status, 200)
    assert.equal(filesContaining(state, idle.pairToken).length, 1)
  } finally { await idle.close() }
  mkdirSync(join(p.dir, ".board", "log"), { recursive: true })
  const lock = acquireLock(join(p.dir, ".board", "log"))
  writePluginSandbox(p.dir)
  const marked = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin, stateDir: state, registryParent: shellLeaseRegistry() })
  try {
    assert.equal(processStart(process.pid), lock.owner.start)
    const inst = JSON.parse((await request(marked.port, "GET", "/api/instance", { authorization: `Bearer ${marked.token}` })).body) as { capabilities: { pairing: boolean } }
    assert.equal(inst.capabilities.pairing, true)
    assert.equal((await request(marked.port, "POST", "/api/pair/start", { authorization: `Bearer ${marked.pairToken}` }, JSON.stringify({ access: "read" }))).status, 200)
  } finally {
    await marked.close()
    lock.release()
    rmSync(state, { recursive: true, force: true })
  }
})

function peerOpencode(): { pid: number; stop: () => void } {
  const child: ChildProcess = spawn("sleep", ["60"], { stdio: "ignore" })
  return { pid: child.pid!, stop: () => { child.kill("SIGKILL") } }
}

function requireHome(): string {
  const home = passwdHome()
  assert.ok(home)
  return home
}

function writePeerMarker(pid: number, start: string): void {
  const dir = join(requireHome(), ".local", "state", "openboard", "registry", "plugins")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, `${pid}.json`), JSON.stringify({ version: 1, pid, start, pairing_guard: true, plugin_sha: "peer" }) + "\n", { mode: 0o600 })
}

test("a spawned opencode pid without a plugin marker does not bypass the sandbox gate", async () => {
  const { p, version, plugin } = projectPlugin()
  const state = stateDir()
  const peer = peerOpencode()
  mkdirSync(join(p.dir, ".board", "log"), { recursive: true })
  const lock = acquireLock(join(p.dir, ".board", "log"))
  const warnings: string[] = []
  try {
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin, stateDir: state, spawnedPid: process.pid, listOpencodePids: () => [peer.pid], warn: (line) => warnings.push(line), registryParent: shellLeaseRegistry() })
    try {
      const inst = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
      assert.equal(inst.capabilities.pairing, false)
      assert.equal((await request(web.port, "POST", "/api/pair/start", { authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))).status, 503)
      assert.match(warnings.join("\n"), /older sandbox plugin|Another running opencode/)
    } finally { await web.close() }
    warnings.length = 0
    const held = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin, stateDir: state, spawnedPid: process.pid, listOpencodePids: () => [], warn: (line) => warnings.push(line), registryParent: shellLeaseRegistry() })
    try {
      const inst = JSON.parse((await request(held.port, "GET", "/api/instance", { authorization: `Bearer ${held.token}` })).body) as { capabilities: { pairing: boolean } }
      assert.equal(inst.capabilities.pairing, false)
      assert.match(warnings.join("\n"), /older sandbox plugin/)
    } finally { await held.close() }
  } finally {
    lock.release()
    peer.stop()
    rmSync(state, { recursive: true, force: true })
  }
})

test("pairing stays unpublished when another same-user opencode has no plugin marker", async () => {
  const { p, version, plugin } = projectPlugin()
  const state = stateDir()
  const peer = peerOpencode()
  const warnings: string[] = []
  try {
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin, stateDir: state, listOpencodePids: () => [peer.pid], warn: (line) => warnings.push(line), registryParent: shellLeaseRegistry() })
    try {
      const inst = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
      assert.equal(inst.capabilities.pairing, false)
      assert.equal((await request(web.port, "POST", "/api/pair/start", { authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))).status, 503)
      assert.equal(filesContaining(state, web.pairToken).length, 0)
      assert.match(warnings.join("\n"), /Another running opencode process uses an older sandbox plugin/)
    } finally { await web.close() }
  } finally {
    peer.stop()
    rmSync(state, { recursive: true, force: true })
  }
})

test("pairing stays enabled when another same-user opencode has a matching plugin marker", async () => {
  const { p, version, plugin } = projectPlugin()
  const state = stateDir()
  const peer = peerOpencode()
  const start = processStart(peer.pid)
  assert.ok(start)
  writePeerMarker(peer.pid, start)
  try {
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin, stateDir: state, listOpencodePids: () => [peer.pid], registryParent: shellLeaseRegistry() })
    try {
      const inst = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
      assert.equal(inst.capabilities.pairing, true)
      assert.equal((await request(web.port, "POST", "/api/pair/start", { authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))).status, 200)
    } finally { await web.close() }
  } finally {
    peer.stop()
    rmSync(join(requireHome(), ".local", "state", "openboard", "registry", "plugins", `${peer.pid}.json`), { force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test("a development plugin entry enables pairing only when its marker matches", async () => {
  const p = tmpProject()
  mkdirSync(join(p.dir, ".opencode", "plugins"), { recursive: true })
  writeFileSync(join(p.dir, ".opencode", "plugins", "board.ts"), "import {} from \"../../src/plugin.ts\"\n")
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  assert.equal(existsSync(join(p.dir, ".opencode", "plugins", "openboard.js")), false)
  const installed = JSON.parse(readFileSync(join(p.dir, ".board", "install.json"), "utf8")) as { version: string }
  const plugin = Buffer.from("dev-plugin")
  const state = stateDir()
  mkdirSync(join(p.dir, ".board", "log"), { recursive: true })
  const lock = acquireLock(join(p.dir, ".board", "log"))
  const marker = join(p.dir, ".board", "log", "plugin-sandbox.json")
  const pairing = async () => {
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: installed.version, plugin, stateDir: state, registryParent: shellLeaseRegistry() })
    try {
      const inst = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
      return inst.capabilities.pairing
    } finally { await web.close() }
  }
  try {
    writePluginSandbox(p.dir)
    assert.equal(await pairing(), true)
    rmSync(marker)
    assert.equal(await pairing(), false)
    writeFileSync(marker, JSON.stringify({ version: 1, pid: process.pid, start: processStart(process.pid), pairing_guard: true, plugin_sha: "mismatch" }) + "\n", { mode: 0o600 })
    assert.equal(await pairing(), false)
  } finally {
    lock.release()
    rmSync(state, { recursive: true, force: true })
  }
})

test("a peer that appears after startup removes the pairing credential", async () => {
  const { p, version, plugin } = projectPlugin()
  const state = stateDir()
  const peer = peerOpencode()
  let pids: number[] = []
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version, plugin, stateDir: state, pingMs: 50, listOpencodePids: () => pids, registryParent: shellLeaseRegistry() })
  try {
    assert.equal(filesContaining(state, web.pairToken).length, 1)
    const before = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
    assert.equal(before.capabilities.pairing, true)
    pids = [peer.pid]
    let gone = false
    for (let i = 0; i < 40 && !gone; i++) {
      gone = filesContaining(state, web.pairToken).length === 0
      if (!gone) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(gone, true)
    const inst = JSON.parse((await request(web.port, "GET", "/api/instance", { authorization: `Bearer ${web.token}` })).body) as { capabilities: { pairing: boolean } }
    assert.equal(inst.capabilities.pairing, false)
    assert.equal((await request(web.port, "POST", "/api/pair/start", { authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))).status, 503)
  } finally {
    await web.close()
    peer.stop()
    rmSync(state, { recursive: true, force: true })
  }
})

test("openboard pair finds a listener started with another state directory", async () => {
  const { p } = projectPlugin()
  const state = stateDir()
  const other = stateDir()
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, stateDir: state, registryParent: shellLeaseRegistry() })
  const out: string[] = []
  const err: string[] = []
  try {
    const code = await runPairCli(["--json", "--access", "read"], { root: p.dir, out: (line) => out.push(line), err: (line) => err.push(line), env: { ...process.env, XDG_STATE_HOME: other } })
    assert.equal(code, 0, err.join("\n"))
    const started = JSON.parse(out.join("\n")) as { code?: string }
    assert.equal(typeof started.code, "string")
  } finally {
    await web.close()
    rmSync(state, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})
