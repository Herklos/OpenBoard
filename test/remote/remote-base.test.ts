import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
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
