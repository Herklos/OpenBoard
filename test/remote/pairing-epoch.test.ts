import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {  tmpProject , shellLeaseRegistry } from "../helpers.ts"
import { rateEpochReads, resetRateEpochReads } from "../../src/web/remote/rate-epoch.ts"
import { SOURCE_RATE_LIMIT, handlePairRoute } from "../../src/web/remote/pair-http.ts"
import { PairingManager } from "../../src/web/remote/pairing.ts"
import { EventEmitter } from "node:events"

const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())

function post(port: number, path: string, headers: Record<string, string>, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

test("a fresh pairing session clears another process's stale admission window", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const xdg = mkdtempSync(join(TMP, "openboard-epoch-"))
  const stateDir = join(xdg, "instances")
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const script = join(xdg, "peer.ts")
  writeFileSync(script, `
const { startWeb } = await import(${JSON.stringify(join(process.cwd(), "src/web/server.ts"))})
const web = await startWeb({ root: ${JSON.stringify(p.dir)}, host: "127.0.0.1", port: 0, version: "review", stateDir: ${JSON.stringify(stateDir)}, registryParent: ${JSON.stringify(shellLeaseRegistry())} })
process.stdout.write(JSON.stringify({ port: web.port }) + "\\n")
await new Promise((resolve) => process.once("SIGTERM", resolve))
await web.close()
`)
  const child = spawn(process.execPath, ["--experimental-strip-types", script], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] })
  const err: Buffer[] = []
  child.stderr.on("data", (chunk) => err.push(chunk))
  const line = await new Promise<string>((resolve, reject) => {
    let buf = ""
    child.stdout.on("data", (chunk) => { buf += chunk.toString(); const nl = buf.indexOf("\n"); if (nl >= 0) resolve(buf.slice(0, nl)) })
    child.once("exit", (code) => reject(new Error(`peer exited ${code}: ${Buffer.concat(err).toString()}`)))
  })
  const peer = JSON.parse(line) as { port: number }
  const a = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  const body = JSON.stringify({ code: "1111-1111", device_name: "A", platform: "web" })
  const hit = () => post(peer.port, "/api/pair/exchange", { host: `127.0.0.1:${peer.port}` }, body)
  try {
    for (let i = 0; i < 20; i++) await hit()
    assert.equal((await hit()).status, 429)
    const started = await post(a.port, "/api/pair/start", { host: `127.0.0.1:${a.port}`, authorization: `Bearer ${a.pairToken}` }, JSON.stringify({ access: "read" }))
    assert.equal(started.status, 200, started.body)
    assert.notEqual((await hit()).status, 429)
  } finally {
    await a.close()
    child.kill("SIGTERM")
    await new Promise((resolve) => child.once("exit", resolve))
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("a filled source window adopts a rate epoch bumped before the rejecting attempt", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const xdg = mkdtempSync(join(TMP, "openboard-epoch-fresh-"))
  const stateDir = join(xdg, "instances")
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const a = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  const b = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  const body = JSON.stringify({ code: "1111-1111", device_name: "A", platform: "web" })
  const hit = () => post(b.port, "/api/pair/exchange", { host: `127.0.0.1:${b.port}` }, body)
  try {
    for (let i = 0; i < SOURCE_RATE_LIMIT; i++) await hit()
    const started = await post(a.port, "/api/pair/start", { host: `127.0.0.1:${a.port}`, authorization: `Bearer ${a.pairToken}` }, JSON.stringify({ access: "read" }))
    assert.equal(started.status, 200, started.body)
    assert.notEqual((await hit()).status, 429)
  } finally {
    await a.close()
    await b.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})

test("exchange rejects an oversized header count before transport checks", async () => {
  const mgr = new PairingManager()
  const rawHeaders: string[] = []
  for (let i = 0; i < 60; i++) rawHeaders.push(`X-H${i}`, "1")
  let transport = false
  let status = 0
  let cache = ""
  const req = Object.assign(new EventEmitter(), { method: "POST", url: "/api/pair/exchange", headers: { "x-forwarded-proto": "https", host: "127.0.0.1:9" }, rawHeaders, socket: { remoteAddress: "127.0.0.1" }, pause() {} })
  handlePairRoute("POST", "/api/pair/exchange", req, { headersSent: false } as never, {
    root: "", boundPort: 9, boundAddress: "127.0.0.1", listenHost: "127.0.0.1", remoteHosts: ["192.0.2.1:443"], pairing: mgr,
    getTransportState: () => { transport = true; return { remoteHosts: ["192.0.2.1:443"], remoteInvalid: false } },
    getIdentity: () => ({ id: "id", fingerprint: "a".repeat(64) }),
    json: (_r, st, _body, extra) => { status = st; cache = extra?.["Cache-Control"] ?? "" },
    empty: (_r, st, extra) => { status = st; cache = extra?.["Cache-Control"] ?? "" },
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(transport, false)
  assert.equal(status, 431)
  assert.equal(cache, "no-store")
})

test("exchange returns tls_required when beforeCommit flips during probeOwner", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const xdg = mkdtempSync(join(TMP, "openboard-probe-"))
  const stateDir = join(xdg, "instances")
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const owner = new PairingManager({ root: p.dir, stateDir })
  owner.setOwnerSocket(join(xdg, "owner.sock"))
  const code = (await owner.startAsync({ access: "read", host: "127.0.0.1", fingerprint: "a".repeat(64) })).code
  const other = new PairingManager({ root: p.dir, stateDir })
  let open = true
  const exchanged = await other.exchangeDeviceAsync(code, { name: "Phone", platform: "ios" }, async () => { open = false; return true }, { beforeCommit: () => open })
  try {
    assert.equal(exchanged.ok, false)
    if (exchanged.ok) return
    assert.equal(exchanged.status, 403)
    assert.equal(exchanged.error, "tls_required")
    const name = readdirSync(stateDir).find((item) => item.endsWith(".devices.json"))
    const store = JSON.parse(readFileSync(join(stateDir, name!), "utf8")) as { devices: unknown[]; pairing: { active?: { failures: number } } }
    assert.equal(store.devices.length, 0)
    assert.equal(store.pairing.active?.failures, 0)
  } finally { rmSync(xdg, { recursive: true, force: true }) }
})

test("repeated 429s reuse the cached device-store epoch until another listener starts pairing", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const xdg = mkdtempSync(join(TMP, "openboard-epoch-cache-"))
  const stateDir = join(xdg, "instances")
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const a = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  const b = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "review", stateDir, registryParent: shellLeaseRegistry() })
  const body = JSON.stringify({ code: "1111-1111", device_name: "A", platform: "web" })
  const hit = () => post(b.port, "/api/pair/exchange", { host: `127.0.0.1:${b.port}` }, body)
  resetRateEpochReads()
  try {
    for (let i = 0; i < 40 && rateEpochReads === 0; i++) await hit()
    assert.ok(rateEpochReads >= 1)
    const cached = rateEpochReads
    for (let i = 0; i < 4; i++) assert.equal((await hit()).status, 429)
    assert.equal(rateEpochReads, cached)
    const started = await post(a.port, "/api/pair/start", { host: `127.0.0.1:${a.port}`, authorization: `Bearer ${a.pairToken}` }, JSON.stringify({ access: "read" }))
    assert.equal(started.status, 200, started.body)
    assert.notEqual((await hit()).status, 429)
    assert.equal(rateEpochReads, cached + 1)
  } finally {
    await a.close()
    await b.close()
    rmSync(xdg, { recursive: true, force: true })
  }
})
