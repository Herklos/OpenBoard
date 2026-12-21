import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { tmpProject } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())

type Res = { status: number; body: string; headers: http.IncomingHttpHeaders }

function post(port: number, path: string, headers: Record<string, string>, body: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }))
    })
    req.on("error", reject)
    req.end(body)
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

test("two listeners share pairing start, exchange, replay, and the board-wide attempt window", async () => {
  const p = project()
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  const a = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir })
  const b = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir })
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
  const before = protectedPaths(p.dir, process.env)
  assert.equal(before.includes(stateDir), false)
  assert.equal(writesProtected(p.dir, before, "write", { path: join(stateDir, "secret.json") }), false)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir })
  try {
    const after = protectedPaths(p.dir, process.env)
    assert.equal(after.includes(stateDir), true)
    assert.equal(writesProtected(p.dir, after, "write", { path: join(stateDir, "secret.json") }), true)
  } finally {
    await web.close()
  }

  const bad = join(xdg, "bad\nstate")
  await assert.rejects(() => startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir: bad }), /not registered/)
  assert.equal(protectedPaths(p.dir, process.env).some((dir) => dir.includes("bad\nstate")), false)
  const warnings: string[] = []
  writeWebRuntime(p.dir, { runtime_id: "x", pid: process.pid, host: "127.0.0.1", port: 1, token: "t" }, { stateDir: bad, warn: (msg) => warnings.push(msg) })
  assert.ok(warnings.length >= 1)
  if (existsSync(bad)) assert.equal(readdirSync(bad).some((name) => name.endsWith(".web.json")), false)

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
    root: p.dir, boundPort: 0, boundAddress: "127.0.0.1", listenHost: "127.0.0.1", remoteHosts: [remote], stateDir, pairing: mgr,
    getIdentity: () => ({ id: "id", fingerprint: "a".repeat(64) }),
    json, empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => { res.writeHead(status, extra); res.end() },
  })
  const srv = http.createServer((req, res) => { handlePairRoute(req.method ?? "GET", (req.url ?? "/").split("?")[0]!, req, res, { ...ctx(), boundPort: (srv.address() as { port: number }).port }) })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as { port: number }).port
  const bodyFor = (code: string) => JSON.stringify({ code, device_name: "Phone", platform: "ios" })
  try {
    const local = await mgr.startAsync({ access: "read", host: "127.0.0.1", fingerprint: "a".repeat(64) })
    const direct = await post(port, "/api/pair/exchange", { host: `127.0.0.1:${port}` }, bodyFor(local.code))
    assert.equal(direct.status, 200, direct.body)
    assert.equal(typeof (JSON.parse(direct.body) as { token?: string }).token, "string")

    const httpsCode = (await mgr.startAsync({ access: "read", host: remote, fingerprint: "a".repeat(64) })).code
    const proxied = await post(port, "/api/pair/exchange", { host: remote, "x-forwarded-proto": "https" }, bodyFor(httpsCode))
    assert.equal(proxied.status, 200, proxied.body)

    const fwdCode = (await mgr.startAsync({ access: "read", host: remote, fingerprint: "a".repeat(64) })).code
    const forwarded = await post(port, "/api/pair/exchange", { host: remote, forwarded: "proto=https" }, bodyFor(fwdCode))
    assert.equal(forwarded.status, 200, forwarded.body)

    const plain = await post(port, "/api/pair/exchange", { host: remote, "x-forwarded-proto": "http" }, bodyFor("2222-2222"))
    assert.equal(plain.status, 403)
    assert.equal(JSON.parse(plain.body).error, "tls_required")
    assert.equal(plain.headers["cache-control"], "no-store")

    const missing = await post(port, "/api/pair/exchange", { host: remote }, bodyFor("2222-2222"))
    assert.equal(missing.status, 403)
    assert.equal(JSON.parse(missing.body).error, "tls_required")

    const conflict = await post(port, "/api/pair/exchange", { host: remote, "x-forwarded-proto": "http, https" }, bodyFor("2222-2222"))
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
