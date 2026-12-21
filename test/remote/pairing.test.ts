import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { promisify } from "node:util"
const execFileAsync = promisify(execFile)
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { built, tmpProject } from "../helpers.ts"

built()
const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())

type Res = { status: number; body: string; headers: http.IncomingHttpHeaders }

function post(port: number, path: string, headers: Record<string, string>, body: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path,
      method: "POST",
      headers: {
        host: `127.0.0.1:${port}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
        ...headers,
      },
    }, (res) => {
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
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers: { host: `127.0.0.1:${port}`, ...headers },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }))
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

function freshState() {
  return mkdtempSync(join(TMP, "openboard-pair-state-"))
}

function dropState(dir: string) {
  rmSync(dir, { recursive: true, force: true })
}

async function setup(hosts?: string[]) {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  if (hosts) {
    const cfg = join(p.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n${hosts.map((h) => `    - ${JSON.stringify(h)}`).join("\n")}\n`)
  }
  const xdg = freshState()
  const stateDir = join(xdg, "openboard", "instances")
  try {
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "0.13.0-s2", stateDir })
    return { p, dir: p.dir, xdg, stateDir, ...web }
  } catch (error) {
    dropState(xdg)
    throw error
  }
}

test("S2 pairing start, single-use exchange, hashed 0600 storage outside .board/", async () => {
  const s = await setup(["*.ts.net"])
  try {
    const instRes = await get(s.port, "/api/instance", { authorization: `Bearer ${s.token}` })
    assert.equal(instRes.status, 200)
    const inst = JSON.parse(instRes.body) as { id: string; name: string; fingerprint: string; capabilities: { pairing: boolean } }
    assert.equal(inst.capabilities.pairing, true)

    const beforeBoard = tree(join(s.dir, ".board"))
    const startRes = await post(
      s.port,
      "/api/pair/start",
      { authorization: `Bearer ${s.pairToken}` },
      JSON.stringify({ access: "decide", address: "mac.tail.ts.net" }),
    )
    assert.equal(startRes.status, 200, startRes.body)
    assert.equal(startRes.headers["cache-control"], "no-store")
    const started = JSON.parse(startRes.body) as { code: string; link: string; fingerprint: string; access: string; expires_at: string }
    assert.match(started.code, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/)
    assert.equal(started.access, "decide")
    assert.equal(started.fingerprint, inst.fingerprint)
    assert.equal(
      started.link,
      `openboard://pair?h=${encodeURIComponent("mac.tail.ts.net")}&c=${encodeURIComponent(started.code)}&fp=${encodeURIComponent(inst.fingerprint)}`,
    )
    const ttlMs = Date.parse(started.expires_at) - Date.now()
    assert.ok(ttlMs > 100_000 && ttlMs <= 125_000, `unexpected ttl: ${ttlMs}`)

    const normalized = started.code.replace("-", "").toLowerCase()
    const ex1 = await post(
      s.port,
      "/api/pair/exchange",
      { host: "mac.tail.ts.net" },
      JSON.stringify({ code: normalized, device_name: "Phone", platform: "ios", origin: "https://app.example.com" }),
    )
    assert.equal(ex1.status, 200, ex1.body)
    assert.equal(ex1.headers["cache-control"], "no-store")
    const paired = JSON.parse(ex1.body) as { token: string; device: { id: string; name: string; platform: string; access: string; origin?: string }; instance: { id: string; fingerprint: string } }
    assert.ok(paired.token.startsWith("obd_") && paired.token.length >= 40)
    assert.equal(paired.device.name, "Phone")
    assert.equal(paired.device.platform, "ios")
    assert.equal(paired.device.access, "decide")
    assert.equal(paired.device.origin, "https://app.example.com")
    assert.equal(paired.instance.fingerprint, inst.fingerprint)

    const ex2 = await post(
      s.port,
      "/api/pair/exchange",
      { host: "mac.tail.ts.net" },
      JSON.stringify({ code: started.code, device_name: "Phone 2", platform: "ios" }),
    )
    assert.equal(ex2.status, 409, ex2.body)
    assert.equal((JSON.parse(ex2.body) as { error: string }).error, "code_used")

    assert.deepEqual(tree(join(s.dir, ".board")), beforeBoard)

    const files = readdirSync(s.stateDir).filter((f) => f.endsWith(".devices.json"))
    assert.equal(files.length, 1)
    const devPath = join(s.stateDir, files[0]!)
    assert.equal(statSync(devPath).mode & 0o777, 0o600)
    const raw = readFileSync(devPath, "utf8")
    assert.ok(!raw.includes(paired.token), "raw device token must never be stored on disk")
    const expectedHash = createHash("sha256").update(paired.token).digest("hex")
    assert.ok(raw.includes(expectedHash), "sha256 hash of device token must be stored")
  } finally {
    await s.close()
    dropState(s.xdg)
  }
})

test("S2 /api/pair/start enforces localhost-only, bearer auth, and CSRF/proxy guards", async () => {
  const s = await setup(["*.ts.net"])
  try {
    const body = JSON.stringify({ access: "read", address: "mac.tail.ts.net" })

    const noAuth = await post(s.port, "/api/pair/start", {}, body)
    assert.equal(noAuth.status, 401)

    const remoteHost = await post(s.port, "/api/pair/start", { host: "mac.tail.ts.net", authorization: `Bearer ${s.pairToken}` }, body)
    assert.equal(remoteHost.status, 403)

    const xff = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}`, "x-forwarded-for": "10.0.0.2" }, body)
    assert.equal(xff.status, 403)

    const xfh = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}`, "x-forwarded-host": "mac.tail.ts.net" }, body)
    assert.equal(xfh.status, 403)

    const tsHeader = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}`, "tailscale-user-login": "user@example.com" }, body)
    assert.equal(tsHeader.status, 403)

    const badOrigin = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}`, origin: "https://evil.example" }, body)
    assert.equal(badOrigin.status, 403)

    const crossSite = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}`, "sec-fetch-site": "cross-site" }, body)
    assert.equal(crossSite.status, 403)

    const badAccess = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "admin", address: "mac.tail.ts.net" }))
    assert.equal(badAccess.status, 400)

    const badAddr = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read", address: "mac.ts.net/evil?x=1" }))
    assert.equal(badAddr.status, 400)
  } finally {
    await s.close()
    dropState(s.xdg)
  }
})

test("S2 single live code, cancel, brute-force invalidation, and rate limit", async () => {
  const s = await setup(["*.ts.net"])
  try {
    const first = JSON.parse((await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    const second = JSON.parse((await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    assert.notEqual(first.code, second.code)

    const stale = await post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: first.code, device_name: "Old", platform: "web" }))
    assert.equal(stale.status, 401)

    const cancelled = await post(s.port, "/api/pair/cancel", { authorization: `Bearer ${s.pairToken}` }, "{}")
    assert.equal(cancelled.status, 200)
    assert.equal((JSON.parse(cancelled.body) as { cancelled: boolean }).cancelled, true)

    const afterCancel = await post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: second.code, device_name: "Late", platform: "web" }))
    assert.equal(afterCancel.status, 401)

    const third = JSON.parse((await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    for (let i = 0; i < 5; i++) {
      const wrong = await post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: "2222-2222", device_name: "Brute", platform: "web" }))
      assert.equal(wrong.status, 401)
    }
    const afterLock = await post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: third.code, device_name: "Legit", platform: "web" }))
    assert.equal(afterLock.status, 401)

    let hit429 = false
    for (let i = 0; i < 12; i++) {
      const r = await post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: "3333-3333", device_name: "Flood", platform: "web" }))
      if (r.status === 429) { hit429 = true; break }
    }
    assert.equal(hit429, true, "expected 429 rate limit on repeated exchange attempts")
  } finally {
    await s.close()
    dropState(s.xdg)
  }
})

test("S2 openboard pair CLI discovers running board and prints pairing payload", async () => {
  const s = await setup(["my-mac.ts.net"])
  try {
    const { stdout } = await execFileAsync(process.execPath, [join(process.cwd(), "dist", "cli.js"), "pair", "--access", "decide", "--json"], {
      cwd: s.dir,
      env: { ...process.env, XDG_STATE_HOME: s.xdg },
    })
    const parsed = JSON.parse(stdout) as { code: string; link: string; fingerprint: string; access: string; expires_at: string }
    assert.match(parsed.code, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/)
    assert.equal(parsed.access, "decide")
    assert.ok(parsed.link.startsWith("openboard://pair?h=my-mac.ts.net&c="))

    const ex = await post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: parsed.code, device_name: "CLI Test", platform: "android" }))
    assert.equal(ex.status, 200, ex.body)
  } finally {
    await s.close()
    dropState(s.xdg)
  }
})

test("S2 concurrent exchange allows only one winner and 120s expiry returns 410", async () => {
  const { PairingManager, PAIR_TTL_MS } = await import("../../src/web/remote/pairing.ts")
  let clock = 1_700_000_000_000
  const mgr = new PairingManager({ now: () => clock })
  const started = mgr.start({ access: "read", host: "mac.ts.net", fingerprint: "a".repeat(64) })
  clock += PAIR_TTL_MS
  const expired = await mgr.exchangeDeviceAsync(started.code, { name: "Late", platform: "ios" })
  assert.equal(expired.ok, false)
  if (!expired.ok) {
    assert.equal(expired.status, 410)
    assert.equal(expired.error, "code_expired")
  }

  const s = await setup(["*.ts.net"])
  try {
    const r = JSON.parse((await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: r.code, device_name: `Dev ${i}`, platform: "web" }))),
    )
    const ok = results.filter((x) => x.status === 200)
    const rejected = results.filter((x) => x.status === 409 || x.status === 429)
    assert.equal(ok.length, 1, `expected exactly 1 success, got ${ok.length}`)
    assert.equal(rejected.length, 4, `expected 4 rejected (409/429), got ${rejected.length}`)
    mgr.close()
    await assert.rejects(() => mgr.startAsync({ access: "read", host: "mac.ts.net", fingerprint: "a".repeat(64) }), /closed/i)
  } finally {
    await s.close()
    dropState(s.xdg)
  }
})

test("S2 openboard pair CLI fails cleanly when no web server is running", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const xdg = freshState()
  try {
    const res = p.cli(["pair", "--json"], { XDG_STATE_HOME: xdg })
    assert.equal(res.code, 1)
    assert.match(res.out, /No running OpenBoard web server/i)
  } finally {
    dropState(xdg)
  }
})

test("S2 review hardening: 429 Retry-After, 413 oversized body, strict code syntax, session_id cancel, atomic failed-write retry", async () => {
  const { normalizePairCode } = await import("../../src/web/remote/pairing.ts")
  assert.equal(normalizePairCode("7KQM-4F2L"), undefined, "L is excluded from PAIR_ALPHABET")
  assert.equal(normalizePairCode("7kqm4f2x"), "7KQM4F2X")

  const s = await setup(["*.ts.net"])
  try {
    const first = JSON.parse((await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { session_id: string; code: string }
    const second = JSON.parse((await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { session_id: string; code: string }

    const staleCancel = await post(s.port, "/api/pair/cancel", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ session_id: first.session_id }))
    assert.equal(staleCancel.status, 200)
    assert.equal((JSON.parse(staleCancel.body) as { cancelled: boolean }).cancelled, false)

    const badHyphens = await post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: `${second.code.slice(0, 2)}-${second.code.slice(2)}`, device_name: "Bad", platform: "web" }))
    assert.equal(badHyphens.status, 401)

    const huge = JSON.stringify({ code: second.code, device_name: "A".repeat(5000), platform: "web" })
    const res413 = await post(s.port, "/api/pair/exchange", {}, huge)
    assert.equal(res413.status, 413)

    let rateRes: Res | undefined
    for (let i = 0; i < 18; i++) {
      const r = await post(s.port, "/api/pair/exchange", {}, "{bad json")
      if (r.status === 429) { rateRes = r; break }
    }
    assert.ok(rateRes, "expected 429 on malformed unauthenticated flood")
    assert.equal(rateRes.headers["cache-control"], "no-store")
    assert.equal(rateRes.headers.connection, "close")
    assert.ok(Number(rateRes.headers["retry-after"]) >= 1, `expected Retry-After header, got ${rateRes.headers["retry-after"]}`)
  } finally {
    await s.close()
    dropState(s.xdg)
  }

  const sFail = await setup(["*.ts.net"])
  const { chmodSync } = await import("node:fs")
  try {
    const started = JSON.parse((await post(sFail.port, "/api/pair/start", { authorization: `Bearer ${sFail.pairToken}` }, JSON.stringify({ access: "decide" }))).body) as { code: string }
    chmodSync(sFail.stateDir, 0o500)
    const failed = await post(sFail.port, "/api/pair/exchange", {}, JSON.stringify({ code: started.code, device_name: "Retry", platform: "ios" }))
    assert.equal(failed.status, 500)
    chmodSync(sFail.stateDir, 0o700)
    const retried = await post(sFail.port, "/api/pair/exchange", {}, JSON.stringify({ code: started.code, device_name: "Retry", platform: "ios" }))
    assert.equal(retried.status, 200, retried.body)
  } finally {
    try { chmodSync(sFail.stateDir, 0o700) } catch { /* restored */ }
    await sFail.close()
    dropState(sFail.xdg)
  }
})

test("S2 review hardening: closed-owner cancel-on-close, IPv6 loopback CLI, dead-PID lock recovery, and listener auth", async () => {
  const { chmodSync } = await import("node:fs")
  const s1 = await setup(["*.ts.net"])
  const s2 = await startWeb({ root: s1.dir, host: "127.0.0.1", port: 0, version: "0.13.0-s2", stateDir: s1.stateDir })
  try {
    const r1 = JSON.parse((await post(s1.port, "/api/pair/start", { authorization: `Bearer ${s1.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    chmodSync(s1.stateDir, 0o500)
    await s1.close()
    chmodSync(s1.stateDir, 0o700)
    const afterFailedClose = await post(s2.port, "/api/pair/exchange", {}, JSON.stringify({ code: r1.code, device_name: "Late", platform: "web" }))
    assert.equal(afterFailedClose.status, 401)
  } finally {
    try { chmodSync(s1.stateDir, 0o700) } catch { /* restored */ }
    await s2.close()
    dropState(s1.xdg)
  }

  const p6 = tmpProject()
  assert.equal(p6.cli(["init"]).code, 0)
  const xdg6 = freshState()
  const s6 = await startWeb({ root: p6.dir, host: "::1", port: 0, version: "0.13.0-s2", stateDir: join(xdg6, "openboard", "instances") })
  try {
    const { stdout } = await execFileAsync(process.execPath, [join(process.cwd(), "dist", "cli.js"), "pair", "--json"], {
      cwd: p6.dir,
      env: { ...process.env, XDG_STATE_HOME: xdg6 },
    })
    const parsed = JSON.parse(stdout) as { link: string }
    assert.ok(parsed.link.startsWith(`openboard://pair?h=${encodeURIComponent(`[::1]:${s6.port}`)}&c=`), parsed.link)
  } finally {
    await s6.close()
    dropState(xdg6)
  }

  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const xdg = freshState()
  let receivedAuth: string | undefined
  const impostor = http.createServer((req, res) => {
    if (req.headers.authorization) receivedAuth = req.headers.authorization
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ proof: "wrong" }))
  })
  await new Promise<void>((r) => impostor.listen(0, "127.0.0.1", () => r()))
  try {
    const addr = impostor.address() as { port: number }
    const { writeWebRuntime } = await import("../../src/web/remote/pair-http.ts")
    writeWebRuntime(p.dir, { runtime_id: "fake-runtime-id", pid: process.pid, host: "127.0.0.1", port: addr.port, token: "secret-board-token" }, { env: { ...process.env, XDG_STATE_HOME: xdg } })

    const err1 = await execFileAsync(process.execPath, [join(process.cwd(), "dist", "cli.js"), "pair", "--json"], {
      cwd: p.dir,
      env: { ...process.env, XDG_STATE_HOME: xdg },
    }).then(() => ({ code: 0, stderr: "" }), (e: { code?: number; stderr?: string }) => ({ code: e.code ?? 1, stderr: e.stderr ?? "" }))
    assert.equal(err1.code, 1)
    assert.equal(receivedAuth, undefined, "CLI must never send bearer token to unverified listener")

    const { credentialReadPaths, openboardStateDir, protectedPaths } = await import("../../src/sandbox.ts")
    const env = { HOME: xdg, XDG_STATE_HOME: xdg }
    const obDir = openboardStateDir(env)
    assert.ok(credentialReadPaths(env).includes(obDir), "sandbox must deny reading OpenBoard state dir")
    assert.ok(protectedPaths(p.dir, env).includes(obDir), "sandbox must deny writing OpenBoard state dir")
  } finally {
    await new Promise<void>((r) => impostor.close(() => r()))
    dropState(xdg)
  }
})

test("S2 review hardening: separate admin token, proxied quota isolation + fresh-start reset, SIGHUP cancel, and long stateDir socket fallback", async () => {
  const s = await setup(["mac.tail.ts.net"])
  try {
    // 1. Remote-read board token must not authorize pairing administration
    assert.notEqual(s.token, s.pairToken)
    const startWithBoardToken = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.token}` }, JSON.stringify({ access: "decide" }))
    assert.equal(startWithBoardToken.status, 401)
    const cancelWithBoardToken = await post(s.port, "/api/pair/cancel", { authorization: `Bearer ${s.token}` }, "{}")
    assert.equal(cancelWithBoardToken.status, 401)

    // 2. Forwarding headers cannot spoof per-source quota, and fresh pairing start clears stale rate windows
    for (let i = 0; i < 15; i++) {
      await post(s.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "tailscale-user-login": "alice@example.com" }, JSON.stringify({ code: "ZZZZ-ZZZZ", device_name: "A", platform: "web" }))
    }
    const spoofedBlocked = await post(s.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "tailscale-user-login": "bob@example.com", "x-forwarded-for": "10.0.0.99" }, JSON.stringify({ code: "ZZZZ-ZZZZ", device_name: "B", platform: "web" }))
    assert.equal(spoofedBlocked.status, 429)

    const fresh = JSON.parse((await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    const freshOk = await post(s.port, "/api/pair/exchange", { host: "mac.tail.ts.net" }, JSON.stringify({ code: fresh.code, device_name: "Alice Phone", platform: "ios" }))
    assert.equal(freshOk.status, 200)

    // 3. SIGHUP in interactive CLI cancels the active pairing code
    const { runPairCli } = await import("../../src/web/remote/pair-cli.ts")
    const out: string[] = []
    const err: string[] = []
    const cliDone = runPairCli(["--access", "read"], {
      root: s.dir,
      out: (line) => {
        out.push(line)
        if (line.startsWith("Press Ctrl+C")) process.emit("SIGHUP")
      },
      err: (line) => err.push(line),
      env: { ...process.env, XDG_STATE_HOME: s.xdg },
      interactive: true,
    })
    assert.equal(await cliDone, 0, err.join("\n"))
    const codeLine = out.find((l) => l.startsWith("Pairing code:"))
    assert.ok(codeLine, out.join("\n"))
    const hupCode = codeLine.split(":")[1]!.trim()
    const afterHup = await post(s.port, "/api/pair/exchange", {}, JSON.stringify({ code: hupCode, device_name: "Late", platform: "web" }))
    assert.equal(afterHup.status, 401)
  } finally {
    await s.close()
    dropState(s.xdg)
  }

  // 4. Long stateDir (> 104 bytes) falls back to short private 0700 socket dir and CLI pairing works
  const pLong = tmpProject()
  assert.equal(pLong.cli(["init"]).code, 0)
  const baseLong = freshState()
  const deepXdg = join(baseLong, "very-long-segment-aaaaaaaa", "very-long-segment-bbbbbbbb", "very-long-segment-cccccccc")
  const sLong = await startWeb({ root: pLong.dir, host: "127.0.0.1", port: 0, version: "0.13.0-s2", stateDir: join(deepXdg, "openboard", "instances") })
  try {
    const { stdout } = await execFileAsync(process.execPath, [join(process.cwd(), "dist", "cli.js"), "pair", "--json"], {
      cwd: pLong.dir,
      env: { ...process.env, XDG_STATE_HOME: deepXdg },
    })
    const parsed = JSON.parse(stdout) as { code: string }
    assert.match(parsed.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/)
  } finally {
    await sLong.close()
    dropState(baseLong)
  }
})

test("S2 review hardening: sandbox protects fallback socket dir, PostRenameSyncError, enclosing git checkout refused, and unconfirmed cancel exits 1", async () => {
  const { credentialReadPaths, protectedPaths } = await import("../../src/sandbox.ts")
  const { shortSocketDir } = await import("../../src/web/remote/pair-runtime.ts")
  const env = { ...process.env, HOME: TMP, XDG_STATE_HOME: TMP }
  const sockDir = shortSocketDir(env)
  assert.ok(credentialReadPaths(env).includes(sockDir), "sandbox must deny reading fallback socket dir")
  assert.ok(protectedPaths(TMP, env).includes(sockDir), "sandbox must deny writing fallback socket dir")
  const altEnv = { ...process.env, HOME: TMP, XDG_STATE_HOME: join(TMP, "alt-xdg-state") }
  const defaultObDir = join(TMP, ".local", "state", "openboard")
  assert.ok(credentialReadPaths(altEnv).includes(defaultObDir), "sandbox must still protect default HOME openboard state dir when XDG_STATE_HOME differs")
  assert.ok(protectedPaths(TMP, altEnv).includes(defaultObDir), "sandbox must still protect default HOME openboard state dir for writes when XDG_STATE_HOME differs")

  // Post-rename dir fsync EIO throws PostRenameSyncError while EINVAL succeeds
  const { PostRenameSyncError, withPrivateStateDir, writePrivateFileAtomic } = await import("../../src/web/remote/state.ts")
  const xdg = freshState()
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  try {
    const stateDir = join(xdg, "openboard", "instances")
    withPrivateStateDir(p.dir, { stateDir }, (ctx) => {
      const f1 = join(ctx.dir, "ok.json")
      writePrivateFileAtomic(ctx, f1, "ok\n", () => { const e = new Error("einval") as NodeJS.ErrnoException; e.code = "EINVAL"; throw e })
      assert.equal(readFileSync(f1, "utf8"), "ok\n")
      const f2 = join(ctx.dir, "eio.json")
      writePrivateFileAtomic(ctx, f2, "prev\n")
      assert.throws(
        () => writePrivateFileAtomic(ctx, f2, "committed\n", () => { const e = new Error("eio") as NodeJS.ErrnoException; e.code = "EIO"; throw e }),
        (err: unknown) => err instanceof PostRenameSyncError,
      )
      assert.equal(readFileSync(f2, "utf8"), "prev\n", "post-rename sync failure must roll back previous state")
    })

    // End-to-end exchange rollback on post-rename dir fsync EIO -> 503 commit_uncertain, then retry -> 200
    const { PairingManager } = await import("../../src/web/remote/pairing.ts")
    const { handlePairRoute } = await import("../../src/web/remote/pair-http.ts")
    let failSyncOnce = false
    const mgr = new PairingManager({
      root: p.dir,
      stateDir,
      syncDir: () => {
        if (failSyncOnce) { failSyncOnce = false; const e = new Error("eio") as NodeJS.ErrnoException; e.code = "EIO"; throw e }
      },
    })
    const started = await mgr.startAsync({ access: "read", host: "127.0.0.1", fingerprint: "a".repeat(64) })
    failSyncOnce = true
    const srv = http.createServer((req, res) => {
      handlePairRoute(req.method ?? "GET", req.url ?? "/", req, res, {
        root: p.dir, boundPort: 0, boundAddress: "127.0.0.1", listenHost: "127.0.0.1", remoteHosts: [], stateDir, pairing: mgr,
        getIdentity: () => ({ id: "id", fingerprint: "a".repeat(64) }),
        json: (r, st, body, extra) => { r.writeHead(st, { "content-type": "application/json", ...extra }); r.end(JSON.stringify(body)) },
        empty: (r, st, extra) => { r.writeHead(st, extra); r.end() },
      })
    })
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()))
    try {
      const port = (srv.address() as { port: number }).port
      const r503 = await post(port, "/api/pair/exchange", {}, JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }))
      assert.equal(r503.status, 503)
      assert.equal(JSON.parse(r503.body).error, "commit_uncertain")
      const r200 = await post(port, "/api/pair/exchange", {}, JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }))
      assert.equal(r200.status, 200)
      const devFile = readdirSync(stateDir).find((f) => f.endsWith(".devices.json"))!; assert.equal((JSON.parse(readFileSync(join(stateDir, devFile), "utf8")) as { devices: unknown[] }).devices.length, 1)
    } finally {
      mgr.close()
      await new Promise<void>((r) => srv.close(() => r()))
    }

    // State directory inside an unrelated Git checkout or another project's .board/ is refused
    const otherRepo = join(xdg, "unrelated-repo")
    const { mkdirSync } = await import("node:fs")
    mkdirSync(join(otherRepo, ".git"), { recursive: true })
    const { resolveInstanceStateDir } = await import("../../src/web/remote/instance.ts")
    assert.throws(() => resolveInstanceStateDir(p.dir, { stateDir: join(otherRepo, "state") }), /Git checkout/i)
    assert.throws(() => resolveInstanceStateDir(p.dir, { stateDir: join(xdg, "other-proj", ".board", "state") }), /\.board/i)
  } finally {
    dropState(xdg)
  }

  // Unconfirmed cancel on signal returns exit code 1
  const s = await setup()
  try {
    const { runPairCli } = await import("../../src/web/remote/pair-cli.ts")
    const errs: string[] = []
    const code = await runPairCli(["--access", "read"], {
      root: s.dir,
      out: (line) => {
        if (line.startsWith("Press Ctrl+C")) {
          void s.close().then(() => process.emit("SIGHUP"))
        }
      },
      err: (line) => errs.push(line),
      env: { ...process.env, XDG_STATE_HOME: s.xdg },
      interactive: true,
    })
    assert.equal(code, 1, errs.join("\n"))
  } finally {
    await s.close().catch(() => {})
    dropState(s.xdg)
  }
})
