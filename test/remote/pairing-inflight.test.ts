import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { tmpProject } from "../helpers.ts"
import { readDevices } from "../../src/web/remote/devices.ts"

const PROXY = "test-proxy-secret"

function freshState() {
  return mkdtempSync(join(realpathSync(tmpdir()), "openboard-review-"))
}

function project() {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  return p
}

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
