import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../../../src/config.ts"
import { pendingHash } from "../../../src/inbox.ts"
import { Board, stepLabel } from "../../../src/store.ts"
import { addDevice } from "../../../src/web/remote/devices.ts"
import { revokeDeviceById } from "../../../src/web/remote/devices/store.ts"
import { startWeb } from "../../../src/web/server.ts"
import { shellLeaseRegistry, tmpProject } from "../../helpers.ts"

const TMP = process.env.TMPDIR || "/tmp"
const VERSION = "0.13.0-test"
const TS_HOST = "mac.tail.ts.net"
const PROXY = "test-proxy-secret"
const ORIGIN_A = "https://board-a.tail.ts.net"
const ORIGIN_B = "https://board-b.tail.ts.net"
const EVIL_ORIGIN = "https://evil.example"

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string }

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

function seedGate(dir: string) {
  const boardDir = join(dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const row = board.file({ kind: "spec_row", title: "Approve CORS card" }, "planner")
  board.claim("planner", { session: "s-p1", model: "anthropic/claude-opus-5-5", agent: "planner" }, row.id)
  board.submit("s-p1", row.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-r1", model: "openai/gpt-6.2-sol", agent: "reviewer" }, row.id)
  board.verify("s-r1", row.id, { verdict: "accept" })
  const rec = board.get(row.id)
  const gate = {
    id: row.id,
    seen: { phase: rec.run.phase, step: stepLabel(rec.flow[rec.run.pos]) ?? "", pendingHash: pendingHash(rec) },
  }
  board.close()
  return gate
}

async function setup() {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const gate = seedGate(p.dir)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n    - ${TS_HOST}\n`)
  const stateDir = mkdtempSync(join(TMP, "openboard-s5-cors-"))
  const web = await startWeb({
    root: p.dir,
    host: "127.0.0.1",
    port: 0,
    write: true,
    version: VERSION,
    stateDir,
    proxyToken: PROXY,
    registryParent: shellLeaseRegistry(),
  })
  return {
    dir: p.dir,
    gate,
    ...web,
    async done() {
      await web.close()
      rmSync(stateDir, { recursive: true, force: true })
    },
  }
}

const httpsHeaders = (origin?: string, extra: Record<string, string> = {}) => ({
  Host: TS_HOST,
  "X-Forwarded-Proto": "https",
  "X-OpenBoard-Proxy-Token": PROXY,
  "X-Forwarded-For": "100.64.0.2",
  ...(origin ? { Origin: origin } : {}),
  ...extra,
})

test("S5 CORS: paired origin preflight, GET/POST decision, isolation, and immediate revocation removal", async () => {
  const env = await setup()
  try {
    // Before any device is paired, preflight from ORIGIN_A is rejected.
    const preBefore = await call(env.port, "/api/snapshot", {
      method: "OPTIONS",
      headers: httpsHeaders(ORIGIN_A, { "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "Authorization" }),
    })
    assert.equal(preBefore.status, 403)
    assert.equal(preBefore.headers["access-control-allow-origin"], undefined)

    // Pair Device A (decide, ORIGIN_A) and Device B (read, ORIGIN_B)
    const devA = addDevice(env.dir, { name: "Web A", platform: "web", access: "decide", origin: ORIGIN_A }, { stateDir: env.stateDir })
    const devB = addDevice(env.dir, { name: "Web B", platform: "web", access: "read", origin: ORIGIN_B }, { stateDir: env.stateDir })

    // Preflight for paired ORIGIN_A succeeds on GET API and POST /api/action
    const preGet = await call(env.port, "/api/notifications", {
      method: "OPTIONS",
      headers: httpsHeaders(ORIGIN_A, { "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "Authorization" }),
    })
    assert.equal(preGet.status, 204)
    assert.equal(preGet.headers["access-control-allow-origin"], ORIGIN_A)
    assert.equal(preGet.headers["access-control-allow-credentials"], undefined)
    assert.match(String(preGet.headers["access-control-allow-methods"] ?? ""), /\bGET\b/)
    assert.match(String(preGet.headers["access-control-allow-headers"] ?? "").toLowerCase(), /\bauthorization\b/)
    assert.match(String(preGet.headers.vary ?? ""), /\bOrigin\b/)

    const prePost = await call(env.port, "/api/action", {
      method: "OPTIONS",
      headers: httpsHeaders(ORIGIN_A, { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Authorization, Content-Type" }),
    })
    assert.equal(prePost.status, 204)
    assert.equal(prePost.headers["access-control-allow-origin"], ORIGIN_A)
    assert.match(String(prePost.headers["access-control-allow-methods"] ?? ""), /\bPOST\b/)

    // Disallowed method on preflight is refused without ACAO
    const preBadMethod = await call(env.port, "/api/snapshot", {
      method: "OPTIONS",
      headers: httpsHeaders(ORIGIN_A, { "Access-Control-Request-Method": "DELETE" }),
    })
    assert.equal(preBadMethod.status, 403)
    assert.equal(preBadMethod.headers["access-control-allow-origin"], undefined)

    // Foreign unpaired origin is refused on preflight and gets no ACAO on GET
    const preEvil = await call(env.port, "/api/snapshot", {
      method: "OPTIONS",
      headers: httpsHeaders(EVIL_ORIGIN, { "Access-Control-Request-Method": "GET" }),
    })
    assert.equal(preEvil.status, 403)
    assert.equal(preEvil.headers["access-control-allow-origin"], undefined)

    const getEvil = await call(env.port, "/api/instance", {
      headers: httpsHeaders(EVIL_ORIGIN, { Authorization: `Bearer ${devA.token}` }),
    })
    assert.equal(getEvil.status, 200)
    assert.equal(getEvil.headers["access-control-allow-origin"], undefined)

    // Invalid Host is rejected 403 even on OPTIONS with paired origin
    const badHost = await call(env.port, "/api/snapshot", {
      method: "OPTIONS",
      headers: { Host: "evil.example", Origin: ORIGIN_A, "Access-Control-Request-Method": "GET" },
    })
    assert.equal(badHost.status, 403)
    assert.equal(badHost.headers["access-control-allow-origin"], undefined)

    // Localhost-only admin routes and static pages never emit ACAO
    for (const path of ["/api/devices", "/api/pair/start", "/api/pair/cancel", "/"]) {
      const res = await call(env.port, path, {
        method: "OPTIONS",
        headers: httpsHeaders(ORIGIN_A, { "Access-Control-Request-Method": "GET" }),
      })
      assert.equal(res.headers["access-control-allow-origin"], undefined, `no ACAO on ${path}`)
    }

    // Authenticated GET with Device A on ORIGIN_A gets ACAO: ORIGIN_A
    const getOk = await call(env.port, "/api/instance", {
      headers: httpsHeaders(ORIGIN_A, { Authorization: `Bearer ${devA.token}` }),
    })
    assert.equal(getOk.status, 200)
    assert.equal(getOk.headers["access-control-allow-origin"], ORIGIN_A)
    assert.equal(getOk.headers["access-control-allow-credentials"], undefined)
    assert.match(String(getOk.headers.vary ?? ""), /\bOrigin\b/)

    const streamHead = await call(env.port, "/api/stream", {
      method: "HEAD",
      headers: httpsHeaders(ORIGIN_A, { Authorization: `Bearer ${devA.token}` }),
    })
    assert.equal(streamHead.status, 200)
    assert.equal(streamHead.headers["access-control-allow-origin"], ORIGIN_A)

    // Cross-device isolation: Device A token from Device B's origin gets NO ACAO on GET and 403 on POST /api/action
    const getCross = await call(env.port, "/api/instance", {
      headers: httpsHeaders(ORIGIN_B, { Authorization: `Bearer ${devA.token}` }),
    })
    assert.equal(getCross.status, 200)
    assert.equal(getCross.headers["access-control-allow-origin"], undefined)

    const postCross = await call(env.port, "/api/action", {
      method: "POST",
      headers: httpsHeaders(ORIGIN_B, {
        Authorization: `Bearer ${devA.token}`,
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "cross-site",
      }),
      body: JSON.stringify({ action: "approve", id: env.gate.id, seen: env.gate.seen }),
    })
    assert.equal(postCross.status, 403)
    assert.equal(postCross.headers["access-control-allow-origin"], undefined)

    // Web owner token with paired cross-origin NEVER gets ACAO
    const webCross = await call(env.port, "/api/instance", {
      headers: httpsHeaders(ORIGIN_A, { Authorization: `Bearer ${env.token}` }),
    })
    assert.equal(webCross.status, 200)
    assert.equal(webCross.headers["access-control-allow-origin"], undefined)

    // Device A calling POST /api/action from its own paired ORIGIN_A with Sec-Fetch-Site: cross-site succeeds
    const postOk = await call(env.port, "/api/action", {
      method: "POST",
      headers: httpsHeaders(ORIGIN_A, {
        Authorization: `Bearer ${devA.token}`,
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "cross-site",
      }),
      body: JSON.stringify({ action: "approve", id: env.gate.id, seen: env.gate.seen }),
    })
    assert.equal(postOk.status, 202, postOk.body)
    assert.equal(postOk.headers["access-control-allow-origin"], ORIGIN_A)

    // Self-revoke from ORIGIN_A succeeds with ACAO, and immediately removes ORIGIN_A from CORS allowlist
    const selfRevoke = await call(env.port, "/api/devices/self/revoke", {
      method: "POST",
      headers: httpsHeaders(ORIGIN_A, { Authorization: `Bearer ${devA.token}`, "Sec-Fetch-Site": "cross-site" }),
    })
    assert.equal(selfRevoke.status, 200, selfRevoke.body)
    assert.equal(selfRevoke.headers["access-control-allow-origin"], ORIGIN_A)

    const preAfterRevoke = await call(env.port, "/api/snapshot", {
      method: "OPTIONS",
      headers: httpsHeaders(ORIGIN_A, { "Access-Control-Request-Method": "GET" }),
    })
    assert.equal(preAfterRevoke.status, 403)
    assert.equal(preAfterRevoke.headers["access-control-allow-origin"], undefined)

    // Device B's origin is still allowed
    const preB = await call(env.port, "/api/snapshot", {
      method: "OPTIONS",
      headers: httpsHeaders(ORIGIN_B, { "Access-Control-Request-Method": "GET" }),
    })
    assert.equal(preB.status, 204)
    assert.equal(preB.headers["access-control-allow-origin"], ORIGIN_B)
    void devB
  } finally {
    await env.done()
  }
})

test("S5 CORS: cross-origin web pairing preflight and exchange binds origin for subsequent API calls", async () => {
  const env = await setup()
  try {
    const pre = await call(env.port, "/api/pair/exchange", {
      method: "OPTIONS",
      headers: httpsHeaders(ORIGIN_A, {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type",
      }),
    })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers["access-control-allow-origin"], ORIGIN_A)
    assert.equal(pre.headers["access-control-allow-methods"], "POST")

    const started = await call(env.port, "/api/pair/start", {
      method: "POST",
      headers: {
        Host: `127.0.0.1:${env.port}`,
        Authorization: `Bearer ${env.pairToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ access: "decide" }),
    })
    assert.equal(started.status, 200, started.body)
    const { code, fingerprint } = JSON.parse(started.body) as { code: string; fingerprint: string }

    const missingFp = await call(env.port, "/api/pair/exchange", {
      method: "POST",
      headers: httpsHeaders(ORIGIN_A, { "Content-Type": "application/json" }),
      body: JSON.stringify({ code, device_name: "Web A", platform: "web", origin: ORIGIN_A }),
    })
    assert.equal(missingFp.status, 400)
    assert.equal(missingFp.headers["access-control-allow-origin"], ORIGIN_A)

    const mismatch = await call(env.port, "/api/pair/exchange", {
      method: "POST",
      headers: httpsHeaders(ORIGIN_A, { "Content-Type": "application/json" }),
      body: JSON.stringify({ code, device_name: "Web A", platform: "web", origin: ORIGIN_B, expected_fingerprint: fingerprint }),
    })
    assert.equal(mismatch.status, 400)
    assert.equal(mismatch.headers["access-control-allow-origin"], ORIGIN_A)

    const exchanged = await call(env.port, "/api/pair/exchange", {
      method: "POST",
      headers: httpsHeaders(ORIGIN_A, { "Content-Type": "application/json" }),
      body: JSON.stringify({ code, device_name: "Web A", platform: "web", origin: ORIGIN_A, expected_fingerprint: fingerprint }),
    })
    assert.equal(exchanged.status, 200, exchanged.body)
    assert.equal(exchanged.headers["access-control-allow-origin"], ORIGIN_A)
    const { token } = JSON.parse(exchanged.body) as { token: string }

    const apiRes = await call(env.port, "/api/instance", {
      headers: httpsHeaders(ORIGIN_A, { Authorization: `Bearer ${token}` }),
    })
    assert.equal(apiRes.status, 200)
    assert.equal(apiRes.headers["access-control-allow-origin"], ORIGIN_A)
  } finally {
    await env.done()
  }
})

test("revoked origin is denied board preflight but can read terminal status via self/status and preview pair identity", async () => {
  const s = await setup()
  try {
    const dev = await addDevice(s.dir, { name: "RevokedWeb", platform: "web", access: "decide", origin: ORIGIN_A }, { stateDir: s.stateDir })
    await revokeDeviceById(s.dir, dev.device.id, { stateDir: s.stateDir })

    const boardPre = await call(s.port, "/api/board", {
      method: "OPTIONS",
      headers: { host: TS_HOST, "x-openboard-proxy": PROXY, "x-forwarded-proto": "https", origin: ORIGIN_A, "access-control-request-method": "GET" },
    })
    assert.equal(boardPre.status, 403)

    const statusPre = await call(s.port, "/api/devices/self/status", {
      method: "OPTIONS",
      headers: { host: TS_HOST, "x-openboard-proxy": PROXY, "x-forwarded-proto": "https", origin: ORIGIN_A, "access-control-request-method": "GET" },
    })
    assert.equal(statusPre.status, 204)
    assert.equal(statusPre.headers["access-control-allow-origin"], ORIGIN_A)

    const statusRes = await call(s.port, "/api/devices/self/status", {
      method: "GET",
      headers: { host: TS_HOST, "x-openboard-proxy": PROXY, "x-forwarded-proto": "https", origin: ORIGIN_A, authorization: `Bearer ${dev.token}` },
    })
    assert.equal(statusRes.status, 401)
    assert.equal(statusRes.headers["access-control-allow-origin"], ORIGIN_A)
    assert.deepEqual(JSON.parse(statusRes.body), { error: "revoked" })

    const idRes = await call(s.port, "/api/pair/identity", {
      method: "GET",
      headers: httpsHeaders(ORIGIN_A),
    })
    assert.equal(idRes.status, 200)
    assert.equal(idRes.headers["access-control-allow-origin"], ORIGIN_A)
    const idBody = JSON.parse(idRes.body) as { id: string; fingerprint: string }
    assert.ok(idBody.id && idBody.fingerprint.length === 64)
  } finally {
    await s.done()
  }
})

test("pair/exchange rejects mismatched expected_fingerprint without consuming code and identity preview has separate rate budget", async () => {
  const s = await setup()
  try {
    const started = await call(s.port, "/api/pair/start", {
      method: "POST",
      headers: { Host: `127.0.0.1:${s.port}`, Authorization: `Bearer ${s.pairToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ access: "decide" }),
    })
    assert.equal(started.status, 200, started.body)
    const { code, fingerprint } = JSON.parse(started.body) as { code: string; fingerprint: string }

    // Exhaust identity preview rate limit (15+)
    let hit429 = false
    for (let i = 0; i < 20; i++) {
      const r = await call(s.port, "/api/pair/identity", { method: "GET", headers: httpsHeaders(ORIGIN_A) })
      if (r.status === 429) { hit429 = true; break }
    }
    assert.equal(hit429, true)

    // Mismatched expected_fingerprint returns 409 without consuming the code
    const badFp = await call(s.port, "/api/pair/exchange", {
      method: "POST",
      headers: httpsHeaders(ORIGIN_A, { "Content-Type": "application/json" }),
      body: JSON.stringify({ code, device_name: "Web A", platform: "web", origin: ORIGIN_A, expected_fingerprint: "0".repeat(64) }),
    })
    assert.equal(badFp.status, 409)

    // Real fingerprint still succeeds on the same code even after identity preview hit 429
    const goodFp = await call(s.port, "/api/pair/exchange", {
      method: "POST",
      headers: httpsHeaders(ORIGIN_A, { "Content-Type": "application/json" }),
      body: JSON.stringify({ code, device_name: "Web A", platform: "web", origin: ORIGIN_A, expected_fingerprint: fingerprint }),
    })
    assert.equal(goodFp.status, 200, goodFp.body)
  } finally {
    await s.done()
  }
})
