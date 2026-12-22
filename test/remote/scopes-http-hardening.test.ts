import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs"
import { createServer, request as httpRequest, request as unixRequest } from "node:http"
import { createServer as createHttps, request as httpsRequest } from "node:https"
import { createConnection, createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../../src/config.ts"
import { pendingHash } from "../../src/inbox.ts"
import { Board, stepLabel } from "../../src/store.ts"
import { addDevice, parseDeviceStore } from "../../src/web/remote/devices.ts"
import { registerStateDir } from "../../src/web/remote/pair-runtime.ts"
import { bindWebListener } from "../../src/web/remote/policy/http.ts"
import { withSocketBindLock } from "../../src/web/remote/policy/listener.ts"
import { readPrivateFile, withStateLockAsync, writePrivateFileAtomic } from "../../src/web/remote/state.ts"
import { startWeb } from "../../src/web/server.ts"
import { ROOT, shellLeaseRegistry, tmpProject } from "../helpers.ts"
const VERSION = "0.13.0-test"
const TS_HOST = "mac.tail.ts.net"

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function call(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(opts.body)
  })
}

function send(port: number, method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body === undefined ? undefined : JSON.stringify(body)
  return call(port, path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(raw ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(raw)) } : {}), ...headers },
    body: raw,
  })
}

function ownDir(prefix: string): { dir: string; registryParent: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix)); chmodSync(dir, 0o700)
  const registryParent = shellLeaseRegistry()
  registerStateDir(dir, registryParent)
  return { dir, registryParent }
}

async function boot(opts: { write?: boolean; remote?: string; socket?: boolean; proxyToken?: string } = {}) {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  if (opts.remote) {
    const cfg = join(project.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + opts.remote)
  }
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-s4h-"))
  const socketPath = opts.socket ? join(stateDir, "web.sock") : undefined
  const web = await startWeb({
    root: project.dir, host: "127.0.0.1", port: 0, write: opts.write ?? true, version: VERSION,
    stateDir, socketPath, proxyToken: opts.proxyToken, registryParent: shellLeaseRegistry(),
  })
  return { dir: project.dir, stateDir, socketPath, ...web, async done() { await web.close(); rmSync(stateDir, { recursive: true, force: true }) } }
}

function gate(dir: string) {
  const board = Board.open(join(dir, ".board", "log", "events.ndjson"), loadConfig(join(dir, ".board")))
  const row = board.file({ kind: "spec_row", title: "Approve me" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, row.id)
  board.submit("s-plan", row.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" }, row.id)
  board.verify("s-rev", row.id, { verdict: "accept" })
  const rec = board.get(row.id)
  board.close()
  return { id: row.id, seen: { phase: rec.run.phase, step: stepLabel(rec.flow[rec.run.pos]) ?? "", pendingHash: pendingHash(rec) } }
}

function tlsProxy(socketPath: string, proxyToken?: string): Promise<{ port: number; close: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), "ob-tls-"))
  const keyFile = join(dir, "key.pem")
  const certFile = join(dir, "cert.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", keyFile, "-out", certFile, "-days", "1", "-nodes", "-subj", "/CN=mac.tail.ts.net"])
  const proxy = createHttps({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
    // Stock Tailscale Serve: Host is loopback; public authority is X-Forwarded-Host.
    const headers = {
      ...req.headers,
      host: "localhost",
      "x-forwarded-host": TS_HOST,
      "x-forwarded-proto": "https",
      "x-forwarded-for": "100.64.0.2",
    }
    delete headers["x-openboard-proxy-token"]
    if (proxyToken) headers["x-openboard-proxy-token"] = proxyToken
    const up = unixRequest({ socketPath, path: req.url, method: req.method, headers }, (got) => {
      res.writeHead(got.statusCode ?? 502, got.headers)
      got.pipe(res)
    })
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end() })
    req.pipe(up)
  })
  return new Promise((resolve) => {
    proxy.listen(0, "127.0.0.1", () => {
      const addr = proxy.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve({
        port,
        close: () => new Promise((done) => proxy.close(() => { rmSync(dir, { recursive: true, force: true }); done() })),
      })
    })
  })
}

function viaTls(port: number, method: string, path: string, token: string, body?: unknown): Promise<Res> {
  const raw = body === undefined ? undefined : JSON.stringify(body)
  const browser = method !== "GET" && method !== "HEAD"
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: "127.0.0.1", port, path, method, rejectUnauthorized: false, servername: TS_HOST,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(browser ? { Origin: `https://${TS_HOST}` } : {}),
        ...(raw ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(raw)) } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(raw)
  })
}

test("Tailscale Serve over an isolated unix socket can decide with a proxy token", async () => {
  const web = await boot({ remote: `\nremote:\n  hosts: ["${TS_HOST}"]\n`, socket: true, proxyToken: "sock-secret" })
  const socketPath = web.socketPath!
  const proxy = await tlsProxy(socketPath, "sock-secret")
  try {
    assert.equal(statSync(socketPath).mode & 0o777, 0o600)
    const card = gate(web.dir)
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    const info = JSON.parse((await viaTls(proxy.port, "GET", "/api/instance", dev.token)).body) as { capabilities: { decide: boolean } }
    assert.equal(info.capabilities.decide, true)
    const queued = await viaTls(proxy.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen })
    assert.equal(queued.status, 202)
    assert.equal(typeof (JSON.parse(queued.body) as { queued?: unknown }).queued, "string")
    const paired = await viaTls(proxy.port, "POST", "/api/pair/exchange", "unused", { code: "1111-1111", device_name: "X", platform: "ios" })
    assert.notEqual(paired.status, 500)
  } finally {
    await proxy.close()
    await web.done()
  }
})
test("bindWebListener rejects a non-private parent and leaves a non-socket file alone", async () => {
  const wide = mkdtempSync(join(tmpdir(), "ob-wide-")); chmodSync(wide, 0o755)
  const open = join(wide, "web.sock")
  const server = createServer()
  await assert.rejects(() => bindWebListener(server, { port: 0, host: "127.0.0.1", socketPath: open }), /private/)
  server.close()
  const priv = ownDir("ob-priv-")
  const file = join(priv.dir, "not-a-sock"); writeFileSync(file, "keep")
  const again = createServer()
  await assert.rejects(() => bindWebListener(again, { port: 0, host: "127.0.0.1", socketPath: file, registryParent: priv.registryParent }), /non-socket/)
  assert.equal(readFileSync(file, "utf8"), "keep")
  again.close()
  rmSync(wide, { recursive: true, force: true })
  rmSync(priv.dir, { recursive: true, force: true })
})

test("bindWebListener rejects a writable non-sticky ancestor", async () => {
  const base = mkdtempSync(join(tmpdir(), "ob-anc-")); chmodSync(base, 0o700)
  const wide = join(base, "wide"); mkdirSync(wide); chmodSync(wide, 0o777)
  const priv = join(wide, "priv"); mkdirSync(priv); chmodSync(priv, 0o700)
  const open = join(priv, "web.sock")
  const server = createServer()
  await assert.rejects(() => bindWebListener(server, { port: 0, host: "127.0.0.1", socketPath: open }), /writable|ancestor/)
  server.close()
  rmSync(base, { recursive: true, force: true })
})

test("bindWebListener refuses to replace an active same-owner socket", async () => {
  const home = ownDir("ob-live-")
  const path = join(home.dir, "web.sock")
  const live = createServer()
  const bound = await bindWebListener(live, { port: 0, host: "127.0.0.1", socketPath: path, registryParent: home.registryParent })
  const before = lstatSync(path)
  const again = createServer()
  await assert.rejects(() => bindWebListener(again, { port: 0, host: "127.0.0.1", socketPath: path, registryParent: home.registryParent }), /active/)
  assert.equal(existsSync(path), true)
  assert.equal(lstatSync(path).ino, before.ino)
  again.close()
  await bound.close(live)
  bound.cleanup()
  rmSync(home.dir, { recursive: true, force: true })
})

test("concurrent bindWebListener recovery keeps exactly one live socket", async () => {
  const home = ownDir("ob-race-")
  const path = join(home.dir, "web.sock")
  const tmp = `${path}.tmp`
  const stale = createNetServer()
  await new Promise<void>((resolve, reject) => { stale.once("error", reject); stale.listen(tmp, () => resolve()) })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
  await new Promise<void>((resolve) => stale.close(() => resolve()))
  assert.equal(existsSync(path), true)
  const a = createServer(); const b = createServer()
  const settled = await Promise.allSettled([
    bindWebListener(a, { port: 0, host: "127.0.0.1", socketPath: path, registryParent: home.registryParent }),
    bindWebListener(b, { port: 0, host: "127.0.0.1", socketPath: path, registryParent: home.registryParent }),
  ])
  const wins = settled.flatMap((item, i) => item.status === "fulfilled" ? [{ bound: item.value, server: i === 0 ? a : b }] : [])
  assert.equal(wins.length, 1)
  assert.equal(settled.filter((item) => item.status === "rejected").length, 1)
  const { bound: winner, server: winnerServer } = wins[0]!
  const before = lstatSync(path)
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(path)
    socket.once("connect", () => { socket.destroy(); resolve() })
    socket.once("error", reject)
  })
  assert.equal(existsSync(path), true)
  assert.equal(lstatSync(path).ino, before.ino)
  await winner.close(winnerServer)
  winner.cleanup()
  a.close(); b.close()
  rmSync(home.dir, { recursive: true, force: true })
})

test("stale unix bind lock recovery is ownership-aware across concurrent callers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-lock-")); chmodSync(dir, 0o700)
  const path = join(dir, "web.sock")
  const lock = `${path}.lock`
  writeFileSync(lock, "999999999\nstale-token\n", { mode: 0o600 })
  const past = new Date(Date.now() - 60_000)
  utimesSync(lock, past, past)
  let releaseFirst!: () => void
  const held = new Promise<void>((resolve) => { releaseFirst = resolve })
  let signalReady!: () => void
  const firstReady = new Promise<void>((resolve) => { signalReady = resolve })
  const first = withSocketBindLock(path, async () => {
    signalReady()
    await held
    return "a"
  })
  await firstReady
  const original = lstatSync(lock)
  unlinkSync(lock)
  const fd = openSync(lock, "wx", 0o600)
  writeSync(fd, `${process.pid}\nsuccessor\n`)
  closeSync(fd)
  const successor = lstatSync(lock)
  assert.notEqual(successor.ino, original.ino)
  releaseFirst()
  assert.equal(await first, "a")
  assert.equal(existsSync(lock), true)
  assert.equal(lstatSync(lock).ino, successor.ino)
  unlinkSync(lock)
  writeFileSync(lock, "999999999\nstale-token\n", { mode: 0o600 })
  utimesSync(lock, past, past)
  const settled = await Promise.allSettled([
    withSocketBindLock(path, async () => { await new Promise((r) => setTimeout(r, 30)); return "x" }),
    withSocketBindLock(path, async () => { await new Promise((r) => setTimeout(r, 30)); return "y" }),
  ])
  assert.equal(settled.filter((item) => item.status === "fulfilled").length, 2)
  assert.equal(existsSync(lock), false)
  rmSync(dir, { recursive: true, force: true })
})

test("closing a listener whose socket path was replaced does not unlink the replacement", async () => {
  const home = ownDir("ob-clean-")
  const path = join(home.dir, "web.sock")
  const server = createServer()
  const bound = await bindWebListener(server, { port: 0, host: "127.0.0.1", socketPath: path, registryParent: home.registryParent })
  assert.equal(bound.unixSocket, true)
  renameSync(path, join(home.dir, "old.sock"))
  const replacement = createNetServer()
  try {
    await new Promise<void>((resolve, reject) => { replacement.once("error", reject); replacement.listen(path, () => resolve()) })
    chmodSync(path, 0o600)
    const before = lstatSync(path)
    await bound.close(server)
    bound.cleanup()
    assert.equal(existsSync(path), true)
    const after = lstatSync(path)
    assert.equal(after.ino, before.ino)
  } finally {
    await new Promise<void>((resolve) => replacement.close(() => resolve()))
    try { rmSync(path, { force: true }) } catch { /* gone */ }
    rmSync(home.dir, { recursive: true, force: true })
  }
})

test("a device bearer gets a masked transcript and write:false on the stream hello", async () => {
  const web = await boot()
  try {
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nobservability:\n  show: [sessions, tools, flow, config, text, output]\n")
    const dir = join(web.dir, ".board", "state", "sessions")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "ses_dev.ndjson"), JSON.stringify({
      ts: "2026-06-03T00:00:03.000Z", id: "t", type: "tool", tool: "bash", status: "completed", target: "npm test", output: "secret-detail",
    }) + "\n")
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    const owner = JSON.parse((await send(web.port, "GET", "/api/session/ses_dev/log", web.token)).body) as { readOnly: boolean; lines: { output?: string }[] }
    const masked = JSON.parse((await send(web.port, "GET", "/api/session/ses_dev/log", dev.token)).body) as { readOnly: boolean; lines: { output?: string }[] }
    assert.equal(owner.readOnly, false)
    assert.equal(owner.lines[0]?.output, "secret-detail")
    assert.equal(masked.readOnly, true)
    assert.equal(masked.lines[0]?.output, undefined)
    const hello = await new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port: web.port, path: "/api/stream", headers: { Authorization: `Bearer ${dev.token}` } }, (res) => {
        let buf = ""
        res.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8")
          if (buf.includes("\n\n")) { req.destroy(); resolve(buf) }
        })
      })
      req.on("error", (err) => { if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") reject(err) })
      req.end()
    })
    assert.match(hello, /event: hello/)
    assert.equal(JSON.parse(hello.split("data: ")[1]!.split("\n")[0]!).write, false)
  } finally { await web.done() }
})

test("one device write quota does not consume the owner or another device", async () => {
  const web = await boot({ remote: "\nremote:\n  allow_http_decisions: true\n" })
  try {
    const a = addDevice(web.dir, { name: "A", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    const b = addDevice(web.dir, { name: "B", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const body = { action: "approve" }
    let limited = 0
    for (let i = 0; i < 31; i++) limited = (await send(web.port, "POST", "/api/action", a.token, body)).status
    assert.equal(limited, 429)
    const origin = `http://127.0.0.1:${web.port}`
    const owner = await send(web.port, "POST", "/api/action", web.token, body, { Origin: origin })
    const other = await send(web.port, "POST", "/api/action", b.token, body)
    assert.notEqual(owner.status, 429)
    assert.notEqual(other.status, 429)
  } finally { await web.done() }
})

test("read-only mode reports http_read_only and clears http_decisions", async () => {
  const web = await boot({ write: false, remote: "\nremote:\n  allow_http_decisions: true\n" })
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const denied = await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: "S-1" })
    assert.equal(denied.status, 403)
    assert.equal(denied.headers["cache-control"], "no-store")
    assert.deepEqual(JSON.parse(denied.body), { error: "http_read_only" })
    const caps = JSON.parse((await send(web.port, "GET", "/api/instance", dev.token)).body) as { capabilities: { decide: boolean; http_decisions: boolean } }
    assert.equal(caps.capabilities.decide, false)
    assert.equal(caps.capabilities.http_decisions, false)
  } finally { await web.done() }
})

test("revoking a device closes its open event stream", async () => {
  const web = await boot()
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    const closed = new Promise<void>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port: web.port, path: "/api/stream", headers: { Authorization: `Bearer ${dev.token}` } }, (res) => {
        let buf = ""
        const finish = () => buf.includes("event: hello") ? resolve() : reject(new Error(buf || "reset"))
        res.on("data", (chunk: Buffer) => { buf += chunk.toString("utf8") })
        res.on("end", finish); res.on("error", finish)
      })
      req.on("error", reject)
      req.end()
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const revoked = await send(web.port, "POST", "/api/devices/self/revoke", dev.token)
    assert.equal(revoked.status, 200)
    await closed
  } finally { await web.done() }
})

test("revocation on listener B closes an idle SSE stream on listener A", async () => {
  const project = tmpProject(); assert.equal(project.cli(["init"]).code, 0)
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-s4x-"))
  const a = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry(), pingMs: 60_000 })
  const b = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry(), pingMs: 60_000 })
  try {
    const dev = addDevice(project.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir })
    const closed = new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port: a.port, path: "/api/stream", headers: { Authorization: `Bearer ${dev.token}` } }, (res) => {
        let buf = ""
        const finish = () => resolve(buf)
        res.on("data", (chunk: Buffer) => { buf += chunk.toString("utf8") })
        res.on("end", finish); res.on("error", finish)
      })
      req.on("error", reject)
      req.end()
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal((await send(b.port, "POST", "/api/devices/self/revoke", dev.token)).status, 200)
    const text = await Promise.race([closed, new Promise<string>((_, reject) => setTimeout(() => reject(new Error("idle sse stayed open")), 4000))])
    assert.match(text, /event: hello/)
    assert.equal(text.includes("After revoke"), false)
  } finally {
    await a.close(); await b.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test("device-state lock serializes revocation ahead of deposit", async () => {
  const web = await boot({ remote: "\nremote:\n  allow_http_decisions: true\n" })
  try {
    const card = gate(web.dir)
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    await withStateLockAsync(web.dir, { stateDir: web.stateDir }, (ctx) => {
      const file = join(ctx.dir, `${ctx.key}.devices.json`)
      const store = parseDeviceStore(readPrivateFile(file))
      const record = store.devices.find((item) => item.id === dev.device.id)
      assert.ok(record)
      record!.last_seen_at = new Date().toISOString()
      writePrivateFileAtomic(ctx, file, JSON.stringify(store, null, 2) + "\n")
    })
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const locking = withStateLockAsync(web.dir, { stateDir: web.stateDir }, async (ctx) => {
      await held
      const file = join(ctx.dir, `${ctx.key}.devices.json`)
      const store = parseDeviceStore(readPrivateFile(file))
      const record = store.devices.find((item) => item.id === dev.device.id)
      assert.ok(record)
      record!.revoked_at = new Date().toISOString()
      writePrivateFileAtomic(ctx, file, JSON.stringify(store, null, 2) + "\n")
    })
    const pending = send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen })
    const inboxLock = join(web.dir, ".board", "inbox", ".lock")
    const deadline = Date.now() + 5000
    while (!existsSync(inboxLock) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    assert.equal(existsSync(inboxLock), true, "request should hold the inbox lock while waiting on device-state")
    release()
    await locking
    const res = await pending
    assert.equal(res.status, 401)
    assert.equal(res.headers["cache-control"], "no-store")
    assert.deepEqual(JSON.parse(res.body), { error: "revoked" })
    assert.deepEqual(readdirSync(join(web.dir, ".board", "inbox")).filter((name) => name.endsWith(".json")), [])
  } finally { await web.done() }
})

test("active device bearers get 403 scope JSON for pair start/cancel and admin revoke", async () => {
  const web = await boot({ remote: `\nremote:\n  hosts: ["${TS_HOST}"]\n  allow_http_decisions: true\n` })
  try {
    const decide = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    const other = addDevice(web.dir, { name: "Other", platform: "web", access: "read" }, { stateDir: web.stateDir })
    const assertScope = (res: Res) => {
      assert.equal(res.status, 403)
      assert.equal(res.headers["cache-control"], "no-store")
      assert.deepEqual(JSON.parse(res.body), { error: "scope" })
    }
    for (const host of [`127.0.0.1:${web.port}`, TS_HOST]) {
      assertScope(await call(web.port, "/api/pair/start", {
        method: "POST",
        headers: { Authorization: `Bearer ${decide.token}`, Host: host, "Content-Type": "application/json" },
        body: JSON.stringify({ access: "read" }),
      }))
      assertScope(await call(web.port, "/api/pair/cancel", {
        method: "POST",
        headers: { Authorization: `Bearer ${decide.token}`, Host: host, "Content-Type": "application/json" },
        body: "{}",
      }))
      assertScope(await call(web.port, `/api/devices/${other.device.id}/revoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${decide.token}`, Host: host, Origin: `http://127.0.0.1:${web.port}` },
      }))
    }
  } finally { await web.done() }
})

test("openboard web --socket serves Tailscale HTTPS decisions", async () => {
  const project = tmpProject(); assert.equal(project.cli(["init"]).code, 0)
  const home = mkdtempSync(join(tmpdir(), "ob-cli-home-"))
  const cfg = join(project.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts: ["${TS_HOST}"]\n`)
  const xdg = join(home, "state"); mkdirSync(xdg, { mode: 0o700 }); chmodSync(xdg, 0o700)
  const sockDir = join(xdg, "openboard"); mkdirSync(sockDir, { mode: 0o700 }); chmodSync(sockDir, 0o700)
  const socketPath = join(sockDir, "web.sock")
  let out = ""
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--socket", socketPath], {
    cwd: project.dir,
    env: { ...process.env, HOME: home, XDG_STATE_HOME: xdg, TMPDIR: process.env.TMPDIR || tmpdir(), OPENBOARD_PROXY_TOKEN: "cli-proxy-secret" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.stdout?.on("data", (chunk) => { out += chunk })
  child.stderr?.on("data", (chunk) => { out += chunk })
  try {
    const deadline = Date.now() + 12_000
    while (!out.includes("unix://") && child.exitCode === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 40))
    assert.match(out, /unix:\/\//, out)
    assert.equal(statSync(socketPath).mode & 0o777, 0o600)
    const proxy = await tlsProxy(socketPath, "cli-proxy-secret")
    try {
      const card = gate(project.dir)
      const dev = addDevice(project.dir, { name: "Phone", platform: "ios", access: "decide" }, { env: { HOME: home, XDG_STATE_HOME: xdg } })
      const queued = await viaTls(proxy.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen })
      assert.equal(queued.status, 202)
      const env = { ...process.env, HOME: home, XDG_STATE_HOME: xdg, TMPDIR: process.env.TMPDIR || tmpdir() }
      const pairOut = execFileSync(process.execPath, [join(ROOT, "src/main.ts"), "pair", "--access", "decide", "--address", TS_HOST, "--json", "--no-wait"], {
        cwd: project.dir, env, encoding: "utf8",
      })
      const started = JSON.parse(pairOut) as { code: string; fingerprint: string }
      const exchanged = await viaTls(proxy.port, "POST", "/api/pair/exchange", "unused", { code: started.code, device_name: "Phone", platform: "ios", expected_fingerprint: started.fingerprint })
      assert.equal(exchanged.status, 200, exchanged.body)
      const bearer = (JSON.parse(exchanged.body) as { token?: string }).token
      assert.equal(typeof bearer, "string")
      const pairedCard = gate(project.dir)
      const approved = await viaTls(proxy.port, "POST", "/api/action", bearer!, { action: "approve", id: pairedCard.id, seen: pairedCard.seen })
      assert.equal(approved.status, 202)
    } finally { await proxy.close() }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
      await new Promise((resolve) => child.once("exit", resolve))
    }
    rmSync(home, { recursive: true, force: true })
  }
})

function httpUnixProxy(socketPath: string, rewrite: (headers: Record<string, string | string[] | undefined>) => void) {
  const proxy = createServer((req, res) => {
    const headers: Record<string, string | string[] | undefined> = { ...req.headers }
    rewrite(headers)
    const up = unixRequest({ socketPath, path: req.url, method: req.method, headers }, (got) => { res.writeHead(got.statusCode ?? 502, got.headers); got.pipe(res) })
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end() })
    req.pipe(up)
  })
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    proxy.listen(0, "127.0.0.1", () => {
      const addr = proxy.address()
      resolve({ port: typeof addr === "object" && addr ? addr.port : 0, close: () => new Promise((done) => proxy.close(() => done())) })
    })
  })
}

test("unauthenticated unix proxy cannot promote a spoofed https proto", async () => {
  const web = await boot({ remote: `\nremote:\n  hosts: ["${TS_HOST}"]\n`, socket: true })
  const socketPath = web.socketPath!
  const proxy = await httpUnixProxy(socketPath, (headers) => {
    headers.host = "localhost"
    headers["x-forwarded-host"] = TS_HOST
    headers["x-forwarded-for"] = "100.64.0.2"
    delete headers["x-openboard-proxy-token"]
  })
  try {
    const card = gate(web.dir)
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    const spoof = { Host: "localhost", "X-Forwarded-Host": TS_HOST, "X-Forwarded-Proto": "https", "X-Forwarded-For": "100.64.0.2" }
    const action = await send(proxy.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen }, spoof)
    assert.equal(action.status, 403)
    assert.deepEqual(JSON.parse(action.body), { error: "http_read_only" })
    const exchanged = await send(proxy.port, "POST", "/api/pair/exchange", "unused", { code: "1111-1111", device_name: "X", platform: "ios" }, spoof)
    assert.equal(exchanged.status, 403)
    assert.deepEqual(JSON.parse(exchanged.body), { error: "tls_required" })
  } finally { await proxy.close(); await web.done() }
})

test("authenticated unix proxy that advertises http rejects a spoofed https decision", async () => {
  const token = "plain-proxy-secret"
  const web = await boot({ remote: `\nremote:\n  hosts: ["${TS_HOST}"]\n`, socket: true, proxyToken: token })
  const socketPath = web.socketPath!
  const proxy = await httpUnixProxy(socketPath, (headers) => {
    headers.host = "localhost"
    headers["x-forwarded-host"] = TS_HOST
    headers["x-forwarded-proto"] = "http"
    headers["x-forwarded-for"] = "100.64.0.2"
    headers["x-openboard-proxy-token"] = token
  })
  try {
    const card = gate(web.dir)
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    const spoof = { Host: "localhost", "X-Forwarded-Host": TS_HOST, "X-Forwarded-Proto": "https", "X-Forwarded-For": "100.64.0.2" }
    const action = await send(proxy.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen }, spoof)
    assert.equal(action.status, 403)
    assert.deepEqual(JSON.parse(action.body), { error: "http_read_only" })
  } finally { await proxy.close(); await web.done() }
})

test("concurrent unix binds do not change process umask", async () => {
  const saved = process.umask(0o022)
  const a = ownDir("ob-umask-a-"); const b = ownDir("ob-umask-b-")
  const sa = createServer(); const sb = createServer()
  try {
    const [ba, bb] = await Promise.all([
      bindWebListener(sa, { port: 0, host: "127.0.0.1", socketPath: join(a.dir, "a.sock"), registryParent: a.registryParent }),
      bindWebListener(sb, { port: 0, host: "127.0.0.1", socketPath: join(b.dir, "b.sock"), registryParent: b.registryParent }),
    ])
    assert.equal(process.umask(0o022), 0o022)
    const made = join(a.dir, "kept"); mkdirSync(made)
    assert.equal(statSync(made).mode & 0o100, 0o100)
    await ba.close(sa); await bb.close(sb)
  } finally { process.umask(saved); rmSync(a.dir, { recursive: true, force: true }); rmSync(b.dir, { recursive: true, force: true }) }
})
