import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { request as httpRequest } from "node:http"
import { createServer as createHttps, request as httpsRequest } from "node:https"
import { request as unixRequest } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../../src/config.ts"
import { pendingHash } from "../../src/inbox.ts"
import { Board, stepLabel } from "../../src/store.ts"
import { addDevice } from "../../src/web/remote/devices.ts"
import { startWeb } from "../../src/web/server.ts"
import { shellLeaseRegistry, tmpProject } from "../helpers.ts"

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

async function boot(opts: { write?: boolean; remote?: string; socketPath?: string } = {}) {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  if (opts.remote) {
    const cfg = join(project.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + opts.remote)
  }
  const stateDir = mkdtempSync(join(tmpdir(), "openboard-s4h-"))
  const web = await startWeb({
    root: project.dir, host: "127.0.0.1", port: 0, write: opts.write ?? true, version: VERSION,
    stateDir, socketPath: opts.socketPath, registryParent: shellLeaseRegistry(),
  })
  return { dir: project.dir, stateDir, ...web, async done() { await web.close(); rmSync(stateDir, { recursive: true, force: true }) } }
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

function tlsProxy(socketPath: string): Promise<{ port: number; close: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), "ob-tls-"))
  const keyFile = join(dir, "key.pem")
  const certFile = join(dir, "cert.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", keyFile, "-out", certFile, "-days", "1", "-nodes", "-subj", "/CN=mac.tail.ts.net"])
  const proxy = createHttps({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
    const headers = { ...req.headers, host: TS_HOST, "x-forwarded-proto": "https", "x-forwarded-for": "100.64.0.2" }
    delete headers["x-openboard-proxy-token"]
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
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: "127.0.0.1", port, path, method, rejectUnauthorized: false, servername: TS_HOST,
      headers: { Authorization: `Bearer ${token}`, ...(raw ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(raw)) } : {}) },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(raw)
  })
}

test("Tailscale Serve over an isolated unix socket can decide without a proxy token", async () => {
  const socketPath = join(mkdtempSync(join(tmpdir(), "ob-sock-")), "web.sock")
  writeFileSync(socketPath, "")
  const web = await boot({ remote: `\nremote:\n  hosts: ["${TS_HOST}"]\n`, socketPath })
  const proxy = await tlsProxy(socketPath)
  try {
    assert.equal(statSync(socketPath).mode & 0o777, 0o600)
    const card = gate(web.dir)
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    const info = JSON.parse((await viaTls(proxy.port, "GET", "/api/instance", dev.token)).body) as { capabilities: { decide: boolean } }
    assert.equal(info.capabilities.decide, true)
    const queued = await viaTls(proxy.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen })
    assert.equal(queued.status, 202)
    assert.equal(typeof (JSON.parse(queued.body) as { queued?: unknown }).queued, "string")
  } finally {
    await proxy.close()
    await web.done()
    rmSync(join(socketPath, ".."), { recursive: true, force: true })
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
        res.on("data", (chunk: Buffer) => { buf += chunk.toString("utf8") })
        res.on("end", () => buf.includes("event: hello") ? resolve() : reject(new Error(buf)))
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
