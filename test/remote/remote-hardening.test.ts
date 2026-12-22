import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { putBytes } from "../../src/attachments/store.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { isAllowedRequest, isLocalRequest } from "../../src/web/remote/host.ts"
import { loadInstanceIdentity } from "../../src/web/remote/instance.ts"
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

function boardConfig(yaml: string) {
  const dir = tmp()
  writeFileSync(join(dir, "config.yaml"), yaml)
  return dir
}

function openStream(port: number, headers: Record<string, string>): Promise<{ text: () => string; closed: Promise<boolean>; close: () => void }> {
  const chunks: Buffer[] = []
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: "/api/stream", method: "GET", headers }, (res) => {
      let settled = false
      const closed = new Promise<boolean>((done) => {
        const finish = (value: boolean) => { if (!settled) { settled = true; done(value) } }
        res.on("end", () => finish(true))
        res.on("close", () => finish(true))
      })
      res.on("data", (chunk) => { chunks.push(chunk); resolve({ text: () => Buffer.concat(chunks).toString("utf8"), closed, close: () => req.destroy() }) })
    })
    req.on("error", reject)
    req.end()
  })
}

async function untilIncludes(stream: { text: () => string }, needle: string) {
  const deadline = Date.now() + 4_000
  while (!stream.text().includes(needle) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
}

function eventData(text: string, name: string) {
  return text.split("\n\n").flatMap((block) => {
    const raw = new RegExp(`(?:^|\\n)event: ${name}\\ndata: (.*)`).exec(block)?.[1]
    return raw ? [JSON.parse(raw) as Record<string, unknown>] : []
  })
}

const closedWithin = (stream: { closed: Promise<boolean> }, ms: number) => Promise.race([stream.closed.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))])

async function serve(root: string, write = true, warn?: (line: string) => void) {
  const stateDir = mkdtempSync(join(TMP, "openboard-state-"))
  try {
    const web = await startWeb({ root, host: "127.0.0.1", port: 0, write, version: VERSION, stateDir, warn, registryParent: shellLeaseRegistry() })
    return { stateDir, ...web, async close() { try { await web.close() } finally { rmSync(stateDir, { recursive: true, force: true }) } } }
  } catch (error) {
    rmSync(stateDir, { recursive: true, force: true })
    throw error
  }
}

test("a non-loopback socket or a proxy client header is not local", () => {
  const headers = { host: "127.0.0.1:4242" }
  assert.equal(isLocalRequest(headers, 4242, "127.0.0.1", "127.0.0.1"), true)
  assert.equal(isLocalRequest(headers, 4242, "127.0.0.1", "::1"), true)
  assert.equal(isLocalRequest(headers, 4242, "127.0.0.1", "::ffff:127.0.0.1"), true)
  assert.equal(isLocalRequest(headers, 4242, "127.0.0.1"), true)
  for (const address of ["192.168.1.20", "::ffff:10.0.0.2", "10.1.1.1"]) assert.equal(isLocalRequest(headers, 4242, "127.0.0.1", address), false)
  for (const name of ["x-forwarded-proto", "cf-connecting-ip", "true-client-ip", "fly-client-ip"]) assert.equal(isLocalRequest({ ...headers, [name]: "1" }, 4242, "127.0.0.1", "127.0.0.1"), false)
})

test("removing a remote host is a 403 on the next activity or instance request", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  writeFileSync(cfg, base + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  const web = await serve(p.dir)
  try {
    const remote = { ...auth(web.token), host: "mac.tail.ts.net" }
    assert.equal((await call(web.port, "/api/instance", remote)).status, 200)
    writeFileSync(cfg, base + `\nremote:\n  hosts: []\n`)
    const activity = await call(web.port, "/api/activity", remote)
    const instance = await call(web.port, "/api/instance", remote)
    assert.equal(activity.status, 403)
    assert.equal(activity.body, "")
    assert.equal(instance.status, 403)
    assert.equal(instance.body, "")
  } finally { await web.close() }
})

test("an invalid runner still revokes a removed host and its SSE stream", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  writeFileSync(cfg, base + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  const web = await serve(p.dir)
  const streams: Array<{ close: () => void }> = []
  try {
    const remote = { ...auth(web.token), host: "mac.tail.ts.net" }
    const stream = await openStream(web.port, remote)
    streams.push(stream)
    await untilIncludes(stream, "event: hello")
    writeFileSync(cfg, base.replace("enabled: true", "enabled: \"no\"") + `\nremote:\n  hosts: []\n`)
    assert.equal(await closedWithin(stream, 1500), true)
    const activity = await call(web.port, "/api/activity", remote)
    const instance = await call(web.port, "/api/instance", remote)
    assert.equal(activity.status, 403)
    assert.equal(activity.body, "")
    assert.equal(instance.status, 403)
    assert.equal((await call(web.port, "/api/activity", auth(web.token))).status, 200)
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
  }
})

test("X-Forwarded-Host cannot bypass remote.hosts", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n${REMOTE_HOSTS.map((host) => `    - ${JSON.stringify(host)}`).join("\n")}\n`)
  const web = await serve(p.dir)
  try {
    const loop = `127.0.0.1:${web.port}`
    const denied = await call(web.port, "/api/instance", { ...auth(web.token), host: loop, "x-forwarded-host": "evil.example" })
    assert.equal(denied.status, 403)
    const allowed = await call(web.port, "/api/instance", { ...auth(web.token), host: loop, "x-forwarded-host": "mac.tail.ts.net" })
    assert.equal(allowed.status, 200)
    assert.equal(instanceBody(allowed.body).capabilities.write, false)
  } finally { await web.close() }
})

test("removing a remote host closes SSE streams that used it", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  writeFileSync(cfg, base + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  const web = await serve(p.dir)
  const streams: Array<{ close: () => void }> = []
  try {
    const remote = await openStream(web.port, { ...auth(web.token), host: "mac.tail.ts.net" })
    const loop = await openStream(web.port, auth(web.token))
    streams.push(remote, loop)
    writeFileSync(cfg, base + `\nremote:\n  hosts: []\n`)
    assert.equal(await closedWithin(remote, 1500), true)
    assert.equal(await closedWithin(loop, 200), false)
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
  }
})

test("Via and Tailscale headers make a loopback Host remote", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await serve(p.dir)
  try {
    for (const extra of [{ via: "1.1 proxy" }, { "tailscale-user-login": "user@example.com" }]) {
      const headers = { ...auth(web.token), ...extra }
      assert.equal((await call(web.port, "/api/instance", headers)).status, 403)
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
  const web = await serve(p.dir)
  try {
    const forwarded = { ...auth(web.token), "x-forwarded-for": "100.64.0.2" }
    assert.equal((await call(web.port, "/api/instance", forwarded)).status, 403)
    const denied = await post(web.port, "/api/action", { ...forwarded, origin: `http://127.0.0.1:${web.port}` }, "{}")
    assert.equal(denied.status, 403)
  } finally { await web.close() }
})

test("a remote session log masks reasoning and output on a write-enabled server", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "remote.example"\nobservability:\n  show: [reasoning, output]\n`)
  const web = await serve(p.dir)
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

test("every X-Forwarded-Host and Forwarded authority is validated", () => {
  const hosts = ["mac.tail.ts.net", "*.ts.net"]
  const allow = (extra: Record<string, string | string[]>) => isAllowedRequest({ host: "127.0.0.1:4242", ...extra }, 4242, "127.0.0.1", hosts)
  assert.equal(allow({ "x-forwarded-host": "mac.tail.ts.net, other.ts.net" }), true)
  assert.equal(allow({ "x-forwarded-host": ["mac.tail.ts.net", "other.ts.net"] }), true)
  assert.equal(allow({ forwarded: 'host="mac.tail.ts.net", host="other.ts.net"' }), true)
  for (const value of ["mac.tail.ts.net, evil.example", "mac.tail.ts.net,", "mac.tail.ts.net, , other.ts.net", ["mac.tail.ts.net", ""]]) assert.equal(allow({ "x-forwarded-host": value as string }), false)
  for (const value of ['host="mac.tail.ts.net";host="evil.example"', "host=", 'host=""', 'host="unclosed', "host=evil example", "host=mac.tail.ts.net:443", ["host=mac.tail.ts.net", 'host="evil.example"']]) assert.equal(allow({ forwarded: value as string }), false)
})

test("activity and session reloads revoke SSE clients under the new host policy", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const hosts = (yaml: string) => writeFileSync(cfg, base + yaml)
  hosts(`\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  const web = await serve(p.dir)
  const streams: Array<{ close: () => void }> = []
  const allow = `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`
  const deny = `\nremote:\n  hosts: []\n`
  try {
    const remote = await openStream(web.port, { ...auth(web.token), host: "mac.tail.ts.net" })
    const loop = await openStream(web.port, auth(web.token))
    streams.push(remote, loop)
    await untilIncludes(remote, "event: hello")
    hosts(deny)
    assert.equal((await call(web.port, "/api/activity", auth(web.token))).status, 200)
    assert.equal(await closedWithin(remote, 200), true)
    assert.equal(await closedWithin(loop, 50), false)
    hosts(allow)
    assert.equal((await call(web.port, "/api/session/s1", auth(web.token))).status, 200)
    const again = await openStream(web.port, { ...auth(web.token), host: "mac.tail.ts.net" })
    streams.push(again)
    await untilIncludes(again, "event: hello")
    hosts(deny)
    assert.equal((await call(web.port, "/api/session/s1", auth(web.token))).status, 200)
    assert.equal(await closedWithin(again, 200), true)
    assert.equal((await call(web.port, "/api/activity", { ...auth(web.token), host: "mac.tail.ts.net" })).status, 403)
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
  }
})

test("SSE write false stays on hello, reset, changed, and chat changed", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const original = readFileSync(cfg, "utf8")
  writeFileSync(cfg, original + `\nremote:\n  hosts:\n    - "remote.example"\n`)
  const web = await serve(p.dir)
  const quiet = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: false, version: VERSION, stateDir: web.stateDir, registryParent: shellLeaseRegistry() })
  const streams: Array<{ close: () => void }> = []
  try {
    const remote = await openStream(web.port, { ...auth(web.token), host: "remote.example" })
    const local = await openStream(web.port, auth(web.token))
    const readOnly = await openStream(quiet.port, auth(quiet.token))
    streams.push(remote, local, readOnly)
    await untilIncludes(remote, "event: hello"); await untilIncludes(local, "event: hello"); await untilIncludes(readOnly, "event: hello")
    const keys = (stream: { text: () => string }, name: string) => Object.keys(eventData(stream.text(), name)[0]!).sort()
    assert.deepEqual(keys(remote, "hello"), ["seq", "write"])
    assert.equal(eventData(remote.text(), "hello")[0]!.write, false)
    assert.deepEqual(keys(local, "hello"), ["seq", "write"])
    assert.equal(eventData(local.text(), "hello")[0]!.write, false)
    assert.equal(eventData(readOnly.text(), "hello")[0]!.write, false)
    writeFileSync(cfg, original.replace("lease_minutes: 40", "lease_minutes: 41") + `\nremote:\n  hosts:\n    - "remote.example"\n`)
    await untilIncludes(remote, "event: reset")
    assert.deepEqual(keys(remote, "reset"), ["seq", "write"])
    const board = Board.open(join(p.dir, ".board/log/events.ndjson"), loadConfig(join(p.dir, ".board")))
    board.file({ kind: "task", title: "Remote note" }, "owner"); board.close()
    await untilIncludes(remote, "event: changed")
    const changed = eventData(remote.text(), "changed").find((row) => row.chat !== true)!
    assert.deepEqual(Object.keys(changed).sort(), ["ids", "journal", "seq", "views", "write"])
    mkdirSync(join(p.dir, ".board/chat"), { recursive: true })
    writeFileSync(join(p.dir, ".board/chat/primary.ndjson"), "")
    await untilIncludes(remote, '"chat":true')
    const chat = eventData(remote.text(), "changed").find((row) => row.chat === true)!
    assert.equal(chat.write, false)
    assert.equal("project" in chat || "hash" in chat || "version" in chat, false)
  } finally {
    for (const stream of streams) stream.close()
    await web.close(); await quiet.close()
  }
})

test("canonical ancestors must be trusted, unlinked, and private under sticky dirs", () => {
  const root = mkdtempSync(join(TMP, "openboard-root-"))
  const outside = mkdtempSync(join(TMP, "openboard-anc-"))
  const state = join(outside, "loose", "state")
  mkdirSync(state, { recursive: true }); chmodSync(join(outside, "loose"), 0o777); chmodSync(state, 0o700)
  assert.throws(() => loadInstanceIdentity(root, { stateDir: state }))
  chmodSync(join(outside, "loose"), 0o700)
  assert.equal(loadInstanceIdentity(root, { stateDir: state }).fingerprint.length, 64)
  const loop = join(outside, "loop"); symlinkSync(loop, loop)
  assert.throws(() => loadInstanceIdentity(root, { stateDir: join(loop, "state") }))
  const sticky = mkdtempSync(join(TMP, "openboard-sticky-")); chmodSync(sticky, 0o1700)
  const inner = join(sticky, "state"); mkdirSync(inner); chmodSync(inner, 0o755)
  assert.throws(() => loadInstanceIdentity(root, { stateDir: inner }))
  chmodSync(inner, 0o700)
  assert.equal(loadInstanceIdentity(root, { stateDir: inner }).fingerprint.length, 64)
})

test("restoring an empty remote.hosts closes an SSE stream admitted on the edited config", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const web = await serve(p.dir)
  const streams: Array<{ close: () => void }> = []
  try {
    writeFileSync(cfg, base + `\nremote:\n  hosts:\n    - "mybox.ts.net"\n`)
    const stream = await openStream(web.port, { ...auth(web.token), host: "mybox.ts.net" })
    streams.push(stream)
    await untilIncludes(stream, "event: hello")
    writeFileSync(cfg, base)
    assert.equal(await closedWithin(stream, 1500), true)
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
  }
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

const heif = Buffer.alloc(16)
heif.write("ftyp", 4, "ascii")
heif.write("heic", 8, "ascii")

function hold(port: number, method: string, path: string, headers: Record<string, string>, body: string): { result: Promise<Res>; finish: () => void } {
  let done!: (value: Res) => void
  let fail!: (error: unknown) => void
  const result = new Promise<Res>((resolve, reject) => { done = resolve; fail = reject })
  const payload = Buffer.from(body)
  const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, "content-length": String(payload.length), ...headers } }, (res) => {
    const chunks: Buffer[] = []
    res.on("data", (chunk) => chunks.push(chunk))
    res.on("end", () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
  })
  req.on("error", fail)
  req.flushHeaders()
  return { result, finish: () => req.end(payload) }
}

test("an invalid remote config fails closed and a valid config restores writes", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  writeFileSync(cfg, base + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  const warnings: string[] = []
  const web = await serve(p.dir, true, (line) => warnings.push(line))
  const streams: Array<{ close: () => void }> = []
  try {
    const remote = { ...auth(web.token), host: "mac.tail.ts.net" }
    const stream = await openStream(web.port, remote)
    streams.push(stream)
    await untilIncludes(stream, "event: hello")
    writeFileSync(cfg, "remote: [\n")
    assert.equal((await call(web.port, "/api/activity", remote)).status, 403)
    assert.equal(await closedWithin(stream, 1500), true)
    const origin = `http://127.0.0.1:${web.port}`
    const denied = await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))
    assert.equal(denied.status, 403)
    assert.equal(instanceBody((await call(web.port, "/api/instance", auth(web.token))).body).capabilities.write, false)
    assert.equal((await call(web.port, "/api/activity", remote)).status, 403)
    assert.equal(warnings.length, 1)
    writeFileSync(cfg, base)
    const allowed = await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))
    assert.equal(allowed.status, 202)
    assert.equal(warnings.length, 1)
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
  }
})

test("loopback read-only still builds a HEIF preview and remote hosts stay cache-only", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const blob = putBytes(board, heif)
  const preview = `/api/attachment/${blob.sha256}/preview`
  const quiet = await serve(p.dir, false)
  try {
    const local = await call(quiet.port, preview, auth(quiet.token))
    assert.ok(local.status === 200 || local.status === 404)
    assert.equal(existsSync(join(board, "cache", ".gitignore")), local.status === 200)
  } finally { await quiet.close() }
  writeFileSync(join(board, "config.yaml"), readFileSync(join(board, "config.yaml"), "utf8") + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  rmSync(join(board, "cache"), { recursive: true, force: true })
  const web = await serve(p.dir, true)
  try {
    const remote = await call(web.port, preview, auth(web.token))
    assert.equal(remote.status, 404)
    assert.equal(existsSync(join(board, "cache", ".gitignore")), false)
  } finally { await web.close() }
})

test("startWeb reports write false when remote hosts are configured", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  const web = await serve(p.dir, true)
  try { assert.equal(web.write, false) } finally { await web.close() }
})

test("an in-flight write is rejected once remote hosts are configured", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const web = await serve(p.dir, true)
  try {
    const origin = `http://127.0.0.1:${web.port}`
    const chat = hold(web.port, "POST", "/api/chat", { ...auth(web.token), origin, "content-type": "application/json" }, JSON.stringify({ text: "hello" }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    writeFileSync(cfg, base + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
    chat.finish()
    assert.equal((await chat.result).status, 403)
    const inbox = join(p.dir, ".board", "inbox")
    assert.deepEqual(readdirSync(inbox).filter((name) => name.endsWith(".json")), [])
    writeFileSync(cfg, base)
    assert.equal((await call(web.port, "/api/activity", auth(web.token))).status, 200)
    const upload = hold(web.port, "PUT", "/api/attachment", { ...auth(web.token), origin }, "abcd")
    await new Promise((resolve) => setTimeout(resolve, 50))
    writeFileSync(cfg, base + `\nremote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
    upload.finish()
    assert.equal((await upload.result).status, 403)
    const stored = join(p.dir, ".board", "attachments")
    assert.deepEqual(existsSync(stored) ? readdirSync(stored).filter((name) => !name.startsWith(".")) : [], [])
  } finally { await web.close() }
})
