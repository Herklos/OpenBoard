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
import {  built, tmpProject , shellLeaseRegistry } from "../helpers.ts"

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
    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, version: "0.13.0-s2", stateDir, ...(hosts ? { proxyToken: "test-proxy-secret" } : {}), registryParent: shellLeaseRegistry() })
    return { p, dir: p.dir, xdg, stateDir, ...web }
  } catch (error) {
    dropState(xdg)
    throw error
  }
}

test("S2 review hardening: separate admin token, proxied quota isolation + fresh-start reset, SIGHUP cancel, and long stateDir socket fallback", async () => {
  const s = await setup(["mac.tail.ts.net"])
  try {
    // 1. Separate CLI admin token; localhost board web token works only on loopback same-origin
    assert.notEqual(s.token, s.pairToken)
    const startRemoteBoardToken = await post(s.port, "/api/pair/start", { host: "mac.tail.ts.net", authorization: `Bearer ${s.token}` }, JSON.stringify({ access: "decide" }))
    assert.equal(startRemoteBoardToken.status, 403)
    const startBadOrigin = await post(s.port, "/api/pair/start", { origin: "https://evil.example", authorization: `Bearer ${s.token}` }, JSON.stringify({ access: "decide" }))
    assert.equal(startBadOrigin.status, 403)
    const startWrongToken = await post(s.port, "/api/pair/start", { authorization: "Bearer wrong-token" }, JSON.stringify({ access: "decide" }))
    assert.equal(startWrongToken.status, 401)
    const startWithBoardToken = await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.token}` }, JSON.stringify({ access: "decide" }))
    assert.equal(startWithBoardToken.status, 200)
    const cancelWithBoardToken = await post(s.port, "/api/pair/cancel", { authorization: `Bearer ${s.token}` }, "{}")
    assert.equal(cancelWithBoardToken.status, 200)

    // 2. Forwarding headers cannot spoof per-source quota, and fresh pairing start clears stale rate windows
    for (let i = 0; i < 15; i++) {
      await post(s.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "x-forwarded-proto": "https", "tailscale-user-login": "alice@example.com", "x-openboard-proxy-token": "test-proxy-secret" }, JSON.stringify({ code: "ZZZZ-ZZZZ", device_name: "A", platform: "web" }))
    }
    const spoofedBlocked = await post(s.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "x-forwarded-proto": "https", "tailscale-user-login": "bob@example.com", "x-forwarded-for": "10.0.0.99", "x-openboard-proxy-token": "test-proxy-secret" }, JSON.stringify({ code: "ZZZZ-ZZZZ", device_name: "B", platform: "web" }))
    assert.equal(spoofedBlocked.status, 429)

    const fresh = JSON.parse((await post(s.port, "/api/pair/start", { authorization: `Bearer ${s.pairToken}` }, JSON.stringify({ access: "read" }))).body) as { code: string }
    const freshOk = await post(s.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.8", "x-openboard-proxy-token": "test-proxy-secret" }, JSON.stringify({ code: fresh.code, device_name: "Alice Phone", platform: "ios" }))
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
    const afterHup = await post(s.port, "/api/pair/exchange", { host: "mac.tail.ts.net", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.8", "x-openboard-proxy-token": "test-proxy-secret" }, JSON.stringify({ code: hupCode, device_name: "Late", platform: "web" }))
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
  const sLong = await startWeb({ root: pLong.dir, host: "127.0.0.1", port: 0, version: "0.13.0-s2", stateDir: join(deepXdg, "openboard", "instances"), registryParent: shellLeaseRegistry() })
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
  const sockDir = shortSocketDir()
  assert.ok(credentialReadPaths(env).includes(sockDir), "sandbox must deny reading fallback socket dir")
  assert.ok(protectedPaths(TMP, env).includes(sockDir), "sandbox must deny writing fallback socket dir")
  const altEnv = { ...process.env, HOME: TMP, XDG_STATE_HOME: join(TMP, "alt-xdg-state") }
  const defaultObDir = join(TMP, ".local", "state", "openboard")
  assert.ok(credentialReadPaths(altEnv).includes(defaultObDir), "sandbox must still protect default HOME openboard state dir when XDG_STATE_HOME differs")
  assert.ok(protectedPaths(TMP, altEnv).includes(defaultObDir), "sandbox must still protect default HOME openboard state dir for writes when XDG_STATE_HOME differs")
  // Separate web and plugin XDG_STATE_HOME: running server's stateDir is still protected in plugin sandbox
  const webSrv = await setup()
  const pluginEnv = { ...process.env, HOME: TMP, XDG_STATE_HOME: join(TMP, "plugin-different-xdg") }
  try {
    assert.ok(credentialReadPaths(pluginEnv, process.platform, { parent: shellLeaseRegistry() }).includes(webSrv.stateDir), "plugin sandbox must deny reading web server's custom XDG stateDir")
    assert.ok(protectedPaths(webSrv.dir, pluginEnv, { parent: shellLeaseRegistry() }).includes(webSrv.stateDir), "plugin sandbox must deny writing web server's custom XDG stateDir")
    await webSrv.close()
    assert.ok(credentialReadPaths(pluginEnv, process.platform, { parent: shellLeaseRegistry() }).includes(webSrv.stateDir), "plugin sandbox must keep protecting custom XDG stateDir after web server exits")
  } finally {
    await webSrv.close().catch(() => {})
    dropState(webSrv.xdg)
  }
  // openboard pair --help works outside an initialized project
  const helpOut = await execFileAsync(process.execPath, [join(process.cwd(), "dist", "cli.js"), "pair", "--help"], { cwd: TMP })
  assert.match(helpOut.stdout, /openboard pair/)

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
    let failCommit = false
    let commitSyncs = 0
    const mgr = new PairingManager({
      root: p.dir,
      stateDir,
      syncDir: () => {
        if (!failCommit) return
        commitSyncs += 1
        if (commitSyncs < 2) return
        failCommit = false
        const e = new Error("eio") as NodeJS.ErrnoException
        e.code = "EIO"
        throw e
      },
    })
    const started = await mgr.startAsync({ access: "read", host: "127.0.0.1", fingerprint: "a".repeat(64) })
    failCommit = true
    commitSyncs = 0
    const srv = http.createServer((req, res) => {
      const boundPort = (srv.address() as { port?: number } | null)?.port ?? 0
      handlePairRoute(req.method ?? "GET", req.url ?? "/", req, res, {
        root: p.dir, boundPort, boundAddress: "127.0.0.1", listenHost: "127.0.0.1", remoteHosts: [], stateDir, pairing: mgr,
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
      // Direct non-loopback peer must be rejected with 403 tls_required
      let lanStatus = 0
      let lanBody = ""
      const { EventEmitter } = await import("node:events")
      const fakeReq = Object.assign(new EventEmitter(), { method: "POST", url: "/api/pair/exchange", headers: { host: "192.168.1.10:3000" }, rawHeaders: ["Host", "192.168.1.10:3000"], socket: { remoteAddress: "192.168.1.42" }, pause() {} })
      const fakeRes = { headersSent: false }
      handlePairRoute("POST", "/api/pair/exchange", fakeReq as unknown as http.IncomingMessage, fakeRes as unknown as http.ServerResponse, {
        root: p.dir, boundPort: 3000, boundAddress: "192.168.1.10", listenHost: "192.168.1.10", remoteHosts: [], stateDir, pairing: mgr,
        getIdentity: () => ({ id: "id", fingerprint: "a".repeat(64) }),
        json: (_r, st, body) => { lanStatus = st; lanBody = JSON.stringify(body) },
        empty: (_r, st) => { lanStatus = st },
      })
      await new Promise((r) => setImmediate(r))
      assert.equal(lanStatus, 403)
      assert.equal(JSON.parse(lanBody).error, "tls_required")

      // Explicit LAN bind without concrete remote.hosts requires explicit address on /api/pair/start
      let startStatus = 0
      let startBody = ""
      const startReq = Object.assign(new EventEmitter(), { method: "POST", url: "/api/pair/start", headers: { host: "127.0.0.1:3000", authorization: `Bearer ${mgr.adminToken}`, "content-type": "application/json", "content-length": "17" }, rawHeaders: [], socket: { remoteAddress: "127.0.0.1" }, pause() {} })
      handlePairRoute("POST", "/api/pair/start", startReq as unknown as http.IncomingMessage, fakeRes as unknown as http.ServerResponse, {
        root: p.dir, boundPort: 3000, boundAddress: "192.168.1.10", listenHost: "192.168.1.10", remoteHosts: [], stateDir, pairing: mgr, unixSocket: true, localPair: true,
        getIdentity: () => ({ id: "id", fingerprint: "a".repeat(64) }),
        json: (_r, st, body) => { startStatus = st; startBody = JSON.stringify(body) },
        empty: (_r, st) => { startStatus = st },
      })
      startReq.emit("data", Buffer.from(JSON.stringify({ access: "read" })))
      startReq.emit("end")
      await new Promise((r) => setImmediate(r))
      assert.equal(startStatus, 400)
      assert.equal(JSON.parse(startBody).error, "address_required")

      const r200 = await post(port, "/api/pair/exchange", {}, JSON.stringify({ code: started.code, device_name: "Phone", platform: "ios" }))
      assert.equal(r200.status, 200)
      const devFile = readdirSync(stateDir).find((f) => f.endsWith(".devices.json"))!; assert.equal((JSON.parse(readFileSync(join(stateDir, devFile), "utf8")) as { devices: unknown[] }).devices.length, 1)
    } finally {
      mgr.close()
      await new Promise<void>((r) => srv.close(() => r()))
    }

    // State directory inside an unrelated Git checkout or another project's .board/ is refused
    const otherRepo = join(xdg, "unrelated-repo")
    const { chmodSync, mkdirSync } = await import("node:fs")
    mkdirSync(join(otherRepo, ".git"), { recursive: true, mode: 0o700 })
    chmodSync(otherRepo, 0o700)
    chmodSync(join(otherRepo, ".git"), 0o700)
    const { resolveInstanceStateDir } = await import("../../src/web/remote/instance.ts")
    assert.throws(() => resolveInstanceStateDir(p.dir, { stateDir: join(otherRepo, "state") }), /Git checkout/i)
    const otherProj = join(xdg, "other-proj")
    mkdirSync(join(otherProj, ".board"), { recursive: true, mode: 0o700 })
    chmodSync(otherProj, 0o700)
    chmodSync(join(otherProj, ".board"), 0o700)
    assert.throws(() => resolveInstanceStateDir(p.dir, { stateDir: join(otherProj, ".board", "state") }), /\.board/i)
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
