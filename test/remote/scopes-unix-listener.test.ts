import assert from "node:assert/strict"
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request as unixRequest } from "node:http"
import { createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { addDevice } from "../../src/web/remote/devices.ts"
import { readWebRuntime, registerStateDir } from "../../src/web/remote/pair-runtime.ts"
import { bindWebListener } from "../../src/web/remote/policy/http.ts"
import { withSocketBindLock } from "../../src/web/remote/policy/listener.ts"
import { startWeb } from "../../src/web/server.ts"
import { shellLeaseRegistry, tmpProject } from "../helpers.ts"

const TS_HOST = "mac.tail.ts.net"
const VERSION = "0.13.0-test"

function ownDir(prefix: string): { dir: string; registryParent: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  chmodSync(dir, 0o700)
  const registryParent = shellLeaseRegistry()
  registerStateDir(dir, registryParent)
  return { dir, registryParent }
}

function unix(socketPath: string, method: string, path: string, token?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = unixRequest({ socketPath, method, path, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("bindWebListener rejects an unprotected directory and accepts a protected state directory", async () => {
  const open = mkdtempSync(join(tmpdir(), "ob-unprot-"))
  chmodSync(open, 0o700)
  const rejected = createServer()
  await assert.rejects(() => bindWebListener(rejected, { port: 0, host: "127.0.0.1", socketPath: join(open, "web.sock") }), /sandbox-protected/)
  rejected.close()
  const home = ownDir("ob-prot-")
  const accepted = createServer()
  const bound = await bindWebListener(accepted, { port: 0, host: "127.0.0.1", socketPath: join(home.dir, "web.sock"), registryParent: home.registryParent })
  assert.equal(bound.unixSocket, true)
  await bound.close(accepted)
  bound.cleanup()
  rmSync(open, { recursive: true, force: true })
  rmSync(home.dir, { recursive: true, force: true })
})

test("owner pair socket lists and revokes devices while the public unix listener stays closed", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const cfg = join(project.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts: ["${TS_HOST}"]\n`)
  const stateDir = mkdtempSync(join(tmpdir(), "ob-owner-"))
  chmodSync(stateDir, 0o700)
  const socketPath = join(stateDir, "web.sock")
  const web = await startWeb({
    root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, socketPath,
    registryParent: shellLeaseRegistry(),
  })
  const dev = addDevice(project.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir })
  const pair = readWebRuntime(project.dir, { stateDir })?.record.socket
  const host = { Host: TS_HOST }
  const closed = new Promise<string>((resolve, reject) => {
    const req = unixRequest({ socketPath, path: "/api/stream", method: "GET", headers: { ...host, Authorization: `Bearer ${dev.token}` } }, (res) => {
      let buf = ""
      res.on("data", (chunk: Buffer) => { buf += chunk.toString("utf8") })
      res.on("end", () => resolve(buf))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    assert.equal(typeof pair, "string")
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal((await unix(socketPath, "GET", "/api/devices", web.pairToken, host)).status, 403)
    assert.equal((await unix(socketPath, "POST", `/api/devices/${dev.device.id}/revoke`, web.token, host)).status, 403)
    const listed = await unix(pair!, "GET", "/api/devices", web.pairToken)
    assert.equal(listed.status, 200)
    assert.match(listed.body, new RegExp(dev.device.id))
    const revoked = await unix(pair!, "POST", `/api/devices/${dev.device.id}/revoke`, web.pairToken)
    assert.equal(revoked.status, 200)
    const later = await unix(socketPath, "GET", "/api/instance", dev.token, host)
    assert.equal(later.status, 401)
    assert.equal(JSON.parse(later.body).error, "revoked")
    const text = await Promise.race([closed, new Promise<string>((_, reject) => setTimeout(() => reject(new Error("sse stayed open")), 4000))])
    assert.match(text, /event: hello/)
  } finally {
    await web.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test("closeUnixServer waits for the bind lock and keeps a replacement socket", async () => {
  const home = ownDir("ob-close-")
  const path = join(home.dir, "web.sock")
  const server = createServer()
  const bound = await bindWebListener(server, { port: 0, host: "127.0.0.1", socketPath: path, registryParent: home.registryParent })
  renameSync(path, join(home.dir, "old.sock"))
  const replacement = createNetServer()
  await new Promise<void>((resolve, reject) => { replacement.once("error", reject); replacement.listen(path, () => resolve()) })
  chmodSync(path, 0o600)
  const before = lstatSync(path)
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let ready!: () => void
  const armed = new Promise<void>((resolve) => { ready = resolve })
  const lock = withSocketBindLock(path, async () => { ready(); await held })
  await armed
  let finished = false
  const closing = bound.close(server).then(() => { finished = true })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(finished, false)
  assert.equal(lstatSync(path).ino, before.ino)
  release()
  await lock
  await closing
  assert.equal(existsSync(path), true)
  assert.equal(lstatSync(path).ino, before.ino)
  await new Promise<void>((resolve) => replacement.close(() => resolve()))
  rmSync(home.dir, { recursive: true, force: true })
})
