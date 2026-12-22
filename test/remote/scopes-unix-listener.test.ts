import assert from "node:assert/strict"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { createServer, request, request as unixRequest } from "node:http"
import type { IncomingHttpHeaders } from "node:http"
import { createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../../src/config.ts"
import { drainInbox } from "../../src/inbox.ts"
import { acquireLock } from "../../src/lock.ts"
import { openQuestions } from "../../src/routing/questions.ts"
import { Board } from "../../src/store.ts"
import { addDevice } from "../../src/web/remote/devices.ts"
import { isLoopbackAuthority } from "../../src/web/remote/host.ts"
import { readWebRuntime, recordActiveShell, registerStateDir } from "../../src/web/remote/pair-runtime.ts"
import { bindWebListener } from "../../src/web/remote/policy/http.ts"
import { withSocketBindLock } from "../../src/web/remote/policy/listener.ts"
import { startWeb } from "../../src/web/server.ts"
import { A, approvedSpecAndTask, shellLeaseRegistry, tmpProject } from "../helpers.ts"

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
      const finish = () => resolve(buf)
      res.on("data", (chunk: Buffer) => { buf += chunk.toString("utf8") })
      res.on("end", finish); res.on("error", finish)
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

function postJson(port: number, path: string, token: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  const raw = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port, path, method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(raw)), ...headers },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(raw)
  })
}

async function decideBoard() {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const cfg = join(project.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nremote:\n  allow_http_decisions: true\n")
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const { task } = approvedSpecAndTask({ board, dir: project.dir, logPath: project.log, reopen: () => board })
  board.claim("builder", A, task.id)
  board.block(A.session, task.id, "question", "One?", "technical")
  const ref1 = board.events.at(-1)!.seq
  board.block(A.session, task.id, "question", "Two?", "technical")
  const ref2 = board.events.at(-1)!.seq
  const stateDir = mkdtempSync(join(tmpdir(), "ob-ans-"))
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry() })
  const dev = addDevice(project.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir })
  return { project, board, task, ref1, ref2, stateDir, web, dev }
}

test("a decide answer without ref is rejected and a stale ref does not answer the next question", async () => {
  const web = await decideBoard()
  try {
    const missing = await postJson(web.web.port, "/api/action", web.dev.token, { action: "answer", id: web.task.id, text: "SQLite." })
    assert.equal(missing.status, 400)
    assert.equal(missing.headers["cache-control"], "no-store")
    assert.deepEqual(JSON.parse(missing.body), { error: "invalid", field: "ref" })
    const first = await postJson(web.web.port, "/api/action", web.dev.token, { action: "answer", id: web.task.id, text: "SQLite.", ref: web.ref1 })
    assert.equal(first.status, 202, first.body)
    await drainInbox(web.board, join(web.project.dir, ".board"))
    assert.deepEqual(openQuestions(web.board.events, web.task.id).map((item) => item.ref), [web.ref2])
    const retry = await postJson(web.web.port, "/api/action", web.dev.token, { action: "answer", id: web.task.id, text: "Postgres.", ref: web.ref1 })
    assert.equal(retry.status, 202, retry.body)
    await drainInbox(web.board, join(web.project.dir, ".board"))
    const open = openQuestions(web.board.events, web.task.id)
    assert.deepEqual(open.map((item) => item.ref), [web.ref2])
    assert.equal(open.some((item) => item.question === "Two?" && item.state === "open"), true)
  } finally {
    await web.web.close()
    web.board.close()
    rmSync(web.stateDir, { recursive: true, force: true })
  }
})

test("an inbox lock answers 503 busy and the same clickId queues after release", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const stateDir = mkdtempSync(join(tmpdir(), "ob-busy-"))
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry() })
  const lock = acquireLock(join(project.dir, ".board", "inbox"))
  const body = { action: "file", kind: "task", title: "Busy retry", domain: "engineering", clickId: "click-busy-1" }
  const origin = { Origin: `http://127.0.0.1:${web.port}` }
  try {
    const busy = await postJson(web.port, "/api/action", web.token, body, origin)
    assert.equal(busy.status, 503)
    assert.equal(busy.headers["cache-control"], "no-store")
    assert.equal(busy.headers["retry-after"], "1")
    assert.deepEqual(JSON.parse(busy.body), { error: "busy" })
    lock.release()
    const again = await postJson(web.port, "/api/action", web.token, body, origin)
    assert.equal(again.status, 202, again.body)
  } finally {
    lock.release()
    await web.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test("revoking a paused device stream destroys it before later events", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const stateDir = mkdtempSync(join(tmpdir(), "ob-bp-"))
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry(), pingMs: 60_000 })
  const dev = addDevice(project.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir })
  try {
    const closed = new Promise<string>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: web.port, path: "/api/stream", headers: { Authorization: `Bearer ${dev.token}` } }, (res) => {
        res.pause()
        let buf = ""
        res.on("data", (chunk: Buffer) => { buf += chunk.toString("utf8") })
        res.on("end", () => resolve(buf))
        res.on("error", () => resolve(buf))
      })
      req.on("error", (err) => { if ((err as NodeJS.ErrnoException).code === "ECONNRESET") resolve(""); else reject(err) })
      req.end()
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal((await postJson(web.port, "/api/devices/self/revoke", dev.token, {})).status, 200)
    const dir = join(project.dir, ".board", "state", "sessions")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "ses_late.ndjson"), JSON.stringify({ ts: "2026-06-03T00:00:04.000Z", id: "r", type: "reasoning", add: "AFTER-REVOKE-SECRET" }) + "\n")
    const text = await Promise.race([closed, new Promise<string>((_, reject) => setTimeout(() => reject(new Error("paused sse stayed open")), 2000))])
    assert.equal(text.includes("AFTER-REVOKE-SECRET"), false)
  } finally {
    await web.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test("a live socket bind lock is not stolen when its mtime is old", async () => {
  const home = ownDir("ob-live-lock-")
  const path = join(home.dir, "web.sock")
  const lock = `${path}.lock`
  writeFileSync(lock, `${process.pid}\nkeep\n`, { mode: 0o600 })
  const old = new Date(Date.now() - 60_000)
  utimesSync(lock, old, old)
  try {
    await assert.rejects(() => withSocketBindLock(path, async () => "stolen"), (err: NodeJS.ErrnoException) => err.code === "EEXIST")
    assert.equal(readFileSync(lock, "utf8").startsWith(`${process.pid}\n`), true)
  } finally { rmSync(home.dir, { recursive: true, force: true }) }
})

test("a live device SSE log event masks reasoning and output", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const cfg = join(project.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nobservability:\n  show: [sessions, tools, flow, config, text, reasoning, output]\n")
  const stateDir = mkdtempSync(join(tmpdir(), "ob-log-"))
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry() })
  const dev = addDevice(project.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir })
  const dir = join(project.dir, ".board", "state", "sessions")
  mkdirSync(dir, { recursive: true })
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: web.port, path: "/api/stream", headers: { Authorization: `Bearer ${dev.token}` } }, (res) => {
        let buf = ""
        res.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8")
          if (buf.includes("event: log")) { req.destroy(); resolve(buf) }
        })
      })
      req.on("error", (err) => { if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") reject(err) })
      req.end()
      setTimeout(() => {
        writeFileSync(join(dir, "ses_mask.ndjson"), [
          JSON.stringify({ ts: "2026-06-03T00:00:02.000Z", id: "r", type: "reasoning", start: true, add: "secret thought" }),
          JSON.stringify({ ts: "2026-06-03T00:00:03.000Z", id: "t", type: "tool", tool: "bash", status: "completed", target: "npm test", output: "hidden-output" }),
          "",
        ].join("\n"))
      }, 80)
      setTimeout(() => reject(new Error("sse log did not arrive")), 4000)
    })
    assert.match(text, /event: log/)
    assert.equal(text.includes("secret thought"), false)
    assert.equal(text.includes("hidden-output"), false)
    assert.match(text, /"type":"reasoning"/)
    assert.match(text, /npm test/)
  } finally {
    await web.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test("bindWebListener and startWeb refuse a socket parent an active shell lease does not cover", async () => {
  const registryParent = shellLeaseRegistry()
  const state = ownDir("ob-lease-state-")
  const sock = ownDir("ob-lease-sock-")
  const release = recordActiveShell([state.dir], [state.dir], registryParent)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const socketPath = join(sock.dir, "web.sock")
  try {
    const server = createServer()
    await assert.rejects(() => bindWebListener(server, { port: 0, host: "127.0.0.1", socketPath, registryParent }), /shell lease/)
    server.close()
    await assert.rejects(() => startWeb({
      root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir: state.dir, socketPath, registryParent,
    }), /shell lease/)
    assert.equal(existsSync(socketPath), false)
  } finally {
    release()
    rmSync(state.dir, { recursive: true, force: true })
    rmSync(sock.dir, { recursive: true, force: true })
  }
})

test("restart acquires a bind lock left with a stale lock, recover file, and take slot", async () => {
  const home = ownDir("ob-recover-")
  const path = join(home.dir, "web.sock")
  const lock = `${path}.lock`
  writeFileSync(lock, "999999999\nstale\n", { mode: 0o600 })
  writeFileSync(`${lock}.recover`, "999999999\nstale-recover\n", { mode: 0o600 })
  const st = lstatSync(lock)
  writeFileSync(`${lock}.take-${st.dev}-${st.ino}`, "999999999\nstale-take\n", { mode: 0o600 })
  try {
    assert.equal(await withSocketBindLock(path, async () => "recovered"), "recovered")
    assert.equal(existsSync(lock), false)
  } finally { rmSync(home.dir, { recursive: true, force: true }) }
})

test("IPv4-mapped IPv6 loopback is rejected and a mapped non-loopback host can decide", async () => {
  const loop = "[::ffff:127.0.0.1]"
  const loopHex = "[::ffff:7f00:1]"
  const pub = "[::ffff:10.0.0.1]"
  assert.equal(isLoopbackAuthority(loop), true)
  assert.equal(isLoopbackAuthority(loopHex), true)
  assert.equal(isLoopbackAuthority(pub), false)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const cfg = join(project.dir, ".board", "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + `\nremote:\n  hosts: ["${pub}", "${loop}", "${loopHex}"]\n`)
  const stateDir = mkdtempSync(join(tmpdir(), "ob-map-"))
  chmodSync(stateDir, 0o700)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, proxyToken: "map-secret", registryParent: shellLeaseRegistry() })
  const dev = addDevice(project.dir, { name: "Phone", platform: "ios", access: "decide" }, { stateDir })
  const proof = (host: string, forwarded: string) => ({ Host: host, "X-Forwarded-Host": forwarded, "X-Forwarded-Proto": "https", "X-Forwarded-For": "100.64.0.2", "X-Openboard-Proxy-Token": "map-secret", Forwarded: `host="${forwarded}";proto=https` })
  const caps = (headers: Record<string, string>) => new Promise<{ decide?: boolean }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: web.port, path: "/api/instance", headers: { Authorization: `Bearer ${dev.token}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => resolve((JSON.parse(Buffer.concat(chunks).toString("utf8")) as { capabilities?: { decide?: boolean } }).capabilities ?? {}))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    assert.equal((await caps(proof(loop, pub))).decide, false)
    assert.equal((await caps(proof(loopHex, pub))).decide, false)
    assert.equal((await caps(proof(pub, loop))).decide, false)
    assert.equal((await caps(proof(pub, loopHex))).decide, false)
    assert.equal((await caps(proof(pub, pub))).decide, true)
    assert.equal((await caps(proof("[::ffff:a00:1]", "[::ffff:a00:1]"))).decide, true)
  } finally {
    await web.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})
