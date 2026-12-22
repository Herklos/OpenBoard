import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { test } from "node:test"
import { previewPath } from "../../src/attachments/preview.ts"
import { putBytes, putStream } from "../../src/attachments/store.ts"
import { loadConfig } from "../../src/config.ts"
import { startUpLog } from "../../src/up-log.ts"
import { watchConfig } from "../../src/config-watch.ts"
import { Board } from "../../src/store.ts"
import { loadRemoteHosts, parseRemote } from "../../src/web/remote/config.ts"
import { isAllowedRequest, isLocalRequest } from "../../src/web/remote/host.ts"
import { isTrustedAncestorUid, loadInstanceIdentity, resolveInstanceStateDir } from "../../src/web/remote/instance.ts"
import {  built, ROOT, tmpProject , shellLeaseRegistry } from "../helpers.ts"

built()
const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())

const VERSION = "0.12.6-s1"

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

const closedWithin = (stream: { closed: Promise<boolean> }, ms: number) => Promise.race([stream.closed.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))])

async function serve(root: string, warn?: (line: string) => void) {
  const stateDir = mkdtempSync(join(TMP, "openboard-state-"))
  try {
    const web = await startWeb({ root, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, warn, registryParent: shellLeaseRegistry() })
    return { stateDir, ...web, async close() { try { await web.close() } finally { rmSync(stateDir, { recursive: true, force: true }) } } }
  } catch (error) {
    rmSync(stateDir, { recursive: true, force: true })
    throw error
  }
}

test("127/8 and v4-mapped 127/8 sockets are local", () => {
  const headers = { host: "localhost:4000" }
  for (const address of ["127.0.0.2", "::ffff:127.0.0.2"]) {
    assert.equal(isLocalRequest(headers, 4000, "127.0.0.1", address), true)
    assert.equal(isAllowedRequest(headers, 4000, "127.0.0.1", [], address), true)
  }
  for (const address of ["128.0.0.1", "::ffff:10.0.0.1"]) {
    assert.equal(isLocalRequest(headers, 4000, "127.0.0.1", address), false)
    assert.equal(isAllowedRequest(headers, 4000, "127.0.0.1", [], address), false)
  }
})

test("parseRemote rejects an empty-string key", () => {
  assert.throws(() => parseRemote({ "": [] }), /remote\./)
})

test("an empty remote key fails closed", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  writeFileSync(cfg, `${base}remote:\n  "": []\n`)
  const web = await serve(p.dir)
  try {
    assert.equal(web.write, false)
    const origin = `http://127.0.0.1:${web.port}`
    const denied = await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))
    assert.equal(denied.status, 403)
  } finally { await web.close() }
})

test("invalid remote.hosts still starts read-only and recovers", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const kept = base.replace("lease_minutes: 40", "lease_minutes: 25")
  writeFileSync(cfg, `${kept}remote:\n  hosts:\n    - 15\n`)
  const warnings: string[] = []
  const web = await serve(p.dir, (line) => warnings.push(line))
  try {
    assert.equal(web.write, false)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? "", /remote\.hosts/)
    const snap = await call(web.port, "/api/snapshot", auth(web.token))
    assert.equal(snap.status, 200)
    const body = JSON.parse(snap.body) as { write: boolean }
    assert.equal(body.write, false)
    assert.match(snap.body, /engineering/)
    const instance = JSON.parse((await call(web.port, "/api/instance", auth(web.token))).body) as { capabilities: { write: boolean } }
    assert.equal(instance.capabilities.write, false)
    const origin = `http://127.0.0.1:${web.port}`
    assert.equal((await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))).status, 403)
    assert.equal((await call(web.port, "/api/models", auth(web.token))).status, 200)
    assert.equal((await call(web.port, "/api/snapshot", { ...auth(web.token), host: "evil.ts.net" })).status, 403)
    assert.equal((await call(web.port, "/api/instance", { ...auth(web.token), host: "evil.ts.net" })).status, 403)
    writeFileSync(cfg, kept)
    assert.equal((await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))).status, 202)
    assert.equal(warnings.length, 1)
  } finally { await web.close() }
})

test("a symlinked config.yaml revokes an open SSE stream when its target drops the host", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const cfg = join(board, "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const outside = mkdtempSync(join(TMP, "openboard-ext-"))
  const target = join(outside, "config.yaml")
  writeFileSync(target, `${base}remote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
  unlinkSync(cfg)
  symlinkSync(target, cfg)
  const web = await serve(p.dir)
  const streams: Array<{ close: () => void }> = []
  try {
    const remote = { ...auth(web.token), host: "mac.tail.ts.net" }
    const stream = await openStream(web.port, remote)
    streams.push(stream)
    await untilIncludes(stream, "event: hello")
    await new Promise((resolve) => setTimeout(resolve, 500))
    const before = stream.text()
    writeFileSync(target, base)
    assert.equal(await closedWithin(stream, 1500), true)
    assert.equal(stream.text(), before)
    const noted = Board.open(join(board, "log/events.ndjson"), loadConfig(board))
    noted.file({ kind: "task", title: "After revoke" }, "owner")
    noted.close()
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(stream.text().includes("event: changed"), false)
    assert.equal(stream.text().includes("After revoke"), false)
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
    rmSync(outside, { recursive: true, force: true })
  }
})

test("a dangling config.yaml symlink keeps writes disabled and drops remote hosts until the target returns", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const cfg = join(board, "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const outside = mkdtempSync(join(TMP, "openboard-ext-"))
  const target = join(outside, "config.yaml")
  const remote = `${base}remote:\n  hosts:\n    - "mac.tail.ts.net"\n`
  writeFileSync(target, remote)
  unlinkSync(cfg)
  symlinkSync(target, cfg)
  const web = await serve(p.dir)
  try {
    const origin = `http://127.0.0.1:${web.port}`
    const mac = { ...auth(web.token), host: "mac.tail.ts.net" }
    assert.equal((await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))).status, 403)
    assert.equal((await call(web.port, "/api/snapshot", mac)).status, 200)
    unlinkSync(target)
    assert.equal((await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))).status, 403)
    assert.equal((await call(web.port, "/api/snapshot", mac)).status, 403)
    writeFileSync(target, remote)
    assert.equal((await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))).status, 403)
    assert.equal((await call(web.port, "/api/snapshot", mac)).status, 200)
  } finally {
    await web.close()
    rmSync(outside, { recursive: true, force: true })
  }
})

test("a paused opener still applies a config reload before it finishes", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const stateDir = mkdtempSync(join(TMP, "openboard-state-"))
  let release: () => void = () => {}
  let status = 0
  const gate = new Promise<void>((resolve) => { release = resolve })
  const pending = startWeb({
    root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, open: true,
    opener: async (url) => {
      try {
        const parsed = new URL(url)
        const port = Number(parsed.port)
        const token = parsed.hash.slice(3)
        writeFileSync(cfg, `${base}remote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
        const origin = `http://127.0.0.1:${port}`
        status = (await post(port, "/api/chat", { ...auth(token), origin }, JSON.stringify({ text: "hello" }))).status
      } finally { release() }
    },
    registryParent: shellLeaseRegistry(),
  })
  try {
    const web = await pending
    assert.equal(status, 403)
    await web.close()
  } finally { rmSync(stateDir, { recursive: true, force: true }) }
  await gate
})

test("preview conversion does not publish dest when allowWrite flips false", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const heif = Buffer.alloc(16)
  heif.write("ftyp", 4, "ascii")
  heif.write("heic", 8, "ascii")
  const blob = putBytes(board, heif)
  const dest = join(board, "cache", "previews", `${blob.sha256}.jpg`)
  const script = join(p.dir, "convert.mjs")
  writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], Buffer.from([0xff,0xd8,0xff,0]));\n`)
  let allow = true
  const path = await previewPath(board, blob.sha256, [{ bin: process.execPath, args: (_blob: string, out: string) => { allow = false; return [script, out] } }], { allowWrite: () => allow })
  assert.equal(path, undefined)
  assert.equal(existsSync(dest), false)
})

test("putStream stops writing further chunks when allowCommit flips false", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  let allow = true
  const input = new Readable({ read() {} })
  const pending = putStream(board, input, 20, () => allow).then(() => { throw new Error("committed") }, (error: Error) => error)
  input.push(Buffer.from("abcdefghij"))
  await new Promise((resolve) => setImmediate(resolve))
  allow = false
  input.push(Buffer.from("XXXXXXXXXX"))
  await new Promise((resolve) => setImmediate(resolve))
  const tmp = join(board, "attachments", ".tmp")
  assert.equal(input.destroyed, false)
  input.push(Buffer.from("YYYYYYYYYY"))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(input.destroyed, false)
  assert.deepEqual(existsSync(tmp) ? readdirSync(tmp) : [], [])
  assert.match((await pending).message, /Read-only/)
  assert.deepEqual(readdirSync(join(board, "attachments")).filter((name) => !name.startsWith(".")), [])
})

test("loadRemoteHosts returns undefined when config.yaml cannot be stat'd", () => {
  const root = mkdtempSync(join(TMP, "openboard-eacces-"))
  const board = join(root, "board")
  mkdirSync(board)
  writeFileSync(join(board, "config.yaml"), "remote:\n  hosts: []\n")
  chmodSync(board, 0o000)
  try { assert.equal(loadRemoteHosts(board), undefined) } finally {
    chmodSync(board, 0o700)
    rmSync(root, { recursive: true, force: true })
  }
})

test("a proxy-rewritten loopback Host is rejected without an allowlisted authority", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const web = await serve(p.dir)
  const streams: Array<{ close: () => void }> = []
  try {
    const loop = `127.0.0.1:${web.port}`
    const proxied = { ...auth(web.token), host: loop, "x-forwarded-for": "100.64.0.2" }
    assert.equal((await call(web.port, "/api/snapshot", proxied)).status, 403)
    writeFileSync(cfg, `${base}remote:\n  hosts:\n    - "mac.tail.ts.net"\n`)
    assert.equal((await call(web.port, "/api/snapshot", proxied)).status, 403)
    const stream = await openStream(web.port, { ...auth(web.token), host: loop, "x-forwarded-host": "mac.tail.ts.net" })
    streams.push(stream)
    await untilIncludes(stream, "event: hello")
    writeFileSync(cfg, base)
    assert.equal(await closedWithin(stream, 1500), true)
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
  }
})

test("openboard up --no-opencode with invalid remote.hosts starts read-only", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, `${readFileSync(cfg, "utf8")}remote:\n  hosts:\n    - 15\n`)
  let out = ""
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "up", "--port", "0", "--no-opencode"], { cwd: p.dir, env: process.env, stdio: ["ignore", "pipe", "pipe"] })
  child.stdout?.on("data", (chunk) => { out += chunk })
  child.stderr?.on("data", (chunk) => { out += chunk })
  try {
    const deadline = Date.now() + 8_000
    while (!/web: http/.test(out) && child.exitCode === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30))
    assert.match(out, /web: http/)
    assert.equal(child.exitCode, null)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
      await new Promise((resolve) => child.once("exit", resolve))
    }
  }
})

test("a loopback SSE client hears write false when remote.hosts breaks and write true when it is restored", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  const base = readFileSync(cfg, "utf8")
  const web = await serve(p.dir)
  const streams: Array<{ close: () => void; text: () => string }> = []
  const lastWrite = (text: string) => [...text.matchAll(/"write":(true|false)/g)].at(-1)?.[1]
  try {
    const stream = await openStream(web.port, auth(web.token))
    streams.push(stream)
    await untilIncludes(stream, "event: hello")
    assert.equal(lastWrite(stream.text()), "true")
    writeFileSync(cfg, `${base}remote:\n  hosts:\n    - 15\n`)
    assert.equal((await call(web.port, "/api/snapshot", auth(web.token))).status, 200)
    const broke = Date.now() + 2_000
    while (lastWrite(stream.text()) !== "false" && Date.now() < broke) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(lastWrite(stream.text()), "false")
    writeFileSync(cfg, base)
    assert.equal((await call(web.port, "/api/snapshot", auth(web.token))).status, 200)
    const back = Date.now() + 2_000
    while (lastWrite(stream.text()) !== "true" && Date.now() < back) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(lastWrite(stream.text()), "true")
  } finally {
    for (const stream of streams) stream.close()
    await web.close()
  }
})

test("a missing config.yaml and a dangling symlink are different stamps", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  unlinkSync(cfg)
  const web = await serve(p.dir)
  try {
    const origin = `http://127.0.0.1:${web.port}`
    assert.equal((await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))).status, 202)
    symlinkSync(join(p.dir, ".board", "missing-target.yaml"), cfg)
    assert.equal((await post(web.port, "/api/chat", { ...auth(web.token), origin }, JSON.stringify({ text: "hello" }))).status, 403)
  } finally { await web.close() }
})

test("an explicit LAN bind is allowed directly and through a proxy when remote.hosts names it", () => {
  const bound = 4000
  const lan = "192.168.1.50"
  const host = `${lan}:${bound}`
  const direct = (bindHost: string, remoteHosts: string[]) => isAllowedRequest({ host }, bound, bindHost, remoteHosts, "192.168.1.20")
  const proxied = (bindHost: string, remoteHosts: string[]) => isAllowedRequest({ host, "x-forwarded-for": "203.0.113.8" }, bound, bindHost, remoteHosts, "203.0.113.8")
  for (const remoteHosts of [[lan], [host]]) {
    assert.equal(direct(lan, remoteHosts), true)
    assert.equal(proxied(lan, remoteHosts), true)
  }
  assert.equal(direct("0.0.0.0", [lan]), true)
  assert.equal(proxied("0.0.0.0", [lan]), true)
  assert.equal(proxied(lan, []), false)
})

test("plugin setup and watchConfig ignore a malformed remote.hosts list", async () => {
  const { default: plugin } = await import("../../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const cfg = join(board, "config.yaml")
  const base = readFileSync(cfg, "utf8").replace("enabled: true", "enabled: false")
  writeFileSync(cfg, `${base}remote:\n  hosts:\n    - 15\n`)
  let failed = false
  let hosts: string[] | undefined
  const watcher = watchConfig(board, loadConfig(board, { onRemoteError: () => {} }), {
    ignoreRemoteError: true,
    debounceMs: 20,
    onConfig(next) { hosts = next.remote.hosts },
    onFailed() { failed = true },
  })
  const ctx = {
    location: { directory: p.dir },
    tool: { transform: (f: Function) => f({ add() {} }), hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) }, shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: { list: async () => [], create: async () => ({ id: "s" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f" }), cancel: async () => {} } },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: {} }) },
  }
  const close = await plugin.setup(ctx)
  try {
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(failed, false)
    assert.deepEqual(hosts ?? [], [])
    assert.equal(typeof close, "function")
  } finally {
    watcher.close()
    await close?.()
  }
})

test("openboard up with a fake opencode stays up and read-only when remote.hosts is malformed", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfg, `${readFileSync(cfg, "utf8")}remote:\n  hosts:\n    - 15\n`)
  const script = join(p.dir, "fake-opencode.ts")
  writeFileSync(script, `import { mkdirSync } from "node:fs";\nimport { join } from "node:path";\nimport { acquireLock } from ${JSON.stringify(join(ROOT, "src/lock.ts"))};\nif (process.argv[2] !== "serve") process.exit(1);\nconst logDir = join(process.cwd(), ".board/log");\nmkdirSync(logDir, { recursive: true });\nconst lock = acquireLock(logDir);\nprocess.on("SIGTERM", () => { lock.release(); process.exit(0); });\nsetInterval(() => {}, 1e9);\n`)
  const bin = join(p.dir, "fake-opencode")
  writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
  chmodSync(bin, 0o755)
  let out = ""
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "up", "--port", "0"], { cwd: p.dir, env: { ...process.env, OPENBOARD_OPENCODE_BIN: bin, OPENBOARD_UP_TIMEOUT_MS: "10000" }, stdio: ["ignore", "pipe", "pipe"] })
  child.stdout?.on("data", (chunk) => { out += chunk })
  child.stderr?.on("data", (chunk) => { out += chunk })
  try {
    const deadline = Date.now() + 12_000
    while (!/web: http/.test(out) && child.exitCode === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30))
    const found = /web: http:\/\/127\.0\.0\.1:(\d+)\/#t=(\S+)/.exec(out)
    assert.ok(found, out)
    assert.equal(child.exitCode, null)
    const port = Number(found[1])
    const denied = await post(port, "/api/chat", { ...auth(found[2]!), origin: `http://127.0.0.1:${port}` }, JSON.stringify({ text: "hello" }))
    assert.equal(denied.status, 403)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
      await new Promise((resolve) => child.once("exit", resolve))
    }
  }
})

test("isTrustedAncestorUid accepts root, overflow, and the caller", () => {
  assert.equal(isTrustedAncestorUid(0, 1000), true)
  assert.equal(isTrustedAncestorUid(65534, 1000, 0), false)
  assert.equal(isTrustedAncestorUid(65534, 1000, 65534), true)
  assert.equal(isTrustedAncestorUid(1000, 1000), true)
  assert.equal(isTrustedAncestorUid(12345, 1000), false)
})

test("a stateDir inside a linked worktree is refused", () => {
  const base = mkdtempSync(join(TMP, "openboard-wt-"))
  const main = join(base, "main")
  const wt = join(base, "wt")
  mkdirSync(main, { mode: 0o700 })
  const git = (args: string[]) => spawnSync("git", args, { cwd: main, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
  assert.equal(git(["init", "-q"]).status, 0)
  assert.equal(git(["commit", "--allow-empty", "-qm", "init"]).status, 0)
  assert.equal(git(["worktree", "add", "-q", wt, "HEAD"]).status, 0)
  chmodSync(main, 0o700)
  chmodSync(wt, 0o700)
  assert.throws(() => resolveInstanceStateDir(main, { stateDir: join(wt, "state") }), /linked worktree/)
  assert.throws(() => resolveInstanceStateDir(wt, { stateDir: join(main, "state") }))
  assert.throws(() => resolveInstanceStateDir(wt, { stateDir: join(main, ".board", "state") }))
})

test("an advertised wildcard bind is allowed directly and never treated as local", () => {
  assert.equal(isAllowedRequest({ host: "0.0.0.0:4000" }, 4000, "0.0.0.0", []), true)
  assert.equal(isAllowedRequest({ host: "0.0.0.0:4000", "x-forwarded-for": "203.0.113.8" }, 4000, "0.0.0.0", []), false)
  assert.equal(isLocalRequest({ host: "0.0.0.0:4000" }, 4000, "0.0.0.0"), false)
})

test("ensurePrivateDir rejects a world-writable or symlink intermediate before creating a child", () => {
  const root = mkdtempSync(join(TMP, "openboard-root-"))
  const outside = mkdtempSync(join(TMP, "openboard-mid-"))
  chmodSync(outside, 0o700)
  const wide = join(outside, "wide")
  mkdirSync(wide, { mode: 0o700 })
  chmodSync(wide, 0o777)
  assert.throws(() => loadInstanceIdentity(root, { stateDir: join(wide, "state") }))
  assert.deepEqual(readdirSync(wide), [])
  const target = join(outside, "target")
  mkdirSync(target, { mode: 0o700 })
  const link = join(outside, "link")
  symlinkSync(target, link)
  assert.throws(() => loadInstanceIdentity(root, { stateDir: join(link, "state") }))
  assert.deepEqual(readdirSync(target), [])
  assert.equal(lstatSync(link).isSymbolicLink(), true)
})

test("preview conversion writes nothing under .board when allowWrite flips false", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const heif = Buffer.alloc(16)
  heif.write("ftyp", 4, "ascii")
  heif.write("heic", 8, "ascii")
  const blob = putBytes(board, heif)
  const script = join(p.dir, "convert-deny.mjs")
  writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], Buffer.from([0xff,0xd8,0xff,0]));\n`)
  let allow = true
  const path = await previewPath(board, blob.sha256, [{ bin: process.execPath, args: (_blob: string, out: string) => { allow = false; return [script, out] } }], { allowWrite: () => allow })
  assert.equal(path, undefined)
  assert.equal(existsSync(join(board, "cache")), false)
  assert.equal(existsSync(join(board, "cache", "previews")), false)
})

test("up log writes observability.log_file when remote.hosts is malformed", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const base = readFileSync(join(board, "config.yaml"), "utf8")
  const cfg = (file: string) => `${base}observability:\n  log_file: ${file}\nremote:\n  hosts:\n    - 15\n`
  writeFileSync(join(board, "config.yaml"), cfg("logs/up.ndjson"))
  const logPath = join(p.dir, "events.ndjson")
  writeFileSync(logPath, "")
  const ts = "2026-12-21T12:00:00.000Z"
  const log = startUpLog({ root: p.dir, logPath, level: "normal", pinned: true, out: () => {}, now: () => new Date(ts) })
  const ev = (id: string) => JSON.stringify({ ts, type: "filed", data: { id, kind: "task", title: id } }) + "\n"
  const waitFile = async (file: string, id: string) => {
    const deadline = Date.now() + 2_000
    while ((!existsSync(file) || !readFileSync(file, "utf8").includes(id)) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30))
    assert.match(readFileSync(file, "utf8"), new RegExp(id))
  }
  try {
    appendFileSync(logPath, ev("T-1"))
    await waitFile(join(p.dir, "logs/up.ndjson"), "T-1")
    writeFileSync(join(board, "config.yaml"), cfg("logs/next.ndjson"))
    await new Promise((resolve) => setTimeout(resolve, 120))
    appendFileSync(logPath, ev("T-2"))
    await waitFile(join(p.dir, "logs/next.ndjson"), "T-2")
  } finally { log.stop() }
})
