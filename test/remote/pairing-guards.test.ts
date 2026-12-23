import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { EventEmitter } from "node:events"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {  tmpProject , shellLeaseRegistry } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())
const SERVER = join(process.cwd(), "src/web/server.ts")

type Res = { status: number; body: string; headers: http.IncomingHttpHeaders }

function post(opts: { port?: number; socketPath?: string; path: string; headers?: Record<string, string>; body: string }): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: opts.socketPath ? undefined : "127.0.0.1",
      port: opts.port,
      socketPath: opts.socketPath,
      path: opts.path,
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(opts.body)), ...opts.headers },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }))
    })
    req.on("error", reject)
    req.end(opts.body)
  })
}

function project() {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  return p
}

function fresh() {
  return mkdtempSync(join(TMP, "openboard-guard-"))
}

function hold(root: string, stateDir: string): { child: ChildProcess; port: Promise<number> } {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const code = `import { startWeb } from ${JSON.stringify(SERVER)}\nconst web = await startWeb({ root: process.env.OB_ROOT, host: "127.0.0.1", port: 0, stateDir: process.env.OB_STATE, registryParent: process.env.OB_REG })\nconsole.log(JSON.stringify({ port: web.port }))\nawait new Promise((resolve) => { process.once("SIGTERM", () => { void web.close().then(() => resolve(0)) }) })\n`
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code], {
    env: { ...process.env, OB_ROOT: root, OB_STATE: stateDir, OB_REG: shellLeaseRegistry() },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const port = new Promise<number>((resolve, reject) => {
    let buf = ""
    const err: Buffer[] = []
    child.stderr?.on("data", (chunk) => err.push(chunk))
    child.stdout?.on("data", (chunk) => {
      buf += chunk.toString()
      const line = buf.split("\n").find((item) => item.startsWith("{"))
      if (!line) return
      resolve(JSON.parse(line).port as number)
    })
    child.once("exit", (status) => reject(new Error(`holder exited ${status}: ${Buffer.concat(err).toString()}`)))
  })
  return { child, port }
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode) return
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
  child.kill("SIGTERM")
  await exited
}

test("trailing space in a state directory stays on the write and read guards", async () => {
  const { protectedPaths, readDenies } = await import("../../src/sandbox.ts")
  const p = project()
  const xdg = fresh()
  const stateDir = join(xdg, "openboard-space ")
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "guard", stateDir, registryParent: shellLeaseRegistry() })
  try {
    assert.equal(protectedPaths(p.dir, process.env, { parent: shellLeaseRegistry() }).includes(stateDir), true)
    assert.equal(readDenies(process.env, [], [], process.platform, { parent: shellLeaseRegistry() }).active.includes(stateDir), true)
  } finally {
    await web.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("a live listener rejects a second process bound to another state directory", async () => {
  const p = project()
  const xdg = fresh()
  const held = hold(p.dir, join(xdg, "state-a"))
  try {
    await held.port
    await assert.rejects(
      () => startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "guard", stateDir: join(xdg, "state-b"), registryParent: shellLeaseRegistry() }),
      /conflicting state directory/,
    )
  } finally {
    await stop(held.child)
  }
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "guard", stateDir: join(xdg, "state-b"), registryParent: shellLeaseRegistry() })
  await web.close()
  rmSync(xdg, { recursive: true, force: true })
})

test("malformed exchanges share the board rate limit across processes", async () => {
  const p = project()
  const xdg = fresh()
  const stateDir = join(xdg, "openboard", "instances")
  const held = hold(p.dir, stateDir)
  const parent = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "guard", stateDir, registryParent: shellLeaseRegistry() })
  const send = (port: number) => post({ port, path: "/api/pair/exchange", headers: { host: `127.0.0.1:${port}`, "content-type": "text/plain" }, body: "nope" })
  try {
    const childPort = await held.port
    for (let i = 0; i < 6; i++) assert.equal((await send(childPort)).status, 415)
    for (let i = 0; i < 4; i++) assert.equal((await send(parent.port)).status, 415)
    const limited = await send(parent.port)
    assert.equal(limited.status, 429)
    assert.equal(JSON.parse(limited.body).error, "rate_limited")
  } finally {
    await parent.close()
    await stop(held.child)
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("exchange follows a stripping proxy and the unix socket, and rejects a rewritten loopback or multi-hop proto", async () => {
  const p = project()
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nremote:\n  hosts:\n    - mac.tail.ts.net\n")
  const xdg = fresh()
  const stateDir = join(xdg, "openboard", "instances")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "guard", stateDir, proxyToken: "test-proxy-secret", registryParent: shellLeaseRegistry() })
  const { readWebRuntime } = await import("../../src/web/remote/pair-runtime.ts")
  const relay = (mutate: (headers: Record<string, string | string[] | undefined>) => void) => http.createServer((req, res) => {
    const headers: Record<string, string | string[] | undefined> = { ...req.headers }
    delete headers["x-forwarded-proto"]
    delete headers.forwarded
    mutate(headers)
    const up = http.request({ hostname: "127.0.0.1", port: web.port, path: req.url, method: req.method, headers }, (proxied) => {
      res.writeHead(proxied.statusCode ?? 502, proxied.headers)
      proxied.pipe(res)
    })
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end() })
    req.pipe(up)
  })
  const good = relay((headers) => { headers.host = "mac.tail.ts.net"; headers["x-forwarded-proto"] = "https"; headers["x-forwarded-for"] = "203.0.113.8"; headers["x-openboard-proxy-token"] = "test-proxy-secret" })
  const bad = relay((headers) => { headers.host = `127.0.0.1:${web.port}`; headers["x-forwarded-host"] = "mac.tail.ts.net"; headers["x-forwarded-for"] = "203.0.113.9" })
  const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)))
  try {
    const started = JSON.parse((await post({ port: web.port, path: "/api/pair/start", headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.pairToken}` }, body: JSON.stringify({ access: "read" }) })).body) as { code: string }
    const goodPort = await listen(good)
    const ok = await post({
      port: goodPort,
      path: "/api/pair/exchange",
      headers: { host: `127.0.0.1:${goodPort}`, "x-forwarded-proto": "http", forwarded: "proto=http" },
      body: JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }),
    })
    assert.equal(ok.status, 200, ok.body)

    const badPort = await listen(bad)
    const blocked = await post({
      port: badPort,
      path: "/api/pair/exchange",
      headers: { host: `127.0.0.1:${badPort}` },
      body: JSON.stringify({ code: "2222-2222", device_name: "X", platform: "web" }),
    })
    assert.equal(blocked.status, 403)
    assert.equal(JSON.parse(blocked.body).error, "tls_required")

    const socketPath = readWebRuntime(p.dir, { stateDir })?.record.socket
    assert.equal(typeof socketPath, "string")
    const next = JSON.parse((await post({ port: web.port, path: "/api/pair/start", headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.pairToken}` }, body: JSON.stringify({ access: "read" }) })).body) as { code: string }
    const viaSock = await post({ socketPath, path: "/api/pair/exchange", body: JSON.stringify({ code: next.code, device_name: "Phone", platform: "ios" }) })
    assert.equal(viaSock.status, 200, viaSock.body)

    const multi = await post({
      port: web.port,
      path: "/api/pair/exchange",
      headers: { host: "mac.tail.ts.net", "x-forwarded-proto": "https, https" },
      body: JSON.stringify({ code: "3333-3333", device_name: "X", platform: "web" }),
    })
    assert.equal(multi.status, 403)
    assert.equal(JSON.parse(multi.body).error, "tls_required")
  } finally {
    await new Promise<void>((resolve) => good.close(() => resolve()))
    await new Promise<void>((resolve) => bad.close(() => resolve()))
    await web.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("pair start is refused when the private socket failed to bind", async () => {
  const { PairingManager } = await import("../../src/web/remote/pairing.ts")
  const { handlePairRoute } = await import("../../src/web/remote/pair-http.ts")
  const mgr = new PairingManager()
  let status = 0
  let body = ""
  let extra: Record<string, string> = {}
  const req = Object.assign(new EventEmitter(), {
    method: "POST",
    url: "/api/pair/start",
    headers: { authorization: `Bearer ${mgr.adminToken}` },
    rawHeaders: [],
    socket: {},
    pause() {},
  })
  handlePairRoute("POST", "/api/pair/start", req as unknown as IncomingMessage, { headersSent: false } as ServerResponse, {
    root: TMP,
    boundPort: 1,
    boundAddress: "127.0.0.1",
    listenHost: "127.0.0.1",
    remoteHosts: [],
    pairing: mgr,
    unixSocket: true, localPair: true,
    pairSocketError: "bind failed",
    getIdentity: () => ({ id: "id", fingerprint: "a".repeat(64) }),
    json: (_res, code, payload, headers) => { status = code; body = JSON.stringify(payload); extra = headers ?? {} },
    empty: (_res, code) => { status = code },
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(status, 503)
  assert.equal(JSON.parse(body).error, "pair_socket_unavailable")
  assert.equal(extra["Cache-Control"], "no-store")
  mgr.close()
})

test("allow_read cannot lift pairing state or the socket directory", async () => {
  const { readDenies } = await import("../../src/sandbox.ts")
  const { shortSocketDir } = await import("../../src/web/remote/pair-runtime.ts")
  const home = fresh()
  const env = { HOME: home, XDG_STATE_HOME: join(home, "xdg") }
  const stateDir = join(home, "xdg", "openboard")
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const sock = shortSocketDir()
  try { mkdirSync(sock, { mode: 0o700 }) } catch { /* already present */ }
  chmodSync(sock, 0o700)
  const plan = readDenies(env, [], [join(stateDir, "runtime.json"), join(sock, "pair.sock")])
  assert.equal(plan.active.includes(stateDir), true)
  assert.equal(plan.removed.includes(stateDir), false)
  assert.equal(plan.active.includes(sock), true)
  assert.equal(plan.removed.includes(sock), false)
  rmSync(home, { recursive: true, force: true })
})
