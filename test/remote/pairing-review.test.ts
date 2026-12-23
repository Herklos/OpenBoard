import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import https from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {  tmpProject , shellLeaseRegistry } from "../helpers.ts"
import { readDevices } from "../../src/web/remote/devices.ts"

const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())
const PROXY = "test-proxy-secret"

type Res = { status: number; body: string; headers: http.IncomingHttpHeaders }

function post(port: number, path: string, headers: Record<string, string>, body: string, socketPath?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: socketPath ? undefined : "127.0.0.1", port: socketPath ? undefined : port, socketPath, path, method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }))
    })
    req.on("error", reject)
    req.end()
  })
}

function freshState() {
  return mkdtempSync(join(TMP, "openboard-review-"))
}

function project() {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  return p
}

test("loopback requests carrying X-OpenBoard-Proxy-Token are rejected on local-only pair routes", async () => {
  const p = project()
  const stateDir = join(freshState(), "instances")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  try {
    const token = { host: `127.0.0.1:${web.port}`, "x-openboard-proxy-token": "spoofed" }
    const start = await post(web.port, "/api/pair/start", { ...token, authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))
    assert.equal(start.status, 403)
    const exchange = await post(web.port, "/api/pair/exchange", token, JSON.stringify({ code: "1111-1111", device_name: "Phone", platform: "ios" }))
    assert.equal(exchange.status, 403)
    assert.equal(JSON.parse(exchange.body).error, "tls_required")
  } finally {
    await web.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test("two listeners share pairing start, exchange, replay, and the board-wide attempt window", async () => {
  const p = project()
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  const a = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  const b = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  try {
    assert.notEqual(a.token, a.pairToken)
    const boardAuth = await post(b.port, "/api/pair/start", { host: `127.0.0.1:${b.port}`, authorization: `Bearer ${a.token}` }, JSON.stringify({ access: "read" }))
    assert.equal(boardAuth.status, 401)

    const started = JSON.parse((await post(a.port, "/api/pair/start", { host: `127.0.0.1:${a.port}`, authorization: `Bearer ${a.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    const exchanged = await post(b.port, "/api/pair/exchange", { host: `127.0.0.1:${b.port}` }, JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }))
    assert.equal(exchanged.status, 200, exchanged.body)
    const deviceToken = (JSON.parse(exchanged.body) as { token?: string }).token
    assert.equal(typeof deviceToken, "string")
    assert.ok(deviceToken && deviceToken.length > 20)
    const replay = await post(a.port, "/api/pair/exchange", { host: `127.0.0.1:${a.port}` }, JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }))
    assert.equal(replay.status, 409)
    assert.equal(JSON.parse(replay.body).error, "code_used")

    const windowed = JSON.parse((await post(a.port, "/api/pair/start", { host: `127.0.0.1:${a.port}`, authorization: `Bearer ${a.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    for (let i = 0; i < 5; i++) assert.equal((await post(b.port, "/api/pair/exchange", { host: `127.0.0.1:${b.port}` }, JSON.stringify({ code: "2222-2222", device_name: "A", platform: "web" }))).status, 401)
    for (let i = 0; i < 5; i++) assert.notEqual((await post(a.port, "/api/pair/exchange", { host: `127.0.0.1:${a.port}` }, JSON.stringify({ code: "3333-3333", device_name: "B", platform: "web" }))).status, 429)
    const limited = await post(a.port, "/api/pair/exchange", { host: `127.0.0.1:${a.port}` }, JSON.stringify({ code: windowed.code, device_name: "C", platform: "web" }))
    assert.equal(limited.status, 429)
    assert.equal(JSON.parse(limited.body).error, "rate_limited")

    const second = JSON.parse((await post(a.port, "/api/pair/start", { host: `127.0.0.1:${a.port}`, authorization: `Bearer ${a.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    await a.close()
    const afterClose = await post(b.port, "/api/pair/exchange", { host: `127.0.0.1:${b.port}` }, JSON.stringify({ code: second.code, device_name: "Late", platform: "ios" }))
    assert.equal(afterClose.status, 401)
  } finally {
    await a.close().catch(() => {})
    await b.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("custom stateDir joins the write guard only after registration, and registration failure does not enable pairing", async () => {
  const { protectedPaths, writesProtected } = await import("../../src/sandbox.ts")
  const { registerStateDir, writeWebRuntime } = await import("../../src/web/remote/pair-runtime.ts")
  const p = project()
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  const before = protectedPaths(p.dir, process.env, { parent: shellLeaseRegistry() })
  assert.equal(before.includes(stateDir), false)
  assert.equal(writesProtected(p.dir, before, "write", { path: join(stateDir, "secret.json") }), false)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  try {
    const after = protectedPaths(p.dir, process.env, { parent: shellLeaseRegistry() })
    assert.equal(after.includes(stateDir), true)
    assert.equal(writesProtected(p.dir, after, "write", { path: join(stateDir, "secret.json") }), true)
  } finally {
    await web.close()
  }

  const bad = join(xdg, "bad\nstate")
  const warnings: string[] = []
  let degraded: Awaited<ReturnType<typeof startWeb>> | undefined
  try {
    degraded = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir: bad, warn: (msg) => warnings.push(msg), registryParent: shellLeaseRegistry() })
    assert.match(warnings.join("\n"), /not registered/)
    assert.equal((await get(degraded.port, "/api/snapshot", { authorization: `Bearer ${degraded.token}` })).status, 200)
    const inst = JSON.parse((await get(degraded.port, "/api/instance", { authorization: `Bearer ${degraded.token}` })).body) as { capabilities: { pairing: boolean } }; assert.equal(inst.capabilities.pairing, false)
    const started = await post(degraded.port, "/api/pair/start", { host: `127.0.0.1:${degraded.port}`, authorization: `Bearer ${degraded.pairToken}` }, JSON.stringify({ access: "read" })); assert.equal(started.status, 503)
    assert.equal(existsSync(bad), false); assert.equal(protectedPaths(p.dir, process.env, { parent: shellLeaseRegistry() }).some((dir) => dir.includes("bad\nstate")), false)
  } finally {
    await degraded?.close()
  }
  warnings.length = 0
  writeWebRuntime(p.dir, { runtime_id: "x", pid: process.pid, host: "127.0.0.1", port: 1, token: "t" }, { stateDir: bad, warn: (msg) => warnings.push(msg) })
  assert.ok(warnings.length >= 1)
  assert.equal(existsSync(bad), false)

  const sock = join(xdg, "sock")
  mkdirSync(sock, { mode: 0o700 })
  writeFileSync(join(sock, "dirs"), "not-a-directory\n")
  const custom = join(xdg, "custom-openboard")
  mkdirSync(custom, { mode: 0o700 })
  assert.equal(registerStateDir(custom, sock), false)
  rmSync(xdg, { recursive: true, force: true })
})

test("exchange accepts direct local and trusted HTTPS proxy paths, and rejects everything else", async () => {
  const { PairingManager } = await import("../../src/web/remote/pairing.ts")
  const { handlePairRoute } = await import("../../src/web/remote/pair-http.ts")
  const p = project()
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  const mgr = new PairingManager({ root: p.dir, stateDir })
  const remote = "mac.tail.ts.net"
  const json = (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => {
    res.writeHead(status, { "content-type": "application/json", ...extra })
    res.end(JSON.stringify(body))
  }
  const ctx = () => ({
    root: p.dir, boundPort: 0, boundAddress: "127.0.0.1", listenHost: "127.0.0.1", remoteHosts: [remote], stateDir, pairing: mgr, proxyToken: PROXY,
    getIdentity: () => ({ id: "id", fingerprint: "a".repeat(64) }),
    json, empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => { res.writeHead(status, extra); res.end() },
  })
  const srv = http.createServer((req, res) => { handlePairRoute(req.method ?? "GET", (req.url ?? "/").split("?")[0]!, req, res, { ...ctx(), boundPort: (srv.address() as { port: number }).port }) })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as { port: number }).port
  const bodyFor = (code: string) => JSON.stringify({ code, device_name: "Phone", platform: "ios" })
  try {
    const directCode = (await mgr.startAsync({ access: "read", host: "127.0.0.1", fingerprint: "a".repeat(64) })).code
    const direct = await post(port, "/api/pair/exchange", { host: `127.0.0.1:${port}` }, bodyFor(directCode))
    assert.equal(direct.status, 403)
    assert.equal(JSON.parse(direct.body).error, "tls_required")
    const { startPairSocket } = await import("../../src/web/remote/pair-http.ts")
    const pairSock = await startPairSocket(() => ({ ...ctx(), boundPort: port }), { root: p.dir, stateDir, runtimeId: mgr.ownerId })
    const unixCode = (await mgr.startAsync({ access: "read", host: "127.0.0.1", fingerprint: "a".repeat(64) })).code
    const viaUnix = await post(0, "/api/pair/exchange", { host: `127.0.0.1:${port}` }, bodyFor(unixCode), pairSock.socketPath)
    assert.equal(viaUnix.status, 200, viaUnix.body)
    await pairSock.close()
    const open = http.createServer((req, res) => { handlePairRoute(req.method ?? "GET", (req.url ?? "/").split("?")[0]!, req, res, { ...ctx(), remoteHosts: [], boundPort: (open.address() as { port: number }).port }) })
    await new Promise<void>((resolve) => open.listen(0, "127.0.0.1", () => resolve()))
    const openPort = (open.address() as { port: number }).port
    const localCode = (await mgr.startAsync({ access: "read", host: "127.0.0.1", fingerprint: "a".repeat(64) })).code
    const local = await post(openPort, "/api/pair/exchange", { host: `127.0.0.1:${openPort}` }, bodyFor(localCode))
    assert.equal(local.status, 200, local.body)
    await new Promise<void>((resolve) => open.close(() => resolve()))

    const httpsCode = (await mgr.startAsync({ access: "read", host: remote, fingerprint: "a".repeat(64) })).code
    const proxied = await post(port, "/api/pair/exchange", { host: remote, "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.8", "x-openboard-proxy-token": PROXY }, bodyFor(httpsCode))
    assert.equal(proxied.status, 200, proxied.body)

    const fwdCode = (await mgr.startAsync({ access: "read", host: remote, fingerprint: "a".repeat(64) })).code
    const forwarded = await post(port, "/api/pair/exchange", { host: remote, forwarded: "proto=https;for=203.0.113.8", "x-openboard-proxy-token": PROXY }, bodyFor(fwdCode))
    assert.equal(forwarded.status, 200, forwarded.body)

    const plain = await post(port, "/api/pair/exchange", { host: remote, "x-forwarded-proto": "http", "x-forwarded-for": "203.0.113.8", "x-openboard-proxy-token": PROXY }, bodyFor("2222-2222"))
    assert.equal(plain.status, 403)
    assert.equal(JSON.parse(plain.body).error, "tls_required")
    assert.equal(plain.headers["cache-control"], "no-store")

    const missing = await post(port, "/api/pair/exchange", { host: remote, "x-forwarded-for": "203.0.113.8", "x-openboard-proxy-token": PROXY }, bodyFor("2222-2222"))
    assert.equal(missing.status, 403)
    assert.equal(JSON.parse(missing.body).error, "tls_required")

    const conflict = await post(port, "/api/pair/exchange", { host: remote, "x-forwarded-proto": "http, https", "x-forwarded-for": "203.0.113.8", "x-openboard-proxy-token": PROXY }, bodyFor("2222-2222"))
    assert.equal(conflict.status, 403)
    assert.equal(JSON.parse(conflict.body).error, "tls_required")

    let lanStatus = 0
    let lanBody = ""
    let lanHeaders: Record<string, string> = {}
    const fakeReq = Object.assign(new EventEmitter(), { method: "POST", url: "/api/pair/exchange", headers: { host: "192.168.1.10:3000" }, rawHeaders: [], socket: { remoteAddress: "192.168.1.42" }, pause() {} })
    handlePairRoute("POST", "/api/pair/exchange", fakeReq as unknown as IncomingMessage, { headersSent: false } as ServerResponse, {
      ...ctx(), boundPort: 3000, boundAddress: "192.168.1.10", listenHost: "192.168.1.10",
      json: (_res, status, body, extra) => { lanStatus = status; lanBody = JSON.stringify(body); lanHeaders = extra ?? {} },
    })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(lanStatus, 403)
    assert.equal(JSON.parse(lanBody).error, "tls_required")
    assert.equal(lanHeaders["Cache-Control"], "no-store")
  } finally {
    mgr.close()
    await new Promise<void>((resolve) => srv.close(() => resolve()))
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("custom stateDir stays on the sandbox guards after the short socket dir is removed", async () => {
  const { protectedPaths, readDenies } = await import("../../src/sandbox.ts")
  const { openboardProtectedDirs, shortSocketDir } = await import("../../src/web/remote/pair-runtime.ts")
  const p = project()
  const xdg = freshState()
  const fallback = freshState()
  const stateDir = join(xdg, "custom-openboard")
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  const sock = shortSocketDir(fallback)
  try {
    await web.close()
    mkdirSync(sock, { recursive: true, mode: 0o700 })
    rmSync(sock, { recursive: true, force: true })
    assert.equal(existsSync(shortSocketDir()), true)
    assert.equal(protectedPaths(p.dir, process.env, { parent: shellLeaseRegistry() }).includes(stateDir), true)
    assert.equal(readDenies(process.env, [], [], process.platform, { parent: shellLeaseRegistry() }).active.includes(stateDir), true)
    assert.equal(openboardProtectedDirs(process.env, false, fallback, { parent: shellLeaseRegistry() }).includes(stateDir), true)
  } finally {
    await web.close().catch(() => {})
    rmSync(xdg, { recursive: true, force: true })
    rmSync(fallback, { recursive: true, force: true })
  }
})

test("a failed listen releases the board binding so another stateDir can start", async () => {
  const p = project()
  const blocker = http.createServer((_req, res) => { res.end("busy") })
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()))
  const port = (blocker.address() as { port: number }).port
  const dirA = freshState()
  const dirB = freshState()
  try {
    await assert.rejects(() => startWeb({ root: p.dir, host: "127.0.0.1", port, version: "review", stateDir: join(dirA, "state-a"), registryParent: shellLeaseRegistry() }))
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir: join(dirB, "state-b"), registryParent: shellLeaseRegistry() })
    assert.equal(typeof web.port, "number")
    await web.close()
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  }
})

test("pairing capability is false and pair start is 503 when the pair socket cannot bind", async () => {
  const p = project()
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const script = join(xdg, "degraded.ts")
  writeFileSync(script, `
import { Server } from "node:net"
const orig = Server.prototype.listen
Server.prototype.listen = function (...args) {
  if (typeof args[0] === "string" && args[0].endsWith(".sock")) {
    const error = Object.assign(new Error("denied"), { code: "EACCES" })
    process.nextTick(() => this.emit("error", error))
    return this
  }
  return orig.apply(this, args)
}
const { startWeb } = await import(${JSON.stringify(join(process.cwd(), "src/web/server.ts"))})
const web = await startWeb({ root: ${JSON.stringify(p.dir)}, host: "127.0.0.1", port: 0, version: "review", stateDir: ${JSON.stringify(stateDir)}, registryParent: ${JSON.stringify(shellLeaseRegistry())} })
process.stdout.write(JSON.stringify({ port: web.port, token: web.token, pairToken: web.pairToken }) + "\\n")
await new Promise((resolve) => process.once("SIGTERM", resolve))
await web.close()
`)
  const child = spawn(process.execPath, [script], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] })
  const err: Buffer[] = []
  child.stderr.on("data", (chunk) => err.push(chunk))
  const line = await new Promise<string>((resolve, reject) => {
    let buf = ""
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString()
      const nl = buf.indexOf("\n")
      if (nl >= 0) resolve(buf.slice(0, nl))
    })
    child.once("exit", (code) => reject(new Error(`degraded child exited ${code}: ${Buffer.concat(err).toString()}`)))
  })
  try {
    const info = JSON.parse(line) as { port: number; token: string; pairToken: string }
    const inst = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: info.port, path: "/api/instance", headers: { host: `127.0.0.1:${info.port}`, authorization: `Bearer ${info.token}` } }, (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk) => chunks.push(chunk))
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
      })
      req.on("error", reject)
      req.end()
    })
    assert.equal(inst.status, 200, inst.body)
    assert.equal((JSON.parse(inst.body) as { capabilities: { pairing: boolean } }).capabilities.pairing, false)
    const started = await post(info.port, "/api/pair/start", { host: `127.0.0.1:${info.port}`, authorization: `Bearer ${info.pairToken}` }, JSON.stringify({ access: "read" }))
    assert.equal(started.status, 503, started.body)
    assert.equal(JSON.parse(started.body).error, "pair_socket_unavailable")
  } finally {
    child.kill("SIGTERM")
    await new Promise((resolve) => child.once("exit", resolve))
    rmSync(xdg, { recursive: true, force: true })
  }
})

function tlsRequest(port: number, path: string, headers: Record<string, string>, body: string, cert: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: "127.0.0.1", port, path, method: "POST", rejectUnauthorized: false, ca: readFileSync(cert), headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

test("a real TLS-terminating proxy can exchange, direct loopback still works, and spoofed or wildcard-only starts do not", async () => {
  const work = freshState()
  const key = join(work, "key.pem")
  const cert = join(work, "cert.pem")
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "1", "-nodes", "-subj", "/CN=localhost"], { stdio: "ignore" })
    const p = project()
    const cfg = join(p.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nremote:\n  hosts:\n    - mac.tail.ts.net\n")
    const stateDir = join(work, "instances")
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, proxyToken: PROXY, registryParent: shellLeaseRegistry() })
    const proxy = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      const headers: Record<string, string | string[] | undefined> = { ...req.headers }
      for (const name of Object.keys(headers)) {
        if (name === "forwarded" || name.startsWith("x-forwarded-") || name === "x-openboard-proxy-token") delete headers[name]
      }
      headers.host = "mac.tail.ts.net"
      headers["x-forwarded-proto"] = "https"
      headers["x-forwarded-for"] = req.socket.remoteAddress ?? "127.0.0.1"
      headers["x-openboard-proxy-token"] = PROXY
      const up = http.request({ hostname: "127.0.0.1", port: web.port, path: req.url, method: req.method, headers }, (proxied) => {
        res.writeHead(proxied.statusCode ?? 502, proxied.headers)
        proxied.pipe(res)
      })
      up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end() })
      req.pipe(up)
    })
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve()))
    const proxyPort = (proxy.address() as { port: number }).port
    try {
      const started = JSON.parse((await post(web.port, "/api/pair/start", { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
      const viaProxy = await tlsRequest(proxyPort, "/api/pair/exchange", { host: "evil.example", "x-forwarded-proto": "http", "x-forwarded-for": "198.51.100.9", forwarded: "proto=http" }, JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }), cert)
      assert.equal(viaProxy.status, 200, viaProxy.body)

      const directCode = JSON.parse((await post(web.port, "/api/pair/start", { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
      const direct = await post(web.port, "/api/pair/exchange", { host: `127.0.0.1:${web.port}` }, JSON.stringify({ code: directCode.code, device_name: "Laptop", platform: "web" }))
      assert.equal(direct.status, 403)
      assert.equal(JSON.parse(direct.body).error, "tls_required")
      const { readWebRuntime } = await import("../../src/web/remote/pair-runtime.ts")
      const socketPath = readWebRuntime(p.dir, { stateDir })?.record.socket
      const viaUnix = await post(0, "/api/pair/exchange", {}, JSON.stringify({ code: directCode.code, device_name: "Laptop", platform: "web" }), socketPath)
      assert.equal(viaUnix.status, 200, viaUnix.body)

      const httpProto = await post(web.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "x-forwarded-proto": "http", "x-forwarded-for": "203.0.113.8" }, JSON.stringify({ code: "2222-2222", device_name: "X", platform: "web" }))
      assert.equal(httpProto.status, 403)
      assert.equal(JSON.parse(httpProto.body).error, "tls_required")
      const bare = await post(web.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "x-forwarded-proto": "https" }, JSON.stringify({ code: "2222-2222", device_name: "X", platform: "web" }))
      assert.equal(bare.status, 403)
      assert.equal(JSON.parse(bare.body).error, "tls_required")
      const multi = await post(web.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "x-forwarded-proto": "https, https", "x-forwarded-for": "203.0.113.8" }, JSON.stringify({ code: "2222-2222", device_name: "X", platform: "web" }))
      assert.equal(multi.status, 403)
      assert.equal(JSON.parse(multi.body).error, "tls_required")
    } finally {
      await new Promise<void>((resolve) => proxy.close(() => resolve()))
      await web.close()
    }

    const wild = project()
    const wildCfg = join(wild.dir, ".board", "config.yaml")
    writeFileSync(wildCfg, readFileSync(wildCfg, "utf8") + "\nremote:\n  hosts:\n    - \"*.ts.net\"\n")
    const wildState = join(work, "wild")
    mkdirSync(wildState, { recursive: true, mode: 0o700 })
    const wildWeb = await startWeb({ root: wild.dir, host: "127.0.0.1", port: 0, version: "review", stateDir: wildState, registryParent: shellLeaseRegistry() })
    try {
      const omitted = await post(wildWeb.port, "/api/pair/start", { host: `127.0.0.1:${wildWeb.port}`, authorization: `Bearer ${wildWeb.pairToken}` }, JSON.stringify({ access: "read" }))
      assert.equal(omitted.status, 400, omitted.body)
      assert.equal(JSON.parse(omitted.body).error, "address_required")
    } finally {
      await wildWeb.close()
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test("invalid remote.hosts fails closed on TCP exchange", async () => {
  const p = project()
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nremote:\n  hosts:\n    - \"not a host\"\n")
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  try {
    const res = await post(web.port, "/api/pair/exchange", { host: `127.0.0.1:${web.port}` }, JSON.stringify({ code: "2222-2222", device_name: "Phone", platform: "ios" }))
    assert.equal(res.status, 403)
    assert.equal(JSON.parse(res.body).error, "tls_required")
    assert.equal(res.headers["cache-control"], "no-store")
  } finally {
    await web.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("dropping a remote host before an in-flight exchange commits does not mint a device", async () => {
  const { PairingManager } = await import("../../src/web/remote/pairing.ts")
  const { handlePairRoute } = await import("../../src/web/remote/pair-http.ts")
  const p = project()
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  const mgr = new PairingManager({ root: p.dir, stateDir })
  const started = await mgr.startAsync({ access: "read", host: "mac.tail.ts.net", fingerprint: "a".repeat(64) })
  let hosts = ["mac.tail.ts.net"]
  let checks = 0
  const body = Buffer.from(JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }))
  const req = Object.assign(new EventEmitter(), {
    method: "POST", url: "/api/pair/exchange",
    headers: { host: "mac.tail.ts.net", "content-type": "application/json", "content-length": String(body.length), "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.8", "x-openboard-proxy-token": PROXY },
    rawHeaders: [], socket: { remoteAddress: "127.0.0.1", destroy() {} }, pause() {},
  })
  let status = 0
  let payload = ""
  try {
    handlePairRoute("POST", "/api/pair/exchange", req as unknown as IncomingMessage, { headersSent: false, once() {} } as unknown as ServerResponse, {
      root: p.dir, boundPort: 3000, boundAddress: "127.0.0.1", listenHost: "127.0.0.1", remoteHosts: hosts, stateDir, pairing: mgr, proxyToken: PROXY,
      getIdentity: () => ({ id: "id", fingerprint: "a".repeat(64) }),
      getTransportState: () => { checks += 1; if (checks >= 3) hosts = []; return { remoteHosts: hosts, remoteInvalid: false } },
      json: (_res, code, value) => { status = code; payload = JSON.stringify(value) },
      empty: (_res, code) => { status = code },
    })
    await new Promise((resolve) => setImmediate(resolve))
    req.emit("data", body)
    req.emit("end")
    for (let i = 0; i < 20 && status === 0; i++) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(status, 403)
    assert.equal(JSON.parse(payload).error, "tls_required")
    assert.equal(readDevices(p.dir, { stateDir }).length, 0)
    const again = await mgr.exchangeDeviceAsync(started.code, { name: "Phone", platform: "ios" })
    assert.equal(again.ok, true, JSON.stringify(again))
  } finally {
    mgr.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("dropping a remote host during a wrong-code exchange does not burn the code", async () => {
  const { PairingManager } = await import("../../src/web/remote/pairing.ts"); const { handlePairRoute } = await import("../../src/web/remote/pair-http.ts")
  const p = project(); const xdg = freshState(); const stateDir = join(xdg, "openboard", "instances")
  const mgr = new PairingManager({ root: p.dir, stateDir })
  const started = await mgr.startAsync({ access: "read", host: "mac.tail.ts.net", fingerprint: "b".repeat(64) })
  let hosts = ["mac.tail.ts.net"]
  let checks = 0
  const body = Buffer.from(JSON.stringify({ code: "0000-0000", device_name: "Phone", platform: "ios" }))
  const req = Object.assign(new EventEmitter(), { method: "POST", url: "/api/pair/exchange", headers: { host: "mac.tail.ts.net", "content-type": "application/json", "content-length": String(body.length), "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.8", "x-openboard-proxy-token": PROXY }, rawHeaders: [], socket: { remoteAddress: "127.0.0.1", destroy() {} }, pause() {} })
  let status = 0, payload = ""
  const json = (_res: unknown, code: number, value?: unknown) => { status = code; payload = value === undefined ? "" : JSON.stringify(value) }
  try {
    handlePairRoute("POST", "/api/pair/exchange", req as unknown as IncomingMessage, { headersSent: false, once() {} } as unknown as ServerResponse, {
      root: p.dir, boundPort: 3000, boundAddress: "127.0.0.1", listenHost: "127.0.0.1", remoteHosts: hosts, stateDir, pairing: mgr, proxyToken: PROXY,
      getIdentity: () => ({ id: "id", fingerprint: "b".repeat(64) }),
      getTransportState: () => { if (++checks >= 3) hosts = []; return { remoteHosts: hosts, remoteInvalid: false } },
      json, empty: json,
    })
    await new Promise((resolve) => setImmediate(resolve)); req.emit("data", body); req.emit("end")
    for (let i = 0; i < 20 && status === 0; i++) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(status, 403); assert.equal(JSON.parse(payload).error, "tls_required")
    const again = await mgr.exchangeDeviceAsync(started.code, { name: "Phone", platform: "ios" })
    assert.equal(again.ok, true, JSON.stringify(again))
  } finally { mgr.close(); rmSync(xdg, { recursive: true, force: true }) }
})

test("pairing paths reject a disallowed host with tls_required and no-store on early errors", async () => {
  const p = project()
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  try {
    const rejected = await post(web.port, "/api/pair/exchange", { host: "evil.example" }, JSON.stringify({ code: "2222-2222", device_name: "Phone", platform: "ios" }))
    assert.equal(rejected.status, 403)
    assert.equal(JSON.parse(rejected.body).error, "tls_required")
    assert.equal(rejected.headers["cache-control"], "no-store")
    const denied = await get(web.port, "/api/pair/exchange?token=abc")
    assert.equal(denied.status, 401)
    assert.equal(denied.headers["cache-control"], "no-store")
    const huge = `/api/pair/exchange?${"x".repeat(2100)}`
    const tooLong = await get(web.port, huge)
    assert.equal(tooLong.status, 414)
    assert.equal(tooLong.headers["cache-control"], "no-store")
  } finally {
    await web.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("remote hosts without a proxy token reject loopback forwarding headers", async () => {
  const p = project()
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nremote:\n  hosts:\n    - mac.tail.ts.net\n")
  const xdg = freshState()
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir: join(xdg, "instances"), registryParent: shellLeaseRegistry() })
  try {
    const res = await post(web.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.8" }, JSON.stringify({ code: "2222-2222", device_name: "Phone", platform: "ios" }))
    assert.equal(res.status, 403)
    assert.equal(JSON.parse(res.body).error, "tls_required")
  } finally {
    await web.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("only the TLS proxy that injects the proxy token can exchange", async () => {
  const work = freshState()
  const key = join(work, "key.pem")
  const cert = join(work, "cert.pem")
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "1", "-nodes", "-subj", "/CN=localhost"], { stdio: "ignore" })
    const p = project()
    const cfg = join(p.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nremote:\n  hosts:\n    - mac.tail.ts.net\n")
    const stateDir = join(work, "instances")
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, proxyToken: PROXY, registryParent: shellLeaseRegistry() })
    const proxy = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      const headers: Record<string, string | string[] | undefined> = { ...req.headers }
      for (const name of Object.keys(headers)) {
        if (name === "forwarded" || name.startsWith("x-forwarded-") || name === "x-openboard-proxy-token") delete headers[name]
      }
      headers.host = "mac.tail.ts.net"
      headers["x-forwarded-proto"] = "https"
      headers["x-forwarded-for"] = req.socket.remoteAddress ?? "127.0.0.1"
      headers["x-openboard-proxy-token"] = PROXY
      const up = http.request({ hostname: "127.0.0.1", port: web.port, path: req.url, method: req.method, headers }, (proxied) => {
        res.writeHead(proxied.statusCode ?? 502, proxied.headers)
        proxied.pipe(res)
      })
      up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end() })
      req.pipe(up)
    })
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve()))
    const proxyPort = (proxy.address() as { port: number }).port
    const body = JSON.stringify({ code: "2222-2222", device_name: "Phone", platform: "ios" })
    const forwarded = { host: "mac.tail.ts.net", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.8" }
    try {
      const missing = await post(web.port, "/api/pair/exchange", forwarded, body)
      assert.equal(missing.status, 403)
      assert.equal(JSON.parse(missing.body).error, "tls_required")
      const wrong = await post(web.port, "/api/pair/exchange", { ...forwarded, "x-openboard-proxy-token": "nope" }, body)
      assert.equal(wrong.status, 403)
      assert.equal(JSON.parse(wrong.body).error, "tls_required")
      const started = JSON.parse((await post(web.port, "/api/pair/start", { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
      const viaProxy = await tlsRequest(proxyPort, "/api/pair/exchange", { host: "evil.example", "x-forwarded-proto": "http", "x-forwarded-for": "198.51.100.9", forwarded: "proto=http", "x-openboard-proxy-token": "nope" }, JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }), cert)
      assert.equal(viaProxy.status, 200, viaProxy.body)
    } finally {
      await new Promise<void>((resolve) => proxy.close(() => resolve()))
      await web.close()
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
