import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import type { IncomingMessage } from "node:http"
import https from "node:https"
import { join } from "node:path"
import test from "node:test"
import { putBytes } from "../../src/attachments/store.ts"
import { loadConfig } from "../../src/config.ts"
import { pendingHash } from "../../src/inbox.ts"
import { Board, stepLabel } from "../../src/store.ts"
import { parseRemote } from "../../src/web/remote/config.ts"
import { addDevice, parseDeviceStore } from "../../src/web/remote/devices.ts"
import { isSecureDecisionTransport } from "../../src/web/remote/host.ts"
import { createWriteLimiter } from "../../src/web/remote/policy/http.ts"
import { readPrivateFile, withStateLockAsync, writePrivateFileAtomic } from "../../src/web/remote/state.ts"
import { startWeb } from "../../src/web/server.ts"
import { refreshRemoteConfig } from "../../src/web/remote/watch.ts"
import { shellLeaseRegistry, tmpProject } from "../helpers.ts"

const TMP = process.env.TMPDIR || "/tmp"
const VERSION = "0.13.0-test"
const TS_HOST = "mac.tail.ts.net"
const PROXY = "test-proxy-secret"

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string }
type Caps = { write: boolean; decide: boolean; http_decisions: boolean }

function call(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c: Buffer) => chunks.push(c))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(opts.body)
  })
}

function remoteBlock(lines: string[]): string {
  return `\nremote:\n${lines.map((line) => `  ${line}`).join("\n")}\n`
}

function seed(dir: string) {
  const boardDir = join(dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const gateOf = (title: string, plan: string, rev: string) => {
    const row = board.file({ kind: "spec_row", title }, "planner")
    board.claim("planner", { session: plan, model: "anthropic/claude-opus-5-5", agent: "planner" }, row.id)
    board.submit(plan, row.id, { summary: "draft" })
    board.claim("reviewer", { session: rev, model: "openai/gpt-6.2-sol", agent: "reviewer" }, row.id)
    board.verify(rev, row.id, { verdict: "accept" })
    const rec = board.get(row.id)
    return {
      id: row.id,
      seen: { phase: rec.run.phase, step: stepLabel(rec.flow[rec.run.pos]) ?? "", pendingHash: pendingHash(rec) },
    }
  }
  const approve = gateOf("Approve me", "s-plan-a", "s-rev-a")
  const reject = gateOf("Reject me", "s-plan-b", "s-rev-b")
  const parent = board.file({ kind: "spec_row", title: "Parent" }, "planner")
  board.claim("planner", { session: "s-plan-c", model: "anthropic/claude-opus-5-5", agent: "planner" }, parent.id)
  board.submit("s-plan-c", parent.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-c", model: "openai/gpt-6.2-sol", agent: "reviewer" }, parent.id)
  board.verify("s-rev-c", parent.id, { verdict: "accept" })
  board.decide(parent.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, parent.id)
  const task = board.file({ kind: "task", title: "Ask", cites: [parent.id] }, "planner")
  board.submit("s-split", parent.id, { summary: "tasks" })
  board.claim("builder", { session: "s-b", model: "openai/gpt-6.2-sol", agent: "builder" }, task.id)
  board.block("s-b", task.id, "question", "Which store?", "technical")
  const askRef = board.events.at(-1)!.seq
  board.release("s-b", task.id, "waiting for an answer")
  board.close()
  return { approve, reject, askId: task.id, askRef }
}

async function setup(remote?: string, opts: { write?: boolean; proxyToken?: string } = {}) {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const cards = seed(p.dir)
  if (remote) {
    const cfg = join(p.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + remote)
  }
  const stateDir = mkdtempSync(join(TMP, "openboard-s4-"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: opts.write ?? true, version: VERSION, stateDir, proxyToken: opts.proxyToken, registryParent: shellLeaseRegistry() })
  return {
    dir: p.dir,
    cards,
    ...web,
    async done() {
      await web.close()
      rmSync(stateDir, { recursive: true, force: true })
    },
  }
}

function send(port: number, method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body === undefined ? undefined : JSON.stringify(body)
  return call(port, path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(raw ? { "Content-Type": "application/json" } : {}), ...headers },
    body: raw,
  })
}

function assertErr(res: Res, error: string) {
  assert.equal(res.status, 403)
  assert.equal(res.headers["cache-control"], "no-store")
  assert.deepEqual(JSON.parse(res.body), { error })
}

function assertQueued(res: Res) {
  assert.equal(res.status, 202)
  assert.equal(typeof (JSON.parse(res.body) as { queued?: unknown }).queued, "string")
}

function caps(res: Res): Caps {
  assert.equal(res.status, 200)
  return (JSON.parse(res.body) as { capabilities: Caps }).capabilities
}

function transport(headers: Record<string, string>, socket: { encrypted?: boolean; remoteAddress?: string }, proxyToken?: string) {
  return isSecureDecisionTransport({ headers, socket } as IncomingMessage, [TS_HOST], 0, "127.0.0.1", proxyToken)
}

test("parseRemote accepts allow_http_decisions and rejects bad values and unknown keys", () => {
  assert.deepEqual(parseRemote(undefined), { hosts: [], allow_http_decisions: false })
  assert.deepEqual(parseRemote({}), { hosts: [], allow_http_decisions: false })
  assert.deepEqual(parseRemote({ hosts: [TS_HOST] }), { hosts: [TS_HOST], allow_http_decisions: false })
  assert.equal(parseRemote({ allow_http_decisions: true }).allow_http_decisions, true)
  assert.equal(parseRemote({ allow_http_decisions: false }).allow_http_decisions, false)
  assert.throws(() => parseRemote({ allow_http_decisions: "yes" }), /allow_http_decisions/)
  assert.throws(() => parseRemote({ allow_http_decisions: 1 }), /allow_http_decisions/)
  assert.throws(() => parseRemote({ extra: true }), /remote\.extra/)
})

test("isSecureDecisionTransport trusts TLS and a proxied loopback Tailscale https hop", () => {
  const hop = { host: TS_HOST, "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.9", "x-openboard-proxy-token": PROXY }
  assert.equal(transport({}, { encrypted: true, remoteAddress: "203.0.113.9" }), true)
  assert.equal(transport(hop, { remoteAddress: "127.0.0.1" }, PROXY), true)
  assert.equal(transport(hop, { remoteAddress: "127.0.0.1" }), false)
  assert.equal(transport({ ...hop, "x-openboard-proxy-token": "nope" }, { remoteAddress: "127.0.0.1" }, PROXY), false)
  assert.equal(transport({ host: TS_HOST, forwarded: "proto=https", "x-forwarded-for": "203.0.113.9", "x-openboard-proxy-token": PROXY }, { remoteAddress: "127.0.0.1" }, PROXY), false)
  assert.equal(transport({ host: TS_HOST, "x-forwarded-proto": "https" }, { encrypted: false, remoteAddress: "203.0.113.9" }, PROXY), false)
  assert.equal(transport({ host: "127.0.0.1:9", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.9", "x-openboard-proxy-token": PROXY }, { remoteAddress: "127.0.0.1" }, PROXY), false)
  assert.equal(transport({ host: TS_HOST, "x-forwarded-proto": "http, https", "x-forwarded-for": "203.0.113.9", "x-openboard-proxy-token": PROXY }, { remoteAddress: "127.0.0.1" }, PROXY), false)
  assert.equal(transport({ host: TS_HOST, "x-forwarded-proto": "https", forwarded: "proto=http", "x-forwarded-for": "203.0.113.9", "x-openboard-proxy-token": PROXY }, { remoteAddress: "127.0.0.1" }, PROXY), false)
  for (const loop of ["127.0.0.1", "localhost"]) {
    const headers = { host: TS_HOST, "x-forwarded-host": loop, forwarded: `host=${loop};proto=https;for=100.64.0.1`, "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.9", "x-openboard-proxy-token": PROXY }
    assert.equal(isSecureDecisionTransport({ headers, socket: { remoteAddress: "127.0.0.1" } } as IncomingMessage, [TS_HOST, loop], 0, "127.0.0.1", PROXY), false)
  }
})

test("a read device token cannot write or decide and can revoke itself over plain HTTP", async () => {
  const web = await setup()
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    const origin = `http://127.0.0.1:${web.port}`
    const got = caps(await send(web.port, "GET", "/api/instance", dev.token))
    assert.equal(got.write, false)
    assert.equal(got.decide, false)
    for (const path of ["/api/chat", "/api/attachments/storage", "/api/snapshot"]) {
      const res = await send(web.port, "GET", path, dev.token)
      assert.equal(res.status, 200)
      assert.equal((JSON.parse(res.body) as { write: boolean }).write, false)
    }
    const headers = { Origin: origin }
    const bodies: Array<[string, string, unknown]> = [
      ["POST", "/api/action", { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }],
      ["POST", "/api/action", { action: "reject", id: web.cards.reject.id, seen: web.cards.reject.seen, note: "no" }],
      ["POST", "/api/action", { action: "answer", id: web.cards.askId, text: "SQLite." }],
      ["POST", "/api/action", { action: "file", kind: "task", title: "Nope" }],
      ["POST", "/api/action", { action: "requeue", id: web.cards.askId, note: "later" }],
      ["PUT", "/api/settings", { changes: [] }],
      ["POST", "/api/settings/pause", {}],
      ["POST", "/api/chat", { text: "hi" }],
      ["PUT", "/api/attachment", { id: web.cards.askId }],
      ["POST", "/api/attachments/commit", { commit: false }],
    ]
    for (const [method, path, body] of bodies) assertErr(await send(web.port, method, path, dev.token, body, headers), "scope")
    assertErr(await send(web.port, "DELETE", "/api/inbox/abc", dev.token, undefined, headers), "scope")
    const revoked = await send(web.port, "POST", "/api/devices/self/revoke", dev.token)
    assert.equal(revoked.status, 200)
    const self = JSON.parse(revoked.body) as { revoked?: unknown; id?: unknown }
    assert.equal(self.revoked, true)
    assert.equal(typeof self.id, "string")
  } finally { await web.done() }
})

test("a decide token over plain HTTP is read-only for decisions unless allow_http_decisions is set", async () => {
  const web = await setup()
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const origin = `http://127.0.0.1:${web.port}`
    const got = caps(await send(web.port, "GET", "/api/instance", dev.token))
    assert.equal(got.write, false)
    assert.equal(got.decide, false)
    assert.equal(got.http_decisions, false)
    const headers = { Origin: origin }
    for (const body of [
      { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen },
      { action: "reject", id: web.cards.reject.id, seen: web.cards.reject.seen, note: "no" },
      { action: "answer", id: web.cards.askId, text: "SQLite." },
    ]) assertErr(await send(web.port, "POST", "/api/action", dev.token, body, headers), "http_read_only")
    for (const body of [
      { action: "file", kind: "task", title: "Nope" },
      { action: "edit", id: web.cards.askId },
      { action: "requeue", id: web.cards.askId, note: "later" },
      { action: "cancel", id: web.cards.askId, note: "stop" },
      { action: "choose", id: web.cards.askId, option: "a", hash: "ab" },
      { action: "overrule", id: web.cards.askId, ref: 1, text: "No." },
      { action: "proposal_reject", proposalId: "p-1", via: "web" },
      { action: "runner_resume", role: "builder" },
      { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen, proposalId: "p-1", via: "web" },
    ]) assertErr(await send(web.port, "POST", "/api/action", dev.token, body, headers), "scope")
    for (const [method, path, body] of [
      ["PUT", "/api/settings", { changes: [] }],
      ["POST", "/api/settings/pause", {}],
      ["POST", "/api/chat", { text: "hi" }],
      ["PUT", "/api/attachment", { id: web.cards.askId }],
      ["POST", "/api/attachments/commit", { commit: false }],
    ] as const) assertErr(await send(web.port, method, path, dev.token, body, headers), "scope")
    assertErr(await send(web.port, "DELETE", "/api/inbox/abc", dev.token, undefined, headers), "scope")
    const revoked = await send(web.port, "POST", "/api/devices/self/revoke", dev.token)
    assert.equal(revoked.status, 200)
    const self = JSON.parse(revoked.body) as { revoked?: unknown; id?: unknown }
    assert.equal(self.revoked, true)
    assert.equal(typeof self.id, "string")
  } finally { await web.done() }
})

function tlsCall(port: number, method: string, path: string, headers: Record<string, string>, body: string | undefined, cert: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: "127.0.0.1", port, path, method, rejectUnauthorized: false, ca: readFileSync(cert), headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

test("a decide token can approve, reject, and answer over a real TLS proxy and not via spoofed proto", async () => {
  const web = await setup(remoteBlock([`hosts:`, `  - ${JSON.stringify(TS_HOST)}`]), { proxyToken: PROXY })
  const work = mkdtempSync(join(TMP, "openboard-s4-tls-"))
  const key = join(work, "key.pem")
  const cert = join(work, "cert.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "1", "-nodes", "-subj", "/CN=localhost"], { stdio: "ignore" })
  const proxy = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const headers: Record<string, string | string[] | undefined> = { ...req.headers }
    for (const name of Object.keys(headers)) {
      if (name === "forwarded" || name.startsWith("x-forwarded-") || name === "x-openboard-proxy-token") delete headers[name]
    }
    headers.host = TS_HOST
    headers["x-forwarded-proto"] = "https"
    headers["x-forwarded-for"] = req.socket.remoteAddress ?? "127.0.0.1"
    headers["x-openboard-proxy-token"] = PROXY
    const up = request({ hostname: "127.0.0.1", port: web.port, path: req.url, method: req.method, headers }, (proxied) => {
      res.writeHead(proxied.statusCode ?? 502, proxied.headers)
      proxied.pipe(res)
    })
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end() })
    req.pipe(up)
  })
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve()))
  const proxyPort = (proxy.address() as { port: number }).port
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const via = (method: string, path: string, body?: unknown) => {
      const raw = body === undefined ? undefined : JSON.stringify(body)
      return tlsCall(proxyPort, method, path, { authorization: `Bearer ${dev.token}`, host: "evil.example", origin: `https://${TS_HOST}`, ...(raw ? { "content-type": "application/json" } : {}) }, raw, cert)
    }
    const got = caps(await via("GET", "/api/instance"))
    assert.equal(got.write, false)
    assert.equal(got.decide, true)
    assert.equal(got.http_decisions, false)
    for (const body of [
      { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen },
      { action: "reject", id: web.cards.reject.id, seen: web.cards.reject.seen, note: "no" },
      { action: "answer", id: web.cards.askId, text: "SQLite.", ref: web.cards.askRef },
    ]) assertQueued(await via("POST", "/api/action", body))
    assertErr(await via("POST", "/api/action", { action: "file", kind: "task", title: "Nope" }), "scope")
    const spoof = { Host: TS_HOST, "X-Forwarded-Proto": "https", "X-Forwarded-For": "203.0.113.9" }
    const approve = { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }
    assertErr(await send(web.port, "POST", "/api/action", dev.token, approve, spoof), "http_read_only")
    assertErr(await send(web.port, "POST", "/api/action", dev.token, approve, { ...spoof, "X-OpenBoard-Proxy-Token": "nope" }), "http_read_only")
    assertErr(await send(web.port, "POST", "/api/action", dev.token, approve, { Host: TS_HOST, Forwarded: "proto=https", "X-Forwarded-For": "203.0.113.9", "X-OpenBoard-Proxy-Token": PROXY }), "http_read_only")
    assert.equal(caps(await send(web.port, "GET", "/api/instance", dev.token, undefined, spoof)).decide, false)
  } finally {
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
    rmSync(work, { recursive: true, force: true })
    await web.done()
  }
})

test("allow_http_decisions lets a decide token decide on plain HTTP until config reload clears it", async () => {
  const web = await setup(remoteBlock(["allow_http_decisions: true"]))
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const headers = { Origin: `http://127.0.0.1:${web.port}` }
    const got = caps(await send(web.port, "GET", "/api/instance", dev.token))
    assert.equal(got.write, false)
    assert.equal(got.decide, true)
    assert.equal(got.http_decisions, true)
    for (const body of [
      { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen },
      { action: "reject", id: web.cards.reject.id, seen: web.cards.reject.seen, note: "no" },
      { action: "answer", id: web.cards.askId, text: "SQLite.", ref: web.cards.askRef },
    ]) assertQueued(await send(web.port, "POST", "/api/action", dev.token, body, headers))
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "file", kind: "task", title: "Nope" }, headers), "scope")
    assertErr(await send(web.port, "PUT", "/api/settings", dev.token, { changes: [] }, headers), "scope")
    assertErr(await send(web.port, "POST", "/api/chat", dev.token, { text: "hi" }, headers), "scope")
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8").replace("allow_http_decisions: true", "allow_http_decisions: false"))
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, headers), "http_read_only")
  } finally { await web.done() }
})

function hold(port: number, path: string, headers: Record<string, string>, body: string) {
  let done!: (value: Res) => void
  let fail!: (error: unknown) => void
  const result = new Promise<Res>((resolve, reject) => { done = resolve; fail = reject })
  const payload = Buffer.from(body)
  const req = request({ hostname: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", "content-length": String(payload.length), ...headers } }, (res) => {
    const chunks: Buffer[] = []
    res.on("data", (chunk) => chunks.push(chunk))
    res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
  })
  req.on("error", fail)
  req.flushHeaders()
  return { result, finish: () => req.end(payload) }
}

test("removing a remote host rejects an in-flight plain HTTP decision", async () => {
  const web = await setup(remoteBlock([`hosts:`, `  - ${JSON.stringify(TS_HOST)}`, "allow_http_decisions: true"]))
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const body = JSON.stringify({ action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen })
    const pending = hold(web.port, "/api/action", { host: TS_HOST, authorization: `Bearer ${dev.token}`, origin: `http://${TS_HOST}` }, body)
    await new Promise((resolve) => setTimeout(resolve, 40))
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8").replace(/hosts:\n    - .+\n/, "hosts: []\n"))
    pending.finish()
    const res = await pending.result
    assert.equal(res.status, 403)
    assert.deepEqual(readdirSync(join(web.dir, ".board", "inbox")).filter((name) => name.endsWith(".json")), [])
  } finally { await web.done() }
})

test("denied device actions do not consume the shared write quota", async () => {
  const web = await setup()
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const headers = { Origin: `http://127.0.0.1:${web.port}` }
    for (let i = 0; i < 31; i++) {
      assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "file", kind: "task", title: "Nope" }, headers), "scope")
      assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, headers), "http_read_only")
    }
    const wrote = await send(web.port, "POST", "/api/chat", web.token, { text: "still open" }, headers)
    assert.equal(wrote.status, 202)
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, `${readFileSync(cfg, "utf8")}\nremote:\n  allow_http_decisions: true\n`)
    assertQueued(await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, headers))
  } finally { await web.done() }
})

test("localhost malformed remote config returns http_read_only JSON with no-store", async () => {
  const web = await setup(remoteBlock([`hosts:`, `  - ${JSON.stringify(TS_HOST)}`]))
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, `${readFileSync(cfg, "utf8")}\nobservability: []\n`)
    const headers = { Origin: `http://127.0.0.1:${web.port}` }
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "file", kind: "task", title: "Nope" }, headers), "scope")
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, headers), "http_read_only")
  } finally { await web.done() }
})

test("a device bearer on pair exchange over plain HTTP with remote hosts gets scope", async () => {
  const web = await setup(remoteBlock([`hosts:`, `  - ${JSON.stringify(TS_HOST)}`]))
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    assertErr(await send(web.port, "POST", "/api/pair/exchange", dev.token, { code: "2222-2222", device_name: "Phone", platform: "ios" }, { Host: TS_HOST }), "scope")
  } finally { await web.done() }
})

test("a device bearer cannot exchange a pair code or mutate a read-only inbox", async () => {
  const web = await setup(undefined, { write: false })
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    assertErr(await send(web.port, "POST", "/api/pair/exchange", dev.token, { code: "2222-2222", device_name: "Phone", platform: "ios" }), "scope")
    assertErr(await send(web.port, "DELETE", "/api/inbox/abc", dev.token), "scope")
  } finally { await web.done() }
})

test("a device preview stays read-only", async () => {
  const web = await setup()
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    const board = join(web.dir, ".board")
    const heif = Buffer.alloc(16)
    heif.write("ftyp", 4, "ascii")
    heif.write("heic", 8, "ascii")
    const blob = putBytes(board, heif)
    rmSync(join(board, "cache"), { recursive: true, force: true })
    const res = await send(web.port, "GET", `/api/attachment/${blob.sha256}/preview`, dev.token)
    assert.equal(res.status, 404)
    assert.equal(existsSync(join(board, "cache", "previews")), false)
  } finally { await web.done() }
})

test("a malformed config.yaml cannot enable allow_http_decisions", async () => {
  const web = await setup(remoteBlock([`hosts:`, `  - ${JSON.stringify(TS_HOST)}`, "allow_http_decisions: true"]))
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const headers = { Host: TS_HOST, Origin: `http://${TS_HOST}` }
    assert.equal(caps(await send(web.port, "GET", "/api/instance", dev.token, undefined, headers)).http_decisions, true)
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, `${readFileSync(cfg, "utf8")}\nobservability: []\n`)
    assert.equal(caps(await send(web.port, "GET", "/api/instance", dev.token, undefined, headers)).http_decisions, false)
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, headers), "http_read_only")
  } finally { await web.done() }
})

test("a late http_read_only denial does not retain a device write quota charge", async () => {
  const web = await setup(remoteBlock(["allow_http_decisions: true"]))
  try {
    const card = web.cards.approve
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
    const locking = withStateLockAsync(web.dir, { stateDir: web.stateDir }, async () => { await held })
    const pending = send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen })
    const inboxLock = join(web.dir, ".board", "inbox", ".lock")
    const deadline = Date.now() + 5000
    while (!existsSync(inboxLock) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    assert.equal(existsSync(inboxLock), true)
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8").replace("allow_http_decisions: true", "allow_http_decisions: false"))
    release()
    await locking
    assertErr(await pending, "http_read_only")
    writeFileSync(cfg, readFileSync(cfg, "utf8").replace("allow_http_decisions: false", "allow_http_decisions: true"))
    const burn = { action: "approve" }
    for (let i = 0; i < 30; i++) {
      const status = (await send(web.port, "POST", "/api/action", dev.token, burn)).status
      assert.notEqual(status, 429, `quota retained after late denial at attempt ${i + 1}`)
    }
    assert.equal((await send(web.port, "POST", "/api/action", dev.token, burn)).status, 429)
  } finally { await web.done() }
})

test("createWriteLimiter refund removes only that reservation", () => {
  const limiter = createWriteLimiter(10, 60_000)
  const auth = { kind: "web" as const }
  const r1 = limiter.accept(auth, 1000)
  const r2 = limiter.accept(auth, 2000)
  assert.ok(r1)
  assert.ok(r2)
  r1()
  r1()
  for (let i = 0; i < 9; i++) assert.ok(limiter.accept(auth, 3000 + i))
  assert.equal(limiter.accept(auth, 4000), false)
})

test("concurrent same clickId late denials refund and do not poison replay", async () => {
  const web = await setup(remoteBlock(["allow_http_decisions: true"]))
  try {
    const card = web.cards.approve
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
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
    const locking = withStateLockAsync(web.dir, { stateDir: web.stateDir }, async () => { await held })
    const body = { action: "approve", id: card.id, seen: card.seen, clickId: "click-deny-01" }
    const first = send(web.port, "POST", "/api/action", dev.token, body)
    const inboxLock = join(web.dir, ".board", "inbox", ".lock")
    const deadline = Date.now() + 5000
    while (!existsSync(inboxLock) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    assert.equal(existsSync(inboxLock), true)
    const second = send(web.port, "POST", "/api/action", dev.token, body)
    await new Promise((r) => setTimeout(r, 40))
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8").replace("allow_http_decisions: true", "allow_http_decisions: false"))
    release()
    await locking
    assertErr(await first, "http_read_only")
    assertErr(await second, "http_read_only")
    writeFileSync(cfg, readFileSync(cfg, "utf8").replace("allow_http_decisions: false", "allow_http_decisions: true"))
    assertQueued(await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen, clickId: "click-deny-01" }))
    for (let i = 0; i < 29; i++) assert.notEqual((await send(web.port, "POST", "/api/action", dev.token, { action: "approve" })).status, 429)
    assert.equal((await send(web.port, "POST", "/api/action", dev.token, { action: "approve" })).status, 429)
  } finally { await web.done() }
})

test("plain-HTTP click replay cannot inherit a prior success after policy tightens", async () => {
  const web = await setup(remoteBlock(["allow_http_decisions: true"]))
  try {
    const card = web.cards.approve
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    const body = { action: "approve", id: card.id, seen: card.seen, clickId: "click-ok-01" }
    assertQueued(await send(web.port, "POST", "/api/action", dev.token, body))
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8").replace("allow_http_decisions: true", "allow_http_decisions: false"))
    assertErr(await send(web.port, "POST", "/api/action", dev.token, body), "http_read_only")
  } finally { await web.done() }
})

test("refreshRemoteConfig does not advance the stamp without a reload callback", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const stamp = { v: "sentinel" }
  refreshRemoteConfig(join(p.dir, ".board"), stamp)
  assert.equal(stamp.v, "sentinel")
})

test("device click capacity cannot evict an owner replay", async () => {
  const web = await setup(remoteBlock(["allow_http_decisions: true"]))
  try {
    const card = web.cards.approve
    const origin = { Origin: `http://127.0.0.1:${web.port}` }
    const ownerBody = { action: "approve", id: card.id, seen: card.seen, clickId: "owner-keep" }
    assertQueued(await send(web.port, "POST", "/api/action", web.token, ownerBody, origin))
    const inbox = join(web.dir, ".board", "inbox")
    const ownerFiles = () => readdirSync(inbox).filter((name) => name.endsWith(".json") && readFileSync(join(inbox, name), "utf8").includes('"click":"owner-keep"'))
    assert.equal(ownerFiles().length, 1)
    const devs = Array.from({ length: 9 }, (_, i) => addDevice(web.dir, { name: `P${i}`, platform: "ios", access: "decide" }, { stateDir: web.stateDir }))
    for (const dev of devs) {
      for (let n = 0; n < 29; n++) assert.equal((await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: card.id, seen: card.seen, clickId: `d-${dev.device.id}-${n}` })).status, 200)
    }
    assertQueued(await send(web.port, "POST", "/api/action", web.token, ownerBody, origin))
    assert.equal(ownerFiles().length, 1)
  } finally { await web.done() }
})

test("decide non-decision with bad metadata and https Origin through untrusted proxy return policy JSON", async () => {
  const web = await setup(remoteBlock([`hosts:`, `  - ${JSON.stringify(TS_HOST)}`]))
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "setup_dismiss", pitch: "x", clickId: "bad", baseVersion: "nope" }, { Host: TS_HOST, Origin: `http://${TS_HOST}` }), "scope")
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, { Host: TS_HOST, Origin: `https://${TS_HOST}` }), "http_read_only")
    const cross = await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, { Host: TS_HOST, Origin: "https://evil.example" })
    assert.equal(cross.status, 403)
    assert.equal(cross.body, "")
  } finally { await web.done() }
})

test("HTTPS origin matches a proxy authority that spells port 443", async () => {
  const web = await setup(remoteBlock([`hosts:`, `  - ${JSON.stringify(TS_HOST)}`]), { proxyToken: PROXY })
  const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir: web.stateDir })
  const body = { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }
  const proof = { "X-Forwarded-Proto": "https", "X-Forwarded-For": "100.64.0.2", "X-Openboard-Proxy-Token": PROXY }
  const posted = (host: string, origin: string) => send(web.port, "POST", "/api/action", dev.token, body, { Host: host, Origin: origin, ...proof })
  try {
    assertQueued(await posted(`${TS_HOST}:443`, `https://${TS_HOST}`))
    assert.equal((await posted(`${TS_HOST}:443`, `http://${TS_HOST}`)).status, 403)
    assert.equal((await posted(`${TS_HOST}:8443`, `https://${TS_HOST}`)).status, 403)
    assert.equal((await posted(`${TS_HOST}:443`, `https://${TS_HOST}/extra`)).status, 403)
  } finally { await web.done() }
})
