import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { loadInstanceIdentity, resolveInstanceStateDir } from "../../src/web/remote/instance.ts"
import {  built, tmp, tmpProject , shellLeaseRegistry } from "../helpers.ts"

built()
const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())

const VERSION = "0.12.6-s1"
const REMOTE_HOSTS = ["*.ts.net", "my-mac.local", "192.168.1.40:4242"]

type Res = { status: number; body: string }

function call(port: number, path: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

function tree(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (path: string) => {
    for (const name of readdirSync(path)) {
      const child = join(path, name)
      if (statSync(child).isDirectory()) walk(child)
      else out.set(child, createHash("sha256").update(readFileSync(child)).digest("hex"))
    }
  }
  walk(dir)
  return out
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

function post(port: number, path: string, headers: Record<string, string>, body: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "POST", headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

function freshState() {
  return mkdtempSync(join(TMP, "openboard-state-"))
}

function dropState(dir: string) {
  rmSync(dir, { recursive: true, force: true })
}

async function project(hosts?: string[]) {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  if (hosts) {
    const cfg = join(p.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n${hosts.map((host) => `    - ${JSON.stringify(host)}`).join("\n")}\n`)
  }
  const stateDir = freshState()
  try {
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: VERSION, stateDir, registryParent: shellLeaseRegistry() })
    return { dir: p.dir, stateDir, ...web }
  } catch (error) {
    dropState(stateDir)
    throw error
  }
}

async function serve(root: string) {
  const stateDir = freshState()
  try {
    const web = await startWeb({ root, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry() })
    return { stateDir, ...web }
  } catch (error) {
    dropState(stateDir)
    throw error
  }
}

async function status(port: number, host: string) {
  return (await call(port, "/", { host })).status
}

test("default host allowlist keeps loopback and rejects a tailnet name", async () => {
  const web = await project()
  try {
    assert.equal(await status(web.port, "x.ts.net"), 403)
    assert.equal(await status(web.port, `127.0.0.1:${web.port}`), 200)
    assert.equal(await status(web.port, `localhost:${web.port}`), 200)
    assert.equal(await status(web.port, `127.0.0.1:${web.port + 1}`), 403)
  } finally { await web.close(); dropState(web.stateDir) }
})

test("remote.hosts allows configured names and rejects lookalikes", async () => {
  const web = await project(REMOTE_HOSTS)
  try {
    const ok = [
      "mac-mini.tail4c2e.ts.net",
      "MAC-MINI.TAIL4C2E.TS.NET:8443",
      "my-mac.local",
      `my-mac.local:${web.port}`,
      "192.168.1.40:4242",
    ]
    for (const host of ok) assert.equal(await status(web.port, host), 200, host)
    const denied = [
      "192.168.1.40:9999",
      "evil.example",
      "ts.net",
      "x.ts.net.evil.com",
      ".ts.net",
      "x..ts.net",
      "x.ts.net:99999",
      "x.ts.net:0",
      "bad@x.ts.net",
    ]
    for (const host of denied) assert.equal(await status(web.port, host), 403, host)
  } finally { await web.close(); dropState(web.stateDir) }
})

function instanceBody(raw: string) {
  const body = JSON.parse(raw) as {
    id: string
    name: string
    version: string
    fingerprint: string
    capabilities: { write: boolean; remote_hosts: boolean; pairing: boolean; device_tokens: boolean; notifications: boolean }
  }
  assert.equal(typeof body.id, "string")
  assert.ok(body.id.length > 0)
  assert.match(body.fingerprint, /^[0-9a-f]{64}$/)
  assert.equal(body.capabilities.pairing, true)
  assert.equal(body.capabilities.device_tokens, true)
  assert.equal(body.capabilities.notifications, false)
  assert.equal(typeof body.capabilities.write, "boolean")
  assert.equal(typeof body.capabilities.remote_hosts, "boolean")
  assert.deepEqual(Object.keys(body.capabilities).sort(), ["decide", "device_tokens", "http_decisions", "notifications", "pairing", "remote_hosts", "write"])
  return body
}

test("GET /api/instance requires a bearer token and describes this board", async () => {
  let web = await project()
  try {
    const open = await call(web.port, "/api/instance")
    assert.equal(open.status, 401)
    const query = await call(web.port, `/api/instance?token=${web.token}`, auth(web.token))
    assert.equal(query.status, 401)
    const before = tree(web.dir)
    const res = await call(web.port, "/api/instance", auth(web.token))
    assert.equal(res.status, 200)
    const body = instanceBody(res.body)
    assert.equal(body.name, basename(web.dir))
    assert.equal(body.version, VERSION)
    assert.equal(body.capabilities.write, false)
    assert.equal(body.capabilities.remote_hosts, false)
    assert.deepEqual(tree(web.dir), before)

    const root = web.dir
    await web.close()
    web = { ...web, close: async () => {} }
    const again = await startWeb({ root, host: "127.0.0.1", port: 0, version: VERSION, stateDir: web.stateDir, registryParent: shellLeaseRegistry() })
    try {
      const second = instanceBody((await call(again.port, "/api/instance", auth(again.token))).body)
      assert.equal(second.id, body.id)
      assert.equal(second.fingerprint, body.fingerprint)
    } finally { await again.close() }

    const other = await project()
    try {
      const foreign = instanceBody((await call(other.port, "/api/instance", auth(other.token))).body)
      assert.notEqual(foreign.id, body.id)
      assert.notEqual(foreign.fingerprint, body.fingerprint)
    } finally { await other.close(); dropState(other.stateDir) }
  } finally { await web.close(); dropState(web.stateDir) }
})

test("GET /api/instance reports remote_hosts when names are configured", async () => {
  const web = await project(REMOTE_HOSTS)
  try {
    const res = await call(web.port, "/api/instance", auth(web.token))
    assert.equal(res.status, 200)
    const body = instanceBody(res.body)
    assert.equal(body.capabilities.remote_hosts, true)
    assert.equal(body.capabilities.write, false)
  } finally { await web.close(); dropState(web.stateDir) }
})

test("a stateDir inside .board is refused and writes nothing", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const stateDir = join(p.dir, ".board", "remote-state")
  const opened = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, stateDir, registryParent: shellLeaseRegistry() })
  try {
    assert.equal((await call(opened.port, "/")).status, 200)
    const before = tree(p.dir)
    assert.equal((await call(opened.port, "/api/instance", auth(opened.token))).status, 500)
    assert.equal(existsSync(stateDir), false)
    assert.deepEqual(tree(p.dir), before)
  } finally { await opened.close() }
})

function boardConfig(yaml: string) {
  const dir = tmp()
  writeFileSync(join(dir, "config.yaml"), yaml)
  return dir
}

test("loadConfig normalizes and dedupes remote.hosts", () => {
  const dir = boardConfig(`
remote:
  hosts:
    - "*.TS.NET"
    - Mac-Mini.Tail4c2e.ts.net
    - "*.ts.net"
    - My-Mac.LOCAL
    - 192.168.1.40:4242
    - 192.168.1.40:4242
`)
  const loaded = loadConfig(dir)
  assert.deepEqual(loaded.remote.hosts, ["*.ts.net", "mac-mini.tail4c2e.ts.net", "my-mac.local", "192.168.1.40:4242"])
  assert.deepEqual(loadConfig(boardConfig("remote: {}\n")).remote.hosts, [])
})

test("a stateDir inside the checkout or a resolved gitdir is refused", () => {
  const p = tmpProject()
  assert.throws(() => resolveInstanceStateDir(p.dir, { stateDir: p.dir }))
  assert.throws(() => resolveInstanceStateDir(p.dir, { stateDir: join(p.dir, "state") }))
  const base = mkdtempSync(join(TMP, "openboard-git-"))
  const root = join(base, "wt")
  const gitdir = join(base, "repo.git", "worktrees", "wt")
  mkdirSync(root)
  mkdirSync(gitdir, { recursive: true })
  writeFileSync(join(root, ".git"), "gitdir: ../repo.git/worktrees/wt\n")
  writeFileSync(join(gitdir, "commondir"), "../..\n")
  assert.throws(() => resolveInstanceStateDir(root, { stateDir: gitdir }))
  assert.throws(() => resolveInstanceStateDir(root, { stateDir: join(base, "repo.git") }))
})

test("a fresh instance identity is created without throwing", () => {
  const root = mkdtempSync(join(TMP, "openboard-root-"))
  const state = mkdtempSync(join(TMP, "openboard-ident-"))
  chmodSync(state, 0o700)
  const identity = loadInstanceIdentity(root, { stateDir: state })
  assert.match(identity.id, /\S/)
  assert.match(identity.fingerprint, /^[0-9a-f]{64}$/)
  assert.equal(loadInstanceIdentity(root, { stateDir: state }).id, identity.id)
})

test("a symlink identity or a group-readable state dir is refused", () => {
  const root = mkdtempSync(join(TMP, "openboard-root-"))
  const loose = mkdtempSync(join(TMP, "openboard-loose-"))
  chmodSync(loose, 0o750)
  assert.throws(() => loadInstanceIdentity(root, { stateDir: loose }))
  const state = mkdtempSync(join(TMP, "openboard-ident-"))
  chmodSync(state, 0o700)
  loadInstanceIdentity(root, { stateDir: state })
  const name = readdirSync(state).find((entry) => entry.endsWith(".json"))
  assert.ok(name)
  const file = join(state, name)
  const real = join(state, "real.json")
  renameSync(file, real)
  symlinkSync(real, file)
  assert.throws(() => loadInstanceIdentity(root, { stateDir: state }))
})

test("configured remote.hosts is read-only for loopback and a remote Host", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const web = await serve(p.dir)
  try {
    const open = instanceBody((await call(web.port, "/api/instance", auth(web.token))).body)
    assert.equal(open.capabilities.write, true)
    const allowed = await post(web.port, "/api/action", { ...auth(web.token), origin: `http://127.0.0.1:${web.port}` }, "{}")
    assert.notEqual(allowed.status, 403)
    writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "remote.example"\n`)
    const loop = instanceBody((await call(web.port, "/api/instance", auth(web.token))).body)
    const remote = instanceBody((await call(web.port, "/api/instance", { ...auth(web.token), host: "remote.example" })).body)
    assert.equal(loop.capabilities.write, false)
    assert.equal(remote.capabilities.write, false)
    const deniedLoop = await post(web.port, "/api/action", { ...auth(web.token), origin: `http://127.0.0.1:${web.port}` }, "{}")
    const deniedRemote = await post(web.port, "/api/action", { ...auth(web.token), host: "remote.example", origin: "http://remote.example" }, "{}")
    assert.equal(deniedLoop.status, 403)
    assert.equal(deniedRemote.status, 403)
  } finally { await web.close(); dropState(web.stateDir) }
})

test("expanded and compressed IPv6 remote hosts match", async () => {
  const loaded = loadConfig(boardConfig(`
remote:
  hosts:
    - "[fd7a:0000:0000:0000::1]"
    - "[FD7A::1]"
    - "[fd7a:0000:0000:0000::1]:4242"
`))
  assert.deepEqual(loaded.remote.hosts, ["[fd7a::1]", "[fd7a::1]:4242"])
  const web = await project(["[fd7a:0000:0000:0000::1]"])
  try {
    assert.equal(await status(web.port, "[fd7a::1]"), 200)
    assert.equal(await status(web.port, "[fd7a:0000:0000:0000::1]"), 200)
    assert.equal(await status(web.port, "[fd7a::2]"), 403)
  } finally { await web.close(); dropState(web.stateDir) }
})

test("a symlinked .git target is refused as stateDir", () => {
  const base = mkdtempSync(join(TMP, "openboard-gitlink-"))
  const root = join(base, "wt")
  const git = join(base, "real.git")
  mkdirSync(root)
  mkdirSync(git)
  symlinkSync(git, join(root, ".git"))
  assert.throws(() => resolveInstanceStateDir(root, { stateDir: git }))
  assert.throws(() => resolveInstanceStateDir(root, { stateDir: join(root, ".git") }))
})

test("a fifo at the identity path is refused immediately", () => {
  const root = mkdtempSync(join(TMP, "openboard-root-"))
  const state = mkdtempSync(join(TMP, "openboard-fifo-"))
  chmodSync(state, 0o700)
  loadInstanceIdentity(root, { stateDir: state })
  const name = readdirSync(state).find((entry) => entry.endsWith(".json"))
  assert.ok(name)
  const file = join(state, name)
  unlinkSync(file)
  try { execFileSync("mkfifo", [file], { stdio: "ignore" }) }
  catch { return }
  const started = Date.now()
  assert.throws(() => loadInstanceIdentity(root, { stateDir: state }))
  assert.ok(Date.now() - started < 2000)
})

test("remote snapshot and storage stay read-only on a write-enabled server", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "remote.example"\n`)
  const web = await serve(p.dir)
  try {
    const loopSnap = JSON.parse((await call(web.port, "/api/snapshot", auth(web.token))).body) as { write: boolean }
    const remoteSnap = JSON.parse((await call(web.port, "/api/snapshot", { ...auth(web.token), host: "remote.example" })).body) as { write: boolean }
    assert.equal(loopSnap.write, false)
    assert.equal(remoteSnap.write, false)
    const loopStore = JSON.parse((await call(web.port, "/api/attachments/storage", auth(web.token))).body) as { write: boolean }
    const remoteStore = JSON.parse((await call(web.port, "/api/attachments/storage", { ...auth(web.token), host: "remote.example" })).body) as { write: boolean }
    assert.equal(loopStore.write, false)
    assert.equal(remoteStore.write, false)
  } finally { await web.close(); dropState(web.stateDir) }
})

test("GET /api/chat reports write false when remote.hosts is configured", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "remote.example"\n`)
  const web = await serve(p.dir)
  try {
    const loop = JSON.parse((await call(web.port, "/api/chat", auth(web.token))).body) as { write: boolean }
    const remote = JSON.parse((await call(web.port, "/api/chat", { ...auth(web.token), host: "remote.example" })).body) as { write: boolean }
    assert.equal(loop.write, false)
    assert.equal(remote.write, false)
  } finally { await web.close(); dropState(web.stateDir) }
})
