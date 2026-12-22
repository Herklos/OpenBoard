import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import test from "node:test"
import { addDevice } from "../../src/web/remote/devices.ts"
import { instanceStateKey } from "../../src/web/remote/state.ts"
import { createShellLeaseTracker } from "../../src/web/remote/shell-lease.ts"
import { startWeb } from "../../src/web/server.ts"
import { shellLeaseRegistry, tmpProject } from "../helpers.ts"

const TMP = process.env.TMPDIR || "/tmp"
const VERSION = "0.13.0-test"
const DAY_MS = 24 * 60 * 60 * 1000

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

async function setup(hosts?: string[]) {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  if (hosts?.length) {
    const cfg = join(p.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts:\n${hosts.map((h) => `    - ${JSON.stringify(h)}`).join("\n")}\n`)
  }
  const stateDir = mkdtempSync(join(TMP, "openboard-s3-"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry() })
  return {
    dir: p.dir,
    stateDir,
    ...web,
    async done() {
      await web.close()
      rmSync(stateDir, { recursive: true, force: true })
    },
  }
}

function storePath(rootDir: string, stateDir: string): string {
  return join(stateDir, `${instanceStateKey(rootDir)}.devices.json`)
}

test("device bearer auth reads /api/instance and board routes, never via query string, and stays off admin/write routes", async () => {
  const web = await setup()
  try {
    const readDev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    const decideDev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })

    const instWeb = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${web.token}` } })
    assert.equal(instWeb.status, 200)
    const webBody = JSON.parse(instWeb.body) as { capabilities: { device_tokens: boolean; write: boolean } }
    assert.equal(webBody.capabilities.device_tokens, true)
    assert.equal(webBody.capabilities.write, true)

    for (const dev of [readDev, decideDev]) {
      const inst = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${dev.token}` } })
      assert.equal(inst.status, 200)
      const body = JSON.parse(inst.body) as { capabilities: { device_tokens: boolean; write: boolean } }
      assert.equal(body.capabilities.device_tokens, true)
      assert.equal(body.capabilities.write, false)

      const board = await call(web.port, "/api/board", { headers: { Authorization: `Bearer ${dev.token}` } })
      assert.equal(board.status, 200)

      const snap = await call(web.port, "/api/snapshot", { headers: { Authorization: `Bearer ${dev.token}` } })
      assert.equal(snap.status, 200)

      const viaQuery = await call(web.port, `/api/instance?token=${encodeURIComponent(dev.token)}`)
      assert.equal(viaQuery.status, 401)

      const listAdmin = await call(web.port, "/api/devices", { headers: { Authorization: `Bearer ${dev.token}` } })
      assert.equal(listAdmin.status, 401)

      const revokeAdmin = await call(web.port, `/api/devices/${readDev.device.id}/revoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${dev.token}`, Origin: `http://127.0.0.1:${web.port}` },
      })
      assert.equal(revokeAdmin.status, 403)
      assert.equal(revokeAdmin.headers["cache-control"], "no-store")
      assert.deepEqual(JSON.parse(revokeAdmin.body), { error: "scope" })

      const pairStart = await call(web.port, "/api/pair/start", {
        method: "POST",
        headers: { Authorization: `Bearer ${dev.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ access: "read" }),
      })
      assert.equal(pairStart.status, 403)
      assert.equal(pairStart.headers["cache-control"], "no-store")
      assert.deepEqual(JSON.parse(pairStart.body), { error: "scope" })

      const pairCancel = await call(web.port, "/api/pair/cancel", {
        method: "POST",
        headers: { Authorization: `Bearer ${dev.token}`, "Content-Type": "application/json" },
        body: "{}",
      })
      assert.equal(pairCancel.status, 403)
      assert.equal(pairCancel.headers["cache-control"], "no-store")
      assert.deepEqual(JSON.parse(pairCancel.body), { error: "scope" })

      const settingsWrite = await call(web.port, "/api/settings", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${dev.token}`,
          Origin: `http://127.0.0.1:${web.port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ changes: [] }),
      })
      assert.equal(settingsWrite.status, 403)
      assert.equal(settingsWrite.headers["cache-control"], "no-store")
      assert.deepEqual(JSON.parse(settingsWrite.body), { error: "scope" })

      const chatRead = await call(web.port, "/api/chat", { headers: { Authorization: `Bearer ${dev.token}` } })
      assert.equal(chatRead.status, 200)
      assert.equal((JSON.parse(chatRead.body) as { write: boolean }).write, false)

      const storage = await call(web.port, "/api/attachments/storage", { headers: { Authorization: `Bearer ${dev.token}` } })
      assert.equal(storage.status, 200)
      assert.equal((JSON.parse(storage.body) as { write: boolean }).write, false)

      const chatWrite = await call(web.port, "/api/chat", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${dev.token}`,
          Origin: `http://127.0.0.1:${web.port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "hi" }),
      })
      assert.equal(chatWrite.status, 403)
      assert.equal(chatWrite.headers["cache-control"], "no-store")
      assert.deepEqual(JSON.parse(chatWrite.body), { error: "scope" })

      const fileAction = await call(web.port, "/api/action", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${dev.token}`,
          Origin: `http://127.0.0.1:${web.port}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "file", kind: "task", title: "Nope" }),
      })
      assert.equal(fileAction.status, 403)
      assert.equal(fileAction.headers["cache-control"], "no-store")
      assert.deepEqual(JSON.parse(fileAction.body), { error: "scope" })
    }
  } finally { await web.done() }
})

test("GET /api/devices lists active and <=30d ended metadata without token_hash, and POST /api/devices/:id/revoke revokes immediately", async () => {
  const web = await setup(["demo.ts.net"])
  try {
    const now = Date.now()
    const active = addDevice(web.dir, { name: "Laptop", platform: "web", access: "decide", origin: "https://app.example" }, { stateDir: web.stateDir, now: new Date(now - 2 * DAY_MS) })
    const oldRevoked = addDevice(web.dir, { name: "Ancient", platform: "ios", access: "read" }, { stateDir: web.stateDir, now: new Date(now - 45 * DAY_MS) })
    const recentExpired = addDevice(web.dir, { name: "Stale", platform: "android", access: "read" }, { stateDir: web.stateDir, now: new Date(now - 35 * DAY_MS) })
    const oldExpired = addDevice(web.dir, { name: "Forgotten", platform: "web", access: "read" }, { stateDir: web.stateDir, now: new Date(now - 65 * DAY_MS) })

    const file = storePath(web.dir, web.stateDir)
    const store = JSON.parse(readFileSync(file, "utf8")) as { version: 1; devices: Array<{ id: string; revoked_at: string | null }> }
    store.devices.find((d) => d.id === oldRevoked.device.id)!.revoked_at = new Date(now - 31 * DAY_MS).toISOString()
    writeFileSync(file, JSON.stringify(store, null, 2) + "\n")

    const remoteList = await call(web.port, "/api/devices", { headers: { Host: "demo.ts.net", Authorization: `Bearer ${web.token}` } })
    assert.equal(remoteList.status, 403)
    assert.equal(remoteList.headers["cache-control"], "no-store")

    const listRes = await call(web.port, "/api/devices", { headers: { Authorization: `Bearer ${web.token}` } })
    assert.equal(listRes.status, 200)
    assert.equal(listRes.headers["cache-control"], "no-store")
    assert.ok(!listRes.body.includes("token_hash"))
    const listed = JSON.parse(listRes.body) as { devices: Array<Record<string, unknown>> }
    const byId = new Map(listed.devices.map((d) => [String(d.id), d]))
    assert.equal(byId.get(active.device.id)?.status, "active")
    assert.equal(byId.get(recentExpired.device.id)?.status, "expired")
    assert.ok(typeof byId.get(recentExpired.device.id)?.expired_at === "string")
    assert.equal(byId.has(oldRevoked.device.id), false)
    assert.equal(byId.has(oldExpired.device.id), false)

    const expCall = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${recentExpired.token}` } })
    assert.equal(expCall.status, 401)
    assert.equal(expCall.headers["cache-control"], "no-store")
    assert.deepEqual(JSON.parse(expCall.body), { error: "expired" })

    const unknownRevoke = await call(web.port, "/api/devices/does-not-exist/revoke", {
      method: "POST",
      headers: { Authorization: `Bearer ${web.token}` },
    })
    assert.equal(unknownRevoke.status, 404)
    assert.equal(unknownRevoke.headers["cache-control"], "no-store")

    const remoteRevoke = await call(web.port, `/api/devices/${active.device.id}/revoke`, {
      method: "POST",
      headers: { Host: "demo.ts.net", Authorization: `Bearer ${web.token}` },
    })
    assert.equal(remoteRevoke.status, 403)

    const rev1 = await call(web.port, `/api/devices/${active.device.id}/revoke`, {
      method: "POST",
      headers: { Authorization: `Bearer ${web.token}` },
    })
    assert.equal(rev1.status, 200)
    assert.equal(rev1.headers["cache-control"], "no-store")
    const rev2 = await call(web.port, `/api/devices/${active.device.id}/revoke`, {
      method: "POST",
      headers: { Authorization: `Bearer ${web.token}` },
    })
    assert.equal(rev2.status, 200)

    const afterRevoke = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${active.token}` } })
    assert.equal(afterRevoke.status, 401)
    assert.equal(afterRevoke.headers["cache-control"], "no-store")
    assert.deepEqual(JSON.parse(afterRevoke.body), { error: "revoked" })
  } finally { await web.done() }
})

test("POST /api/devices/self/revoke revokes only the calling device for read and decide scopes", async () => {
  const web = await setup(["demo.ts.net"])
  try {
    const devA = addDevice(web.dir, { name: "A", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    const devB = addDevice(web.dir, { name: "B", platform: "android", access: "decide" }, { stateDir: web.stateDir })

    const webSelf = await call(web.port, "/api/devices/self/revoke", {
      method: "POST",
      headers: { Authorization: `Bearer ${web.token}` },
    })
    assert.equal(webSelf.status, 401)
    assert.equal(webSelf.headers["cache-control"], "no-store")

    const selfA = await call(web.port, "/api/devices/self/revoke", {
      method: "POST",
      headers: { Host: "demo.ts.net", Authorization: `Bearer ${devA.token}` },
    })
    assert.equal(selfA.status, 200)
    assert.equal(selfA.headers["cache-control"], "no-store")

    const afterA = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${devA.token}` } })
    assert.equal(afterA.status, 401)
    assert.deepEqual(JSON.parse(afterA.body), { error: "revoked" })

    const stillB = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${devB.token}` } })
    assert.equal(stillB.status, 200)

    const selfB = await call(web.port, "/api/devices/self/revoke", {
      method: "POST",
      headers: { Authorization: `Bearer ${devB.token}` },
    })
    assert.equal(selfB.status, 200)
    const afterB = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${devB.token}` } })
    assert.equal(afterB.status, 401)
    assert.deepEqual(JSON.parse(afterB.body), { error: "revoked" })
  } finally { await web.done() }
})

test("last_seen_at updates on first request and is throttled to at most once per 60 seconds", async () => {
  const web = await setup()
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    const r1 = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${dev.token}` } })
    assert.equal(r1.status, 200)

    const list1 = JSON.parse((await call(web.port, "/api/devices", { headers: { Authorization: `Bearer ${web.token}` } })).body) as { devices: Array<{ id: string; last_seen_at: string | null }> }
    const seen1 = list1.devices.find((d) => d.id === dev.device.id)?.last_seen_at
    assert.ok(seen1, "first request must record last_seen_at")

    await new Promise((r) => setTimeout(r, 25))
    const r2 = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${dev.token}` } })
    assert.equal(r2.status, 200)
    const list2 = JSON.parse((await call(web.port, "/api/devices", { headers: { Authorization: `Bearer ${web.token}` } })).body) as { devices: Array<{ id: string; last_seen_at: string | null }> }
    assert.equal(list2.devices.find((d) => d.id === dev.device.id)?.last_seen_at, seen1)
  } finally { await web.done() }
})

test("last_seen_at updates again once the stored timestamp is at least 60 seconds old", async () => {
  const web = await setup()
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    const file = storePath(web.dir, web.stateDir)
    const store = JSON.parse(readFileSync(file, "utf8")) as { devices: Array<{ id: string; last_seen_at: string | null }> }
    const stale = new Date(Date.now() - 61_000).toISOString()
    store.devices.find((d) => d.id === dev.device.id)!.last_seen_at = stale
    writeFileSync(file, JSON.stringify(store, null, 2) + "\n")
    const again = await call(web.port, "/api/instance", { headers: { Authorization: `Bearer ${dev.token}` } })
    assert.equal(again.status, 200)
    const list = JSON.parse((await call(web.port, "/api/devices", { headers: { Authorization: `Bearer ${web.token}` } })).body) as { devices: Array<{ id: string; last_seen_at: string | null }> }
    const seen = list.devices.find((d) => d.id === dev.device.id)?.last_seen_at
    assert.ok(seen && seen !== stale)
  } finally { await web.done() }
})

function leaseFiles(parent: string): string[] {
  return readdirSync(join(parent, "shells")).filter((name) => name.endsWith(".json"))
}

test("shell-lease tracker unifies callID and command keys across acquire and release", () => {
  const parent = mkdtempSync(join(TMP, "openboard-lease-keys-"))
  try {
    const tracker = createShellLeaseTracker(parent)
    const held = () => ({ protectedDirs: [] as string[], readDeniedDirs: [] as string[], value: true })
    tracker.acquire({ callID: "call-1", sessionID: "s1", command: "echo hi" }, held)
    assert.equal(leaseFiles(parent).length, 1)
    tracker.release({ callID: "call-1", sessionID: "s1" })
    assert.equal(leaseFiles(parent).length, 0)
    tracker.acquire({ sessionID: "s2", command: "echo bye" }, held)
    assert.equal(leaseFiles(parent).length, 1)
    tracker.release({ sessionID: "s2", command: "echo bye" })
    assert.equal(leaseFiles(parent).length, 0)
    tracker.releaseAll()
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})
