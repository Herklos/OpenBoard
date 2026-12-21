import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { loadInstanceIdentity, resolveInstanceStateDir } from "../../src/web/remote/instance.ts"
import { built, tmp, tmpProject } from "../helpers.ts"

built()
const { startWeb } = await import("../../src/web/server.ts")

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

async function project(hosts?: string[], stateDir?: string) {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  if (hosts) {
    const cfg = join(p.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n${hosts.map((host) => `    - ${JSON.stringify(host)}`).join("\n")}\n`)
  }
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: VERSION, ...(stateDir ? { stateDir } : {}) })
  return { dir: p.dir, stateDir, ...web }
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
  } finally { await web.close() }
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
  } finally { await web.close() }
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
  assert.equal(body.capabilities.pairing, false)
  assert.equal(body.capabilities.device_tokens, false)
  assert.equal(body.capabilities.notifications, false)
  assert.equal(typeof body.capabilities.write, "boolean")
  assert.equal(typeof body.capabilities.remote_hosts, "boolean")
  assert.deepEqual(Object.keys(body.capabilities).sort(), ["device_tokens", "notifications", "pairing", "remote_hosts", "write"])
  return body
}

test("GET /api/instance requires a bearer token and describes this board", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-state-"))
  let web = await project(undefined, stateDir)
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
    const again = await startWeb({ root, host: "127.0.0.1", port: 0, version: VERSION, stateDir })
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
    } finally { await other.close() }
  } finally { await web.close() }
})

test("GET /api/instance reports remote_hosts when names are configured", async () => {
  const web = await project(REMOTE_HOSTS)
  try {
    const res = await call(web.port, "/api/instance", auth(web.token))
    assert.equal(res.status, 200)
    const body = instanceBody(res.body)
    assert.equal(body.capabilities.remote_hosts, true)
    assert.equal(body.capabilities.write, false)
  } finally { await web.close() }
})

test("a stateDir inside .board is refused and writes nothing", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const before = tree(p.dir)
  const stateDir = join(p.dir, ".board", "remote-state")
  let opened: { close: () => Promise<void> } | undefined
  let failed = false
  try {
    opened = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, stateDir })
  } catch (error) {
    failed = true
    assert.ok(error instanceof Error)
  }
  if (opened) await opened.close()
  assert.equal(failed, true)
  assert.deepEqual(tree(p.dir), before)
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
  const base = mkdtempSync(join(tmpdir(), "openboard-git-"))
  const root = join(base, "wt")
  const gitdir = join(base, "repo.git", "worktrees", "wt")
  mkdirSync(root)
  mkdirSync(gitdir, { recursive: true })
  writeFileSync(join(root, ".git"), "gitdir: ../repo.git/worktrees/wt\n")
  writeFileSync(join(gitdir, "commondir"), "../..\n")
  assert.throws(() => resolveInstanceStateDir(root, { stateDir: gitdir }))
  assert.throws(() => resolveInstanceStateDir(root, { stateDir: join(base, "repo.git") }))
})

test("a symlink identity or a group-readable state dir is refused", () => {
  const root = mkdtempSync(join(tmpdir(), "openboard-root-"))
  const loose = mkdtempSync(join(tmpdir(), "openboard-loose-"))
  chmodSync(loose, 0o750)
  assert.throws(() => loadInstanceIdentity(root, { stateDir: loose }))
  const state = mkdtempSync(join(tmpdir(), "openboard-ident-"))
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

test("a remote Host is read-only while loopback can write", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "remote.example"\n`)
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-state-"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir })
  try {
    const loop = instanceBody((await call(web.port, "/api/instance", auth(web.token))).body)
    assert.equal(loop.capabilities.write, true)
    const remote = instanceBody((await call(web.port, "/api/instance", { ...auth(web.token), host: "remote.example" })).body)
    assert.equal(remote.capabilities.write, false)
    const denied = await post(web.port, "/api/action", { ...auth(web.token), host: "remote.example", origin: "http://remote.example" }, "{}")
    assert.equal(denied.status, 403)
    const allowed = await post(web.port, "/api/action", { ...auth(web.token), origin: `http://127.0.0.1:${web.port}` }, "{}")
    assert.notEqual(allowed.status, 403)
  } finally { await web.close() }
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
  } finally { await web.close() }
})

test("a symlinked .git target is refused as stateDir", () => {
  const base = mkdtempSync(join(tmpdir(), "openboard-gitlink-"))
  const root = join(base, "wt")
  const git = join(base, "real.git")
  mkdirSync(root)
  mkdirSync(git)
  symlinkSync(git, join(root, ".git"))
  assert.throws(() => resolveInstanceStateDir(root, { stateDir: git }))
  assert.throws(() => resolveInstanceStateDir(root, { stateDir: join(root, ".git") }))
})

test("a fifo at the identity path is refused immediately", () => {
  const root = mkdtempSync(join(tmpdir(), "openboard-root-"))
  const state = mkdtempSync(join(tmpdir(), "openboard-fifo-"))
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
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-state-"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir })
  try {
    const loopSnap = JSON.parse((await call(web.port, "/api/snapshot", auth(web.token))).body) as { write: boolean }
    const remoteSnap = JSON.parse((await call(web.port, "/api/snapshot", { ...auth(web.token), host: "remote.example" })).body) as { write: boolean }
    assert.equal(loopSnap.write, true)
    assert.equal(remoteSnap.write, false)
    const loopStore = JSON.parse((await call(web.port, "/api/attachments/storage", auth(web.token))).body) as { write: boolean }
    const remoteStore = JSON.parse((await call(web.port, "/api/attachments/storage", { ...auth(web.token), host: "remote.example" })).body) as { write: boolean }
    assert.equal(loopStore.write, true)
    assert.equal(remoteStore.write, false)
  } finally { await web.close() }
})

test("GET /api/chat reports write false for a remote Host", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "remote.example"\n`)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION })
  try {
    const loop = JSON.parse((await call(web.port, "/api/chat", auth(web.token))).body) as { write: boolean }
    const remote = JSON.parse((await call(web.port, "/api/chat", { ...auth(web.token), host: "remote.example" })).body) as { write: boolean }
    assert.equal(loop.write, true)
    assert.equal(remote.write, false)
  } finally { await web.close() }
})

test("X-Forwarded-Host cannot bypass remote.hosts", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n${REMOTE_HOSTS.map((host) => `    - ${JSON.stringify(host)}`).join("\n")}\n`)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION })
  try {
    const loop = `127.0.0.1:${web.port}`
    const denied = await call(web.port, "/api/instance", { ...auth(web.token), host: loop, "x-forwarded-host": "evil.example" })
    assert.equal(denied.status, 403)
    const allowed = await call(web.port, "/api/instance", { ...auth(web.token), host: loop, "x-forwarded-host": "mac.tail.ts.net" })
    assert.equal(allowed.status, 200)
    assert.equal(instanceBody(allowed.body).capabilities.write, false)
  } finally { await web.close() }
})

function openStream(port: number, headers: Record<string, string>): Promise<{ closed: Promise<boolean>; close: () => void }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: "/api/stream", method: "GET", headers }, (res) => {
      let settled = false
      const closed = new Promise<boolean>((done) => {
        const finish = (value: boolean) => { if (!settled) { settled = true; done(value) } }
        res.on("end", () => finish(true))
        res.on("aborted", () => finish(true))
        res.on("close", () => finish(true))
      })
      res.on("data", () => resolve({ closed, close: () => req.destroy() }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("removing a remote host closes SSE streams that used it", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  writeFileSync(cfg, base + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION })
  const streams: Array<{ close: () => void }> = []
  try {
    const remote = await openStream(web.port, { ...auth(web.token), host: "mac.tail.ts.net" })
    const loop = await openStream(web.port, auth(web.token))
    streams.push(remote, loop)
    writeFileSync(cfg, base + `\nremote:\n  hosts: []\n`)
    const ended = await Promise.race([
      remote.closed.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
    ])
    assert.equal(ended, true)
    const loopEnded = await Promise.race([
      loop.closed.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
    ])
    assert.equal(loopEnded, false)
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
  }
})

test("Via and Tailscale headers make a loopback Host remote", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-state-"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir })
  try {
    for (const extra of [{ via: "1.1 proxy" }, { "tailscale-user-login": "user@example.com" }]) {
      const headers = { ...auth(web.token), ...extra }
      const body = instanceBody((await call(web.port, "/api/instance", headers)).body)
      assert.equal(body.capabilities.write, false)
      const denied = await post(web.port, "/api/action", { ...headers, origin: `http://127.0.0.1:${web.port}` }, "{}")
      assert.equal(denied.status, 403)
    }
  } finally { await web.close() }
})

test("a proxy-rewritten loopback Host cannot write", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "remote.example"\n`)
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-state-"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir })
  try {
    const forwarded = { ...auth(web.token), "x-forwarded-for": "100.64.0.2" }
    const body = instanceBody((await call(web.port, "/api/instance", forwarded)).body)
    assert.equal(body.capabilities.write, false)
    const denied = await post(web.port, "/api/action", { ...forwarded, origin: `http://127.0.0.1:${web.port}` }, "{}")
    assert.equal(denied.status, 403)
  } finally { await web.close() }
})

test("a remote session log masks reasoning and output on a write-enabled server", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "remote.example"\nobservability:\n  show: [reasoning, output]\n`)
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-state-"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir })
  try {
    const dir = join(p.dir, ".board", "state", "sessions")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "ses_remote.ndjson"), [
      JSON.stringify({ ts: "2026-06-03T00:00:02.000Z", id: "r", type: "reasoning", start: true, add: "secret thought" }),
      JSON.stringify({ ts: "2026-06-03T00:00:03.000Z", id: "t", type: "tool", tool: "bash", status: "completed", target: "npm test", output: "hidden-output" }),
      "",
    ].join("\n"))
    const http = JSON.parse((await call(web.port, "/api/session/ses_remote/log", { ...auth(web.token), host: "remote.example" })).body)
    assert.equal(http.readOnly, true)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "reasoning").add, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "tool").output, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "tool").target, "npm test")
  } finally { await web.close() }
})

test("loadConfig rejects an invalid remote block", () => {
  const bad = [
    "remote: nope\n",
    "remote: []\n",
    "remote:\n  hosts: []\n  extra: 1\n",
    "remote:\n  hosts: \"*.ts.net\"\n",
    "remote:\n  hosts:\n    - \"\"\n",
    "remote:\n  hosts:\n    - \"*\"\n",
    "remote:\n  hosts:\n    - \"*.net\"\n",
    "remote:\n  hosts:\n    - \"http://x.ts.net\"\n",
    "remote:\n  hosts:\n    - \"x.ts.net/path\"\n",
    "remote:\n  hosts:\n    - \"x.ts.net:0\"\n",
    "remote:\n  hosts:\n    - \"x.ts.net:99999\"\n",
    "remote:\n  hosts:\n    - \"bad host\"\n",
  ]
  for (const yaml of bad) {
    assert.throws(() => loadConfig(boardConfig(yaml)), Error, yaml)
  }
})
