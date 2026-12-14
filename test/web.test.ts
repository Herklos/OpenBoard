import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import http from "node:http"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { ChatStore } from "../src/chat.ts"
import { EventLog } from "../src/events.ts"
import { deposit, drainInbox } from "../src/inbox.ts"
import { startUpLog } from "../src/up-log.ts"
import { acquireLock } from "../src/lock.ts"
import { Board } from "../src/store.ts"
import { viewsFromBoard } from "../src/views.ts"
import { renderActivity } from "../src/web/activity-screen.ts"
import { esc, renderApp, renderBoard, renderFailures, renderNeeds, renderRecord, renderRelease, renderRoadmap, SCREENS } from "../src/web/render.ts"
import { A, approvedSpecAndTask, built, tmp, tmpBoard, tmpProject, ROOT } from "./helpers.ts"

built()
const { startWeb } = await import("../src/web/server.ts")

// Ceiling only: polls wait for a server event; the deadline is not the normal duration.
const STATE_CEILING_MS = 30_000

async function waitForChange(read: () => string, seq: number) {
  const started = Date.now()
  let text = read()
  const changed = new RegExp(`event: changed\\ndata: [^\\n]*"seq":${seq}[,}][^\\n]*\\n\\n`)
  while (!changed.test(text) && Date.now() - started < STATE_CEILING_MS) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    text = read()
  }
  assert.match(text, changed)
  return text
}

test("stream polling waits for the expected sequence", async () => {
  const first = 'event: changed\ndata: {"seq":1}\n\n'
  const second = 'event: changed\ndata: {"seq":2}\n\n'
  let reads = 0
  assert.match(await waitForChange(() => reads++ ? first + second : first, 2), /"seq":2/)
})

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string }

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}

async function project() {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  return { dir: p.dir, ...web }
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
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

function noLeak(body: string) {
  assert.doesNotMatch(body, /\/Users\/|\/private\/|\.board|events\.ndjson|at \S+ \(|node:/)
}

test("web refuses a missing token, a bad token, a query token, a foreign host, other methods and path escape", async () => {
  const web = await project()
  try {
    const secret = "sk-test-secret"
    const open = await call(web.port, "GET", "/api/snapshot")
    assert.equal(open.status, 401)
    assert.equal(open.body, "")
    for (const path of ["/api/view/needs", "/api/record/T-1", "/api/stream"]) {
      const res = await call(web.port, "GET", path)
      assert.equal(res.status, 401, path)
      assert.equal(res.body, "")
    }
    const queryPage = await call(web.port, "GET", "/?token=x")
    assert.equal(queryPage.status, 401)
    assert.equal(queryPage.body, "")
    const queryT = await call(web.port, "GET", "/?t=x")
    assert.equal(queryT.status, 401)
    assert.equal(queryT.body, "")
    for (const path of ["/", "/app.js", "/app.css", "/theme.js", "/manifest.webmanifest"]) {
      const res = await call(web.port, "GET", path)
      assert.equal(res.status, 200, path)
      assert.equal(res.headers["cache-control"], "no-store")
      assert.equal(res.headers["x-content-type-options"], "nosniff")
      assert.equal(res.headers["referrer-policy"], "no-referrer")
      assert.equal(res.headers["content-security-policy"], "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'")
      assert.equal(res.headers["access-control-allow-origin"], undefined)
      assert.equal(res.body.includes(web.token), false)
      assert.doesNotMatch(res.body, /Visible task|events\.ndjson|"seq"/)
    }
    const favicon = await call(web.port, "GET", "/favicon.ico")
    assert.equal(favicon.status, 204)
    assert.equal(favicon.body, "")
    const faviconAuth = await call(web.port, "GET", "/favicon.ico", auth("nope"))
    assert.equal(faviconAuth.status, 204)
    for (const path of ["/../x", "/%2e%2e/x"]) {
      const res = await call(web.port, "GET", path)
      assert.equal(res.status, 404, path)
      noLeak(res.body)
    }
    const foreignPage = await call(web.port, "GET", "/", { host: "evil.example" })
    assert.equal(foreignPage.status, 403)
    const bad = await call(web.port, "GET", "/api/snapshot", auth("nope"))
    assert.equal(bad.status, 401)
    assert.equal(bad.body, "")
    const query = await call(web.port, "GET", `/api/snapshot?token=${web.token}`, auth(web.token))
    assert.equal(query.status, 401)
    const queryShort = await call(web.port, "GET", `/api/snapshot?t=${web.token}`, auth(web.token))
    assert.equal(queryShort.status, 401)
    const host = await call(web.port, "GET", "/api/snapshot", { ...auth(web.token), host: "evil.example" })
    assert.equal(host.status, 403)
    for (const method of ["POST", "PUT", "DELETE"]) {
      const res = await call(web.port, method, "/api/snapshot", auth(web.token))
      assert.equal(res.status, 405, method)
      noLeak(res.body)
    }
    for (const path of ["/../etc/passwd", "/%2e%2e/%2e%2e/etc/passwd", "/nope"]) {
      const res = await call(web.port, "GET", path, auth(web.token))
      assert.equal(res.status, 404, path)
      noLeak(res.body)
      assert.doesNotMatch(res.body, new RegExp(secret))
    }
    const page = await call(web.port, "GET", "/", auth(web.token))
    assert.equal(page.status, 200)
    assert.equal(page.headers["access-control-allow-origin"], undefined)
    assert.equal(page.headers["cache-control"], "no-store")
    assert.equal(page.headers["x-content-type-options"], "nosniff")
    assert.match(String(page.headers["content-security-policy"]), /default-src 'self'/)
    assert.equal(page.headers["referrer-policy"], "no-referrer")
    const denied = await call(web.port, "GET", "/api/snapshot")
    assert.equal(denied.headers["cache-control"], "no-store")
    assert.equal(denied.headers["x-content-type-options"], "nosniff")
    const fat = await call(web.port, "GET", "/api/snapshot", { ...auth(web.token), "content-length": "4" }, "nope")
    assert.equal(fat.status, 413)
    const chunked = await call(web.port, "GET", "/api/snapshot", { ...auth(web.token), "transfer-encoding": "chunked" })
    assert.equal(chunked.status, 413)
    const head = await call(web.port, "HEAD", "/", auth(web.token))
    assert.equal(head.status, 200)
    assert.equal(head.body, "")
    assert.match(String(head.headers["content-type"]), /text\/html/)
    assert.ok(Number(head.headers["content-length"]) > 0)
    const long = await call(web.port, "GET", `/${"a".repeat(3000)}`, auth(web.token))
    assert.equal(long.status, 414)
    for (const sample of [open, bad, host, fat, chunked, long, head]) {
      assert.equal(sample.headers["cache-control"], "no-store")
      assert.equal(sample.headers["x-content-type-options"], "nosniff")
      assert.equal(sample.headers["referrer-policy"], "no-referrer")
      assert.equal(sample.headers["content-security-policy"], "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'")
      assert.equal(sample.headers["access-control-allow-origin"], undefined)
    }
    const manifest = await call(web.port, "GET", "/manifest.webmanifest", auth(web.token))
    assert.equal(manifest.status, 200)
    assert.doesNotMatch(manifest.body, /serviceWorker|service-worker/)
    assert.doesNotMatch(JSON.stringify(denied.headers) + denied.body + page.body, /OPENCODE|sk-/)
  } finally { await web.close() }
})

test("a non-loopback host is refused unless --allow-lan, which warns about cleartext", async () => {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  await assert.rejects(() => startWeb({ root: p.dir, host: "192.0.2.1", port: 0 }), /without --allow-lan/)
  const warnings: string[] = []
  await assert.rejects(() => startWeb({ root: p.dir, host: "192.0.2.1", port: 0, allowLan: true, warn: (line) => warnings.push(line) }), /EADDRNOTAVAIL|EADDRINUSE/)
  assert.match(warnings.join("\n"), /cleartext/)
  assert.match(warnings.join("\n"), /tunnel/)
  assert.match(warnings.join("\n"), /Tailscale/)
  assert.doesNotMatch(warnings.join("\n"), /#t=/)
})

test("the 21st stream is 429 and a full session writes nothing and takes no lock", async () => {
  const web = await project()
  const before = tree(web.dir)
  const streams: http.ClientRequest[] = []
  try {
    const opened = await Promise.all(Array.from({ length: 20 }, () => new Promise<number>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}` } }, (res) => {
        res.on("data", () => {})
        resolve(res.statusCode ?? 0)
      })
      req.on("error", reject)
      req.end()
      streams.push(req)
    })))
    assert.deepEqual(opened, Array.from({ length: 20 }, () => 200))
    const extra = await call(web.port, "GET", "/api/stream", auth(web.token))
    assert.equal(extra.status, 429)
    assert.equal(existsSync(join(web.dir, ".board/log/.lock")), false)
  } finally {
    for (const req of streams) req.destroy()
    await web.close()
  }
  assert.deepEqual([...tree(web.dir)], [...before])
})

test("web snapshot runner matches status when journal is stopped", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(join(p.dir, ".board/log/events.ndjson"), loadConfig(join(p.dir, ".board")))
  board.note("server_started", { pid: 1, runner: "on", why: "enabled in config", command: "opencode serve" })
  board.close()
  const env = { OPENBOARD_RUNNER: "0" }
  const status = p.cli(["status"], env).out
  assert.match(status, /Runner: off \(disabled by OPENBOARD_RUNNER=0\)/)
  const prev = process.env.OPENBOARD_RUNNER
  process.env.OPENBOARD_RUNNER = "0"
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const first = await call(web.port, "GET", "/api/snapshot", auth(web.token))
    assert.equal(first.status, 200)
    const snap = JSON.parse(first.body) as { journal: string; runner: { state: string; why: string } }
    assert.equal(snap.journal, "stopped")
    assert.equal(snap.runner.state, "off")
    assert.equal(snap.runner.why, "disabled by OPENBOARD_RUNNER=0")
  } finally {
    await web.close()
    if (prev === undefined) delete process.env.OPENBOARD_RUNNER
    else process.env.OPENBOARD_RUNNER = prev
  }
})

test("snapshot, one view, a record, stopped journal, stream changes, resume and reset", async () => {
  const web = await project()
  try {
    const first = await call(web.port, "GET", "/api/snapshot", auth(web.token))
    assert.equal(first.status, 200)
    const snap = JSON.parse(first.body) as { version: number; seq: number; journal: string; views: Record<string, unknown> }
    assert.equal(snap.version, 1)
    assert.equal(snap.journal, "stopped")
    assert.match((JSON.parse(first.body) as { generated_at: string }).generated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    for (const name of ["needs", "board", "agents", "failures", "roadmap", "release", "activity"]) assert.ok(name in snap.views, name)
    const board = Board.open(join(web.dir, ".board/log/events.ndjson"), loadConfig(join(web.dir, ".board")))
    const filed = board.file({ kind: "task", title: "Visible task" }, "owner")
    board.close()
    const live = acquireLock(join(web.dir, ".board/log"))
    const held = await call(web.port, "GET", "/api/snapshot", auth(web.token))
    assert.equal(JSON.parse(held.body).journal, "live")
    live.release()
    const view = await call(web.port, "GET", "/api/view/board?kind=task", auth(web.token))
    assert.equal(view.status, 200)
    assert.match(view.body, /Visible task/)
    const detail = await call(web.port, "GET", `/api/record/${filed.id}`, auth(web.token))
    assert.equal(detail.status, 200)
    assert.equal(JSON.parse(detail.body).id, filed.id)
    const missing = await call(web.port, "GET", "/api/record/NOPE", auth(web.token))
    assert.equal(missing.status, 404)
    noLeak(missing.body)
    const current = JSON.parse((await call(web.port, "GET", "/api/snapshot", auth(web.token))).body) as { seq: number }
    const chunks: Buffer[] = []
    const stream = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: `/api/stream?after=${current.seq}`, method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}`, "last-event-id": String(current.seq) } }, resolve)
      req.on("error", reject)
      req.end()
    })
    stream.on("data", (chunk) => chunks.push(chunk))
    const again = Board.open(join(web.dir, ".board/log/events.ndjson"), loadConfig(join(web.dir, ".board")))
    again.file({ kind: "task", title: "Second task" }, "owner")
    const seq = again.events.at(-1)!.seq
    again.close()
    const text = await waitForChange(() => Buffer.concat(chunks).toString("utf8"), seq)
    assert.match(text, /event: hello/)
    stream.destroy()
    const resume = await new Promise<string>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}`, "last-event-id": String(seq) } }, (res) => {
        let buf = ""
        res.on("data", (chunk) => { buf += chunk.toString("utf8"); if (buf.includes("\n\n")) { req.destroy(); resolve(buf) } })
      })
      req.on("error", reject)
      req.end()
    })
    assert.match(resume, /event: hello/)
    assert.doesNotMatch(resume, /event: reset/)
    const reset = await new Promise<string>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}`, "last-event-id": "999999" } }, (res) => {
        let buf = ""
        res.on("data", (chunk) => { buf += chunk.toString("utf8"); if (buf.includes("event: reset")) { req.destroy(); resolve(buf) } })
      })
      req.on("error", reject)
      req.end()
    })
    assert.match(reset, /event: reset/)
    const afterGap = await new Promise<string>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: `/api/stream?after=${seq - 1}`, method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}`, "last-event-id": String(seq) } }, (res) => {
        let buf = ""
        res.on("data", (chunk) => { buf += chunk.toString("utf8"); if (buf.includes("event:")) { req.destroy(); resolve(buf) } })
      })
      req.on("error", reject)
      req.end()
    })
    assert.match(afterGap, /event: reset/)
    const pingWeb = await startWeb({ root: web.dir, host: "127.0.0.1", port: 0, pingMs: 30 })
    try {
      const ping = await new Promise<string>((resolve, reject) => {
        const req = http.request({ hostname: "127.0.0.1", port: pingWeb.port, path: "/api/stream", method: "GET", headers: { ...auth(pingWeb.token), host: `127.0.0.1:${pingWeb.port}` } }, (res) => {
          let buf = ""
          res.on("data", (chunk) => { buf += chunk.toString("utf8"); if (buf.includes(": ping")) { req.destroy(); resolve(buf) } })
        })
        req.on("error", reject)
        req.end()
        setTimeout(() => reject(new Error("no ping")), STATE_CEILING_MS).unref()
      })
      assert.match(ping, /: ping/)
    } finally { await pingWeb.close() }
  } finally { await web.close() }
})

function openStream(port: number, token: string, last?: string): Promise<{ res: http.IncomingMessage; req: http.ClientRequest; text: () => string }> {
  const chunks: Buffer[] = []
  const headers: Record<string, string> = { ...auth(token), host: `127.0.0.1:${port}` }
  if (last !== undefined) headers["last-event-id"] = last
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: "/api/stream", method: "GET", headers }, (res) => {
      res.on("data", (chunk) => chunks.push(chunk))
      resolve({ res, req, text: () => Buffer.concat(chunks).toString("utf8") })
    })
    req.on("error", reject)
    req.end()
  })
}

test("a new stream does not drop a pending changed for a client already connected", async () => {
  const web = await project()
  try {
    const first = await openStream(web.port, web.token)
    const started = Date.now()
    while (!first.text().includes("event: hello") && Date.now() - started < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 20))
    const board = Board.open(join(web.dir, ".board/log/events.ndjson"), loadConfig(join(web.dir, ".board")))
    board.file({ kind: "task", title: "Race task" }, "owner")
    const seq = board.events.at(-1)!.seq
    board.close()
    const second = await openStream(web.port, web.token)
    while (!second.text().includes("event: hello") && Date.now() - started < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 20))
    let text = ""
    while (!text.includes("event: changed") && Date.now() - started < STATE_CEILING_MS) {
      await new Promise((r) => setTimeout(r, 50))
      text = first.text()
    }
    assert.match(text, /event: changed/)
    assert.match(text, new RegExp(`"seq":${seq}[,}]`))
    assert.match(second.text(), /event: hello/)
    first.req.destroy()
    second.req.destroy()
  } finally { await web.close() }
})

test("lock acquire and release each emit changed with journal", async () => {
  const web = await project()
  try {
    const stream = await openStream(web.port, web.token)
    const until = async (needle: string) => {
      const started = Date.now()
      while (!stream.text().includes(needle) && Date.now() - started < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 50))
      return stream.text()
    }
    await until("event: hello")
    const opened = Board.open(join(web.dir, ".board/log/events.ndjson"), loadConfig(join(web.dir, ".board")))
    opened.close()
    const live = acquireLock(join(web.dir, ".board/log"))
    const held = await until('"journal":"live"')
    assert.match(held, /event: changed/)
    assert.match(held, /"journal":"live"/)
    live.release()
    const freed = await until('"journal":"stopped"')
    assert.match(freed, /"journal":"stopped"/)
    const changed = freed.split("event: changed").length - 1
    assert.ok(changed >= 2, freed)
    stream.req.destroy()
  } finally { await web.close() }
})

test("HEAD /api/stream is empty, sends no body and does not take a stream slot", async () => {
  const web = await project()
  const streams: http.ClientRequest[] = []
  try {
    const head = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string; ended: boolean; close: () => void }>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "HEAD", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}` } }, (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk) => chunks.push(chunk))
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8"), ended: res.complete, close: () => req.destroy() })
        }
        res.on("end", finish)
        setTimeout(finish, 400)
      })
      req.on("error", reject)
      req.end()
    })
    head.close()
    assert.equal(head.status, 200)
    assert.equal(head.body, "")
    assert.equal(head.ended, true)
    assert.match(String(head.headers["content-type"]), /text\/event-stream/)
    const opened = await Promise.all(Array.from({ length: 20 }, () => new Promise<number>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}` } }, (res) => {
        res.on("data", () => {})
        resolve(res.statusCode ?? 0)
      })
      req.on("error", reject)
      req.end()
      streams.push(req)
    })))
    assert.deepEqual(opened, Array.from({ length: 20 }, () => 200))
  } finally {
    for (const req of streams) req.destroy()
    await web.close()
  }
})

function prepareSwap(dir: string): () => void {
  const log = join(dir, ".board/log/events.ndjson")
  const other = tmpProject()
  assert.equal(other.cli(["init"]).code, 0)
  const alt = join(other.dir, ".board/log/events.ndjson")
  const left = Board.open(log, loadConfig(join(dir, ".board")))
  left.file({ kind: "task", title: "AAAAAAAA" }, "owner")
  left.close()
  const right = Board.open(alt, loadConfig(join(other.dir, ".board")))
  right.file({ kind: "task", title: "BBBBBBBB" }, "owner")
  right.close()
  assert.equal(statSync(alt).size, statSync(log).size)
  return () => {
    const size = statSync(log).size
    copyFileSync(alt, log)
    assert.equal(statSync(log).size, size)
  }
}

test("a same-size journal rewrite resets an open stream from the poll alone", async () => {
  const web = await project()
  try {
    const stream = await openStream(web.port, web.token)
    const hello = Date.now()
    while (!stream.text().includes("event: hello") && Date.now() - hello < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 20))
    assert.match(stream.text(), /event: hello/)
    const swap = prepareSwap(web.dir)
    while (!stream.text().includes("event: changed") && Date.now() - hello < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 50))
    assert.match(stream.text(), /event: changed/)
    swap()
    const started = Date.now()
    let text = ""
    while (!text.includes("event: reset") && Date.now() - started < STATE_CEILING_MS) {
      await new Promise((r) => setTimeout(r, 50))
      text = stream.text()
    }
    assert.match(text, /event: reset/)
    stream.req.destroy()
  } finally { await web.close() }
})

test("after a hash reset, taking the lock emits changed with journal", async () => {
  const web = await project()
  try {
    const stream = await openStream(web.port, web.token)
    const until = async (needle: string, budget: number) => {
      const started = Date.now()
      while (!stream.text().includes(needle) && Date.now() - started < budget) await new Promise((r) => setTimeout(r, 50))
      return stream.text()
    }
    await until("event: hello", STATE_CEILING_MS)
    const swap = prepareSwap(web.dir)
    await until("event: changed", STATE_CEILING_MS)
    swap()
    await until("event: reset", STATE_CEILING_MS)
    const mark = stream.text().length
    const live = acquireLock(join(web.dir, ".board/log"))
    const held = await until('"journal":"live"', STATE_CEILING_MS)
    assert.match(held.slice(mark), /event: changed/)
    assert.match(held.slice(mark), /"journal":"live"/)
    live.release()
    stream.req.destroy()
  } finally { await web.close() }
})

test("resume at the current seq resets when the chain hash changed", async () => {
  const web = await project()
  try {
    const stream = await openStream(web.port, web.token)
    const board = Board.open(join(web.dir, ".board/log/events.ndjson"), loadConfig(join(web.dir, ".board")))
    board.file({ kind: "task", title: "First chain" }, "owner")
    board.close()
    const started = Date.now()
    while (!stream.text().includes("event: changed") && Date.now() - started < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 50))
    stream.req.destroy()
    const snap = JSON.parse((await call(web.port, "GET", "/api/snapshot", auth(web.token))).body) as { seq: number; hash: string }
    const other = tmpProject()
    assert.equal(other.cli(["init"]).code, 0)
    const alt = Board.open(join(other.dir, ".board/log/events.ndjson"), loadConfig(join(other.dir, ".board")))
    alt.file({ kind: "task", title: "Other chain" }, "owner")
    const altSeq = alt.events.at(-1)!.seq
    const altHash = alt.events.at(-1)!.hash
    alt.close()
    assert.equal(altSeq, snap.seq)
    assert.notEqual(altHash, snap.hash)
    copyFileSync(join(other.dir, ".board/log/events.ndjson"), join(web.dir, ".board/log/events.ndjson"))
    const resume = await openStream(web.port, web.token, String(snap.seq))
    let text = ""
    const wait = Date.now()
    while (!text.includes("event:") && Date.now() - wait < STATE_CEILING_MS) {
      await new Promise((r) => setTimeout(r, 20))
      text = resume.text()
    }
    assert.match(text, /event: reset/)
    resume.req.destroy()
  } finally { await web.close() }
})

test("a broken journal sends a bounded error and does not crash", async () => {
  const web = await project()
  try {
    const logFile = join(web.dir, ".board/log/events.ndjson")
    mkdirSync(dirname(logFile), { recursive: true })
    writeFileSync(logFile, "NOPE\n{}\n")
    const snap = await call(web.port, "GET", "/api/snapshot", auth(web.token))
    assert.equal(snap.status, 200)
    assert.equal(JSON.parse(snap.body).error, "journal")
    noLeak(snap.body)
    const stream = await new Promise<string>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}` } }, (res) => {
        let buf = ""
        res.on("data", (chunk) => { buf += chunk.toString("utf8"); if (buf.includes("event: error")) { req.destroy(); resolve(buf) } })
      })
      req.on("error", reject)
      req.end()
    })
    assert.match(stream, /"error":"journal"/)
    assert.ok(Buffer.byteLength(stream.match(/data: (\{.*\})/)?.[1] ?? "") <= 200)
    noLeak(stream)
    const still = await call(web.port, "GET", "/", auth(web.token))
    assert.equal(still.status, 200)
  } finally { await web.close() }
})

test("the token is only the printed URL, and a token file keeps it", async () => {
  const p = tmpProject()
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--port", "0"], {
    cwd: p.dir,
    env: { ...process.env, OPENCODE_SERVER_PASSWORD: "pw-should-not-appear", OPENCODE: "nope" },
  })
  let out = ""
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (chunk) => { out += chunk })
  child.stderr.on("data", (chunk) => { out += chunk })
  const started = Date.now()
  while (!out.includes("#t=") && Date.now() - started < STATE_CEILING_MS) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.match(out, /no_project|config\.yaml/)
  assert.doesNotMatch(out, /pw-should-not-appear/)
  child.kill("SIGTERM")
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const file = join(tmp(), "token")
  const warnings: string[] = []
  const first = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: file, warn: (line) => warnings.push(line) })
  const second = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: file })
  try {
    assert.equal(first.token, second.token)
    assert.match(first.token, /^[A-Za-z0-9_-]{22}$/)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(out.includes(first.token), false)
    assert.match(first.url, /#t=/)
    assert.equal(warnings.length, 0)
  } finally {
    await first.close()
    await second.close()
  }
  const legacy = join(tmp(), "legacy-token")
  writeFileSync(legacy, `${"ab".repeat(32)}\n`, { mode: 0o600 })
  chmodSync(legacy, 0o600)
  const kept = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: legacy })
  try {
    assert.equal(kept.token, "ab".repeat(32))
    assert.match(kept.url, new RegExp(`#t=${kept.token}$`))
  } finally { await kept.close() }
  await assert.rejects(() => startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: join(p.dir, ".board/token") }), /\.board/)
  const loose = join(tmp(), "loose")
  writeFileSync(loose, "abc\n", { mode: 0o644 })
  chmodSync(loose, 0o644)
  await assert.rejects(() => startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: loose }), /other users/)
  const blocked = join(tmp(), "not-a-dir")
  writeFileSync(blocked, "x")
  const refused = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--token-file", join(blocked, "token")], { cwd: p.dir, env: process.env })
  let err = ""
  refused.stderr.setEncoding("utf8")
  refused.stderr.on("data", (chunk) => { err += chunk })
  const refusedCode = await new Promise<number | null>((resolve) => {
    // Ceiling only: the process should already have exited; this kills it if it has not.
    const timer = setTimeout(() => { refused.kill("SIGKILL"); resolve(null) }, 3000)
    refused.on("exit", (code) => { clearTimeout(timer); resolve(code) })
  })
  assert.equal(refusedCode, 1)
  const lines = err.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("("))
  assert.deepEqual(lines, ["Cannot write the token file."])
  const inside = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--token-file", join(p.dir, ".board/token")], { cwd: p.dir, env: process.env })
  let insideErr = ""
  inside.stderr.setEncoding("utf8")
  inside.stderr.on("data", (chunk) => { insideErr += chunk })
  const insideCode = await new Promise<number | null>((resolve) => {
    // Ceiling only: the process should already have exited; this kills it if it has not.
    const timer = setTimeout(() => { inside.kill("SIGKILL"); resolve(null) }, 3000)
    inside.on("exit", (code) => { clearTimeout(timer); resolve(code) })
  })
  assert.equal(insideCode, 1)
  const insideLines = insideErr.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("("))
  assert.equal(insideLines.length, 1)
  assert.match(insideLines[0]!, /\.board/)
})

test("web stops on SIGTERM", async () => {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--port", "0", "--read-only"], { cwd: p.dir, env: process.env })
  let out = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => { out += chunk })
  const started = Date.now()
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
  try {
    while (!out.includes("read-only · Ctrl+C stops\n") && Date.now() - started < STATE_CEILING_MS) {
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.match(out, /^OpenBoard web: http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]{22}\nread-only · Ctrl\+C stops\n$/)
  } finally {
    child.kill("SIGTERM")
    await exited
  }
  assert.equal(child.exitCode, 0)
})

test("render escapes a hostile title from a real view and shows truncation", () => {
  const hostile = `<img src=x onerror=alert(1)></script>\u0001${"A".repeat(400)}`
  const html = renderNeeds({ items: [{ id: "T-9", title: hostile, reply: "openboard approve T-9", summary: hostile, evidence: { check: "<b>" } }] })
  assert.match(html, /&lt;img/)
  assert.match(html, /&lt;\/script&gt;/)
  assert.match(html, /…/)
  assert.doesNotMatch(html, /<img|<script|\u0001/)
  assert.match(html, /read-only/)
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "spec" }, "planner")
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("s-plan", spec.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-crit", spec.id, { verdict: "accept" })
  t.board.decide(spec.id, "approve")
  t.board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" })
  const filed = t.board.file({ kind: "task", title: hostile, cites: [spec.id] }, "planner")
  const view = viewsFromBoard(t.board, { now: new Date(), view: "board" })
  const drawn = renderBoard(view.board as { columns?: { cards?: Record<string, unknown>[] }[] })
  assert.match(drawn, new RegExp(esc(filed.id)))
  assert.doesNotMatch(drawn, /<img|<script/)
  for (let i = 0; i < 500; i++) t.board.file({ kind: "task", title: `n${i}`, cites: [spec.id] }, "planner")
  const many = viewsFromBoard(t.board, { now: new Date(), view: "board" })
  const board = many.board as { truncated?: boolean; columns?: { truncated?: boolean }[] }
  assert.equal(board.truncated || board.columns?.some((column) => column.truncated), true)
  assert.match(renderApp({ views: { board } }, "board"), /truncated/)
  const views = viewsFromBoard(t.board, { now: new Date() })
  const needsHtml = renderNeeds(views.needs as { items?: Record<string, unknown>[] })
  const commands = (views.needs as { items?: { commands: string[] }[] }).items?.find((item) => item.commands?.length)?.commands ?? []
  for (const command of commands) assert.ok(needsHtml.includes(`data-copy="${esc(command)}"`), command)
  for (const name of SCREENS) {
    const drawn = renderApp({ views, journal: "stopped" }, name)
    assert.doesNotMatch(drawn, /<img|<script/)
    assert.match(drawn, /<nav[\s>]/)
    assert.match(drawn, new RegExp(name === "needs" ? "Needs me" : name === "board" ? "Board" : name[0]!.toUpperCase() + name.slice(1)))
  }
  assert.doesNotMatch(renderFailures(views.failures as never), /<script/)
  assert.doesNotMatch(renderRoadmap(views.roadmap as never), /<script/)
  assert.doesNotMatch(renderRelease(views.release as never), /<script/)
  assert.doesNotMatch(renderActivity(views.activity as never), /<script/)
  const detail = viewsFromBoard(t.board, { now: new Date(), view: "record", id: filed.id }).record as Record<string, unknown>
  assert.doesNotMatch(renderRecord(detail), /<img|<script/)
  const client = readFileSync(join(ROOT, "src/web/client.ts"), "utf8")
  assert.doesNotMatch(client, /\beval\s*\(/)
  assert.doesNotMatch(client, /\son[a-z]+=/i)
  assert.match(client, /show\(renderApp/)
  assert.match(client, /show\(renderRecord/)
  const server = readFileSync(join(ROOT, "src/web/server.ts"), "utf8")
  assert.doesNotMatch(server, /OPENCODE/)
  assert.equal(esc("<img>"), "&lt;img&gt;")
  assert.equal(esc("<img>").includes("<img"), false)
  assert.match(client, /sessionStorage/)
  assert.match(client, /history\.replaceState/)
  assert.match(client, /#t=/)
  assert.match(client, /#token=/)
  assert.match(client, /event: error/)
  assert.match(client, /reconnecting/)
  assert.doesNotMatch(client, /event: error[\s\S]{0,60}reload\(/)
  assert.match(client, /journal stopped/)
  assert.match(client, /token missing/)
  assert.match(readFileSync(join(ROOT, "src/web/css/shell.css"), "utf8"), /width\s*<\s*600px/)
})

test("a record with an unrecorded expired lease names it in the rendered page and writes nothing", () => {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const { task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.close()
  const before = readFileSync(t.logPath)
  now = new Date("2026-12-09T11:00:00.000Z")
  const ro = Board.openReadOnly(t.logPath, t.board.config, () => now)
  ro.sweep()
  assert.equal(ro.get(task.id).run.leaseExpired, true)
  const board = viewsFromBoard(ro, { now, view: "board", kind: "task" })
  const record = viewsFromBoard(ro, { now, view: "record", id: task.id })
  const mention = /lease expired \(not yet recorded\)/
  assert.match(renderBoard(board.board as { columns?: { cards?: Record<string, unknown>[] }[] }), mention)
  assert.match(renderRecord(record.record as Record<string, unknown>), mention)
  assert.equal(ro.events.some((event) => event.type === "lease_expired"), false)
  ro.close()
  assert.deepEqual(readFileSync(t.logPath), before)
})

test("npm run build rewrites generated.ts with the same bytes", () => {
  const path = join(ROOT, "src/web/generated.ts")
  const before = readFileSync(path)
  const builtPage = spawn(process.execPath, [join(ROOT, "scripts/build.mjs"), join(tmp(), "web-build")], { cwd: ROOT, stdio: "inherit" })
  const code = spawnSyncCode(builtPage)
  return code.then((status) => {
    assert.equal(status, 0)
    assert.equal(readFileSync(path).equals(before), true)
    assert.doesNotMatch(readFileSync(path, "utf8"), /serviceWorker|service-worker/)
  })
})

function spawnSyncCode(child: ReturnType<typeof spawn>): Promise<number | null> {
  return new Promise((resolve) => child.on("exit", resolve))
}

test("openboard web serves snapshot and stream to fetch", async () => {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--port", "0", "--read-only"], { cwd: p.dir, env: process.env })
  let out = ""
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (chunk) => { out += chunk })
  child.stderr.on("data", (chunk) => { out += chunk })
  try {
    const started = Date.now()
    while (!/#t=/.test(out) && Date.now() - started < STATE_CEILING_MS) await new Promise((resolve) => setTimeout(resolve, 30))
    const match = out.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([A-Za-z0-9_-]{22})/)
    assert.ok(match)
    const port = match![1]
    const token = match![2]!
    const snapRes = await fetch(`http://127.0.0.1:${port}/api/snapshot`, { headers: { Authorization: `Bearer ${token}` } })
    assert.equal(snapRes.status, 200)
    const snap = await snapRes.json() as { version: number; journal: string; generated_at: string; views: Record<string, unknown> }
    assert.equal(snap.version, 1)
    assert.equal(snap.journal, "stopped")
    assert.match(snap.generated_at, /Z$/)
    assert.ok(snap.views.needs)
    const streamRes = await fetch(`http://127.0.0.1:${port}/api/stream`, { headers: { Authorization: `Bearer ${token}` } })
    assert.equal(streamRes.status, 200)
    const reader = streamRes.body!.getReader()
    const decoder = new TextDecoder()
    let text = ""
    const until = Date.now() + STATE_CEILING_MS
    while (!text.includes("event: hello") && Date.now() < until) {
      const chunk = await reader.read()
      if (chunk.done) break
      text += decoder.decode(chunk.value, { stream: true })
    }
    assert.match(text, /event: hello/)
    await reader.cancel()
  } finally {
    child.kill("SIGTERM")
    await new Promise((resolve) => child.on("exit", resolve))
  }
})

test("needs summary keeps paragraphs, neutralizes controls and escapes markup", () => {
  const summary = "Para <b>one</b>.\r\n\r\nPara two\u0009tab \u001b[31mred\u001b[0m \u0085 end"
  const html = renderNeeds({ items: [{ id: "T-1", title: "t", summary }] })
  const lead = html.match(/<p class="question summary">([\s\S]*?)<\/p>/)?.[1]
  const rest = html.match(/<details class="question-more"[\s\S]*?<p class="summary">([\s\S]*?)<\/p>/)?.[1]
  assert.equal(lead?.replace(/\n\n$/, ""), "Para &lt;b&gt;one&lt;/b&gt;.")
  assert.equal(rest, "Para two\uFFFDtab \uFFFDred\uFFFD \uFFFD end")
  const long = renderNeeds({ items: [{ id: "T-1", title: "t", summary: `${"x".repeat(600)}\nend` }] })
  assert.ok(long.includes(`${"x".repeat(600)}\nend`))
  assert.equal(esc("a\nb\u0085c\u001b[31md"), "a\uFFFDb\uFFFDc\uFFFDd")
})

test("needs card renders each command in its own full Copy block and the lead as plain text", () => {
  const long = `openboard reject T-4 --note "${"n".repeat(300)}"`
  const html = renderNeeds({ items: [{ id: "T-4", title: "t", reply: "Answer the approval form, or /approve T-4", commands: ["/approve T-4", "openboard approve T-4", long] }] })
  assert.equal(html.match(/data-copy=/g)?.length, 3)
  assert.ok(html.includes(`data-copy="${long.replaceAll('"', "&quot;")}"`))
  assert.doesNotMatch(html, /Answer the approval form/)
})

test("record pending keeps paragraphs, the reply falls back when commands is empty, and the stylesheet shows line feeds", () => {
  const html = renderRecord({ id: "T-1", title: "t", pending: "one\n\ntwo", reply: "openboard status", commands: [] })
  assert.match(html, /<p class="summary"><span class="k">pending<\/span> one\n\ntwo<\/p>/)
  assert.match(html, /data-copy="openboard status"/)
  assert.match(readFileSync(join(ROOT, "src/web/css/base.css"), "utf8"), /\.summary \{[^}]*white-space: pre-(?:line|wrap)/)
})

test("chat appends notify the existing stream without putting text in the journal", async () => {
  const web = await project()
  const boardDir = join(web.dir, ".board")
  const logPath = join(boardDir, "log/events.ndjson")
  const board = Board.open(logPath, loadConfig(boardDir))
  const output: string[] = []
  const stop = startUpLog({ root: web.dir, logPath, level: "verbose", out: (line) => output.push(line), now: () => new Date() })
  const stream = await openStream(web.port, web.token)
  try {
    const chat = new ChatStore(boardDir)
    chat.message("assistant", "private answer", new Date())
    const deadline = Date.now() + STATE_CEILING_MS
    while (!stream.text().includes('"chat":true') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.match(stream.text(), /event: changed/)
    assert.match(stream.text(), /"chat":true/)
    assert.doesNotMatch(stream.text(), /private answer/)
    deposit(boardDir, "chat", { text: "private question" }, undefined, new Date(), "web")
    await drainInbox(board, boardDir, { primary: { turn: async (id, text) => { chat.message("user", text, new Date(), undefined, id) } } })
    {
      const current = JSON.parse((await call(web.port, "GET", "/api/chat", auth(web.token))).body)
      assert.deepEqual(current.messages.map((message: { text: string }) => message.text), ["private answer", "private question"])
    }
    const applied = board.events.find((event) => event.type === "inbox_applied")
    assert.equal(applied?.data.action, "chat")
    board.file({ kind: "decision", title: "Public marker" }, "owner")
    while (!output.some((line) => line.includes("Public marker")) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.ok(output.some((line) => line.includes("Public marker")))
    assert.doesNotMatch(output.join("\n"), /private (question|answer)/)
    assert.doesNotMatch(readFileSync(logPath, "utf8"), /private (question|answer)/)
  } finally { stop.stop(); stream.req.destroy(); await web.close(); board.close() }
})

test("the Home snapshot includes today's usage warnings", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfg = join(p.dir, ".board/config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8") + "\nusage: { warn: { cost: 5 } }\n")
  const log = EventLog.open(p.log)
  log.append("runner_stopped", { role: "builder", session: "s", diag: { cost: 5.2 } }, new Date().toISOString())
  log.close()
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const res = await call(web.port, "GET", "/api/snapshot", auth(web.token))
    assert.deepEqual(JSON.parse(res.body).views.needs.usageWarnings, ["Usage today: $5.20 (warn at $5)"])
  } finally { await web.close() }
})
