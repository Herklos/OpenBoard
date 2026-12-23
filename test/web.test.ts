import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import http from "node:http"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { ChatStore } from "../src/chat.ts"
import { deposit, drainInbox } from "../src/inbox.ts"
import { startUpLog } from "../src/up-log.ts"
import { acquireLock } from "../src/lock.ts"
import { Board } from "../src/store.ts"
import { viewsFromBoard } from "../src/views.ts"
import { ROOT, built, tmp, tmpBoard, tmpProject } from "./helpers.ts"

built()
const { startWeb } = await import("../src/web/server.ts")
const STATE_CEILING_MS = 30_000
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'"
async function waitForChange(read: () => string, seq: number) {
  const started = Date.now()
  let text = read()
  const changed = new RegExp(`event: changed\\ndata: [^\\n]*"seq":${seq}[,}][^\\n]*\\n\\n`)
  while (!changed.test(text) && Date.now() - started < STATE_CEILING_MS) {
    await new Promise((r) => setTimeout(r, 50))
    text = read()
  }
  assert.match(text, changed)
  return text
}
type Res = { status: number; headers: http.IncomingHttpHeaders; body: string }

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}
async function project() {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  return { dir: p.dir, ...await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 }) }
}
const auth = (token: string) => ({ authorization: `Bearer ${token}` })
function tree(dir: string) {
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
const noLeak = (body: string) => assert.doesNotMatch(body, /\/Users\/|\/private\/|\.board|events\.ndjson|at \S+ \(|node:/)
function openStream(port: number, token: string) {
  const chunks: Buffer[] = []
  return new Promise<{ req: http.ClientRequest; text: () => string }>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: "/api/stream", method: "GET", headers: { ...auth(token), host: `127.0.0.1:${port}` } }, (res) => {
      res.on("data", (c) => chunks.push(c))
      resolve({ req, text: () => Buffer.concat(chunks).toString("utf8") })
    })
    req.on("error", reject)
    req.end()
  })
}
function prepareSwap(dir: string) {
  const log = join(dir, ".board/log/events.ndjson")
  const other = tmpProject()
  assert.equal(other.cli(["init"]).code, 0)
  const alt = join(other.dir, ".board/log/events.ndjson")
  const left = Board.open(log, loadConfig(join(dir, ".board"))); left.file({ kind: "task", title: "AAAAAAAA" }, "owner"); left.close()
  const right = Board.open(alt, loadConfig(join(other.dir, ".board"))); right.file({ kind: "task", title: "BBBBBBBB" }, "owner"); right.close()
  assert.equal(statSync(alt).size, statSync(log).size)
  return () => { const size = statSync(log).size; copyFileSync(alt, log); assert.equal(statSync(log).size, size) }
}
function headersOk(sample: Res, html = false) {
  assert.equal(sample.headers["cache-control"], "no-store")
  assert.equal(sample.headers["x-content-type-options"], "nosniff")
  assert.equal(sample.headers["referrer-policy"], "no-referrer")
  assert.equal(html ? /script-src 'self' 'sha256-/.test(String(sample.headers["content-security-policy"])) : sample.headers["content-security-policy"] === CSP, true)
  assert.equal(sample.headers["access-control-allow-origin"], undefined)
}

test("web refuses a missing token, a bad token, a query token, a foreign host, other methods and path escape", async () => {
  const web = await project()
  try {
    const open = await call(web.port, "GET", "/api/snapshot")
    assert.equal(open.status, 401); assert.equal(open.body, "")
    for (const path of ["/api/view/needs", "/api/record/T-1", "/api/stream", "/?token=x", "/?t=x"]) {
      const res = await call(web.port, "GET", path)
      assert.equal(res.status, 401, path); assert.equal(res.body, "")
    }
    for (const path of ["/", "/legacy", "/app.js", "/app.css", "/theme.js", "/manifest.webmanifest"]) {
      const res = await call(web.port, "GET", path)
      assert.equal(res.status, 200, path); headersOk(res, path === "/")
      assert.equal(res.body.includes(web.token), false)
      assert.doesNotMatch(res.body, /Visible task|events\.ndjson|"seq"/)
    }
    assert.equal((await call(web.port, "GET", "/favicon.ico")).status, 204)
    assert.equal((await call(web.port, "GET", "/favicon.ico", auth("nope"))).status, 204)
    for (const path of ["/../x", "/%2e%2e/x", "/../etc/passwd", "/%2e%2e/%2e%2e/etc/passwd", "/nope"]) {
      const res = await call(web.port, "GET", path, path.includes("etc") || path === "/nope" ? auth(web.token) : {})
      assert.equal(res.status, 404, path); noLeak(res.body)
    }
    assert.equal((await call(web.port, "GET", "/", { host: "evil.example" })).status, 403)
    const bad = await call(web.port, "GET", "/api/snapshot", auth("nope"))
    assert.equal(bad.status, 401); assert.equal(bad.body, "")
    assert.equal((await call(web.port, "GET", `/api/snapshot?token=${web.token}`, auth(web.token))).status, 401)
    assert.equal((await call(web.port, "GET", `/api/snapshot?t=${web.token}`, auth(web.token))).status, 401)
    const host = await call(web.port, "GET", "/api/snapshot", { ...auth(web.token), host: "evil.example" })
    assert.equal(host.status, 403)
    for (const method of ["POST", "PUT", "DELETE"]) {
      const res = await call(web.port, method, "/api/snapshot", auth(web.token))
      assert.equal(res.status, 405, method); noLeak(res.body)
    }
    const page = await call(web.port, "GET", "/", auth(web.token))
    assert.equal(page.status, 200); headersOk(page, true)
    const denied = await call(web.port, "GET", "/api/snapshot")
    const fat = await call(web.port, "GET", "/api/snapshot", { ...auth(web.token), "content-length": "4" }, "nope")
    const chunked = await call(web.port, "GET", "/api/snapshot", { ...auth(web.token), "transfer-encoding": "chunked" })
    assert.equal(fat.status, 413); assert.equal(chunked.status, 413)
    const head = await call(web.port, "HEAD", "/", auth(web.token))
    assert.equal(head.status, 200); assert.equal(head.body, "")
    assert.match(String(head.headers["content-type"]), /text\/html/)
    assert.ok(Number(head.headers["content-length"]) > 0)
    const long = await call(web.port, "GET", `/${"a".repeat(3000)}`, auth(web.token))
    assert.equal(long.status, 414)
    for (const sample of [open, bad, host, fat, chunked, long, head]) headersOk(sample, sample === head)
    const manifest = await call(web.port, "GET", "/manifest.webmanifest", auth(web.token))
    assert.equal(manifest.status, 200)
    assert.doesNotMatch(manifest.body, /serviceWorker|service-worker/)
    assert.doesNotMatch(JSON.stringify(denied.headers) + denied.body + page.body, /OPENCODE|\bsk-/)
  } finally { await web.close() }
})

test("a non-loopback host is refused unless --allow-lan, which warns about cleartext", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  await assert.rejects(() => startWeb({ root: p.dir, host: "192.0.2.1", port: 0 }), /without --allow-lan/)
  const warnings: string[] = []
  await assert.rejects(() => startWeb({ root: p.dir, host: "192.0.2.1", port: 0, allowLan: true, warn: (line) => warnings.push(line) }), /EADDRNOTAVAIL|EADDRINUSE/)
  const w = warnings.join("\n")
  assert.match(w, /cleartext/); assert.match(w, /tunnel/); assert.match(w, /Tailscale/); assert.doesNotMatch(w, /#t=/)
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
    assert.equal((await call(web.port, "GET", "/api/stream", auth(web.token))).status, 429)
    assert.equal(existsSync(join(web.dir, ".board/log/.lock")), false)
  } finally {
    for (const req of streams) req.destroy()
    await web.close()
  }
  assert.deepEqual([...tree(web.dir)], [...before])
})

test("snapshot, views, stream resume and runner match status when stopped", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const seeded = Board.open(join(p.dir, ".board/log/events.ndjson"), loadConfig(join(p.dir, ".board")))
  seeded.note("server_started", { pid: 1, runner: "on", why: "enabled in config", command: "opencode serve" })
  seeded.close()
  const prev = process.env.OPENBOARD_RUNNER
  process.env.OPENBOARD_RUNNER = "0"
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    assert.match(p.cli(["status"], { OPENBOARD_RUNNER: "0" }).out, /Runner: off \(disabled by OPENBOARD_RUNNER=0\)/)
    const first = await call(web.port, "GET", "/api/snapshot", auth(web.token))
    assert.equal(first.status, 200)
    const snap = JSON.parse(first.body) as { version: number; journal: string; runner: { state: string; why: string }; views: Record<string, unknown>; generated_at: string }
    assert.equal(snap.version, 1)
    assert.equal(snap.journal, "stopped")
    assert.equal(snap.runner.state, "off")
    assert.equal(snap.runner.why, "disabled by OPENBOARD_RUNNER=0")
    assert.match(snap.generated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    for (const name of ["needs", "board", "agents", "failures", "roadmap", "release", "activity"]) assert.ok(name in snap.views, name)
    const board = Board.open(join(p.dir, ".board/log/events.ndjson"), loadConfig(join(p.dir, ".board")))
    const filed = board.file({ kind: "task", title: "Visible task" }, "owner")
    board.close()
    const live = acquireLock(join(p.dir, ".board/log"))
    assert.equal(JSON.parse((await call(web.port, "GET", "/api/snapshot", auth(web.token))).body).journal, "live")
    live.release()
    const view = await call(web.port, "GET", "/api/view/board?kind=task", auth(web.token))
    assert.equal(view.status, 200)
    assert.match(view.body, /Visible task/)
    assert.equal(JSON.parse((await call(web.port, "GET", `/api/record/${filed.id}`, auth(web.token))).body).id, filed.id)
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
    stream.on("data", (c) => chunks.push(c))
    const again = Board.open(join(p.dir, ".board/log/events.ndjson"), loadConfig(join(p.dir, ".board")))
    again.file({ kind: "task", title: "Second task" }, "owner")
    const seq = again.events.at(-1)!.seq
    again.close()
    assert.match(await waitForChange(() => Buffer.concat(chunks).toString("utf8"), seq), /event: hello/)
    stream.destroy()
    const resume = await new Promise<string>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}`, "last-event-id": String(seq) } }, (res) => {
        let buf = ""
        res.on("data", (c) => { buf += c.toString("utf8"); if (buf.includes("\n\n")) { req.destroy(); resolve(buf) } })
      })
      req.on("error", reject)
      req.end()
    })
    assert.match(resume, /event: hello/)
    assert.doesNotMatch(resume, /event: reset/)
    const reset = await new Promise<string>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}`, "last-event-id": "999999" } }, (res) => {
        let buf = ""
        res.on("data", (c) => { buf += c.toString("utf8"); if (buf.includes("event: reset")) { req.destroy(); resolve(buf) } })
      })
      req.on("error", reject)
      req.end()
    })
    assert.match(reset, /event: reset/)
  } finally {
    await web.close()
    if (prev === undefined) delete process.env.OPENBOARD_RUNNER
    else process.env.OPENBOARD_RUNNER = prev
  }
})

test("a same-size journal rewrite resets an open stream from the poll alone", async () => {
  const web = await project()
  try {
    const stream = await openStream(web.port, web.token)
    const hello = Date.now()
    while (!stream.text().includes("event: hello") && Date.now() - hello < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 20))
    assert.match(stream.text(), /event: hello/)
    const swap = prepareSwap(web.dir)
    while (!stream.text().includes("event: changed") && Date.now() - hello < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 50))
    assert.match(stream.text(), /event: changed/); swap()
    const started = Date.now(); let text = ""
    while (!text.includes("event: reset") && Date.now() - started < STATE_CEILING_MS) { await new Promise((r) => setTimeout(r, 50)); text = stream.text() }
    assert.match(text, /event: reset/); stream.req.destroy()
  } finally { await web.close() }
})

test("a broken journal sends a bounded error and does not crash", async () => {
  const web = await project()
  try {
    const logFile = join(web.dir, ".board/log/events.ndjson")
    mkdirSync(dirname(logFile), { recursive: true })
    writeFileSync(logFile, "NOPE\n{}\n")
    const snap = await call(web.port, "GET", "/api/snapshot", auth(web.token))
    assert.equal(snap.status, 200); assert.equal(JSON.parse(snap.body).error, "journal"); noLeak(snap.body)
    const stream = await new Promise<string>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: { ...auth(web.token), host: `127.0.0.1:${web.port}` } }, (res) => {
        let buf = ""
        res.on("data", (c) => { buf += c.toString("utf8"); if (buf.includes("event: error")) { req.destroy(); resolve(buf) } })
      })
      req.on("error", reject); req.end()
    })
    assert.match(stream, /"error":"journal"/)
    assert.ok(Buffer.byteLength(stream.match(/data: (\{.*\})/)?.[1] ?? "") <= 200)
    noLeak(stream)
    assert.equal((await call(web.port, "GET", "/", auth(web.token))).status, 200)
  } finally { await web.close() }
})

test("the token is only the printed URL, and a token file keeps it", async () => {
  const p = tmpProject()
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--port", "0"], {
    cwd: p.dir, env: { ...process.env, OPENCODE_SERVER_PASSWORD: "pw-should-not-appear", OPENCODE: "nope" },
  })
  let out = ""
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8")
  child.stdout.on("data", (c) => { out += c }); child.stderr.on("data", (c) => { out += c })
  const started = Date.now()
  while (!out.includes("#t=") && Date.now() - started < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 20))
  assert.match(out, /no_project|config\.yaml/); assert.doesNotMatch(out, /pw-should-not-appear/)
  child.kill("SIGTERM")
  assert.equal(p.cli(["init"]).code, 0)
  const file = join(tmp(), "token")
  const warnings: string[] = []
  const first = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: file, warn: (line) => warnings.push(line) })
  const second = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: file })
  try {
    assert.equal(first.token, second.token)
    assert.match(first.token, /^[A-Za-z0-9_-]{22}$/)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(out.includes(first.token), false)
    assert.match(first.url, /#t=/); assert.equal(warnings.length, 0)
  } finally { await first.close(); await second.close() }
  const legacy = join(tmp(), "legacy-token")
  writeFileSync(legacy, `${"ab".repeat(32)}\n`, { mode: 0o600 }); chmodSync(legacy, 0o600)
  const kept = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: legacy })
  try { assert.equal(kept.token, "ab".repeat(32)); assert.match(kept.url, new RegExp(`#t=${kept.token}$`)) }
  finally { await kept.close() }
  await assert.rejects(() => startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: join(p.dir, ".board/token") }), /\.board/)
  const loose = join(tmp(), "loose")
  writeFileSync(loose, "abc\n", { mode: 0o644 }); chmodSync(loose, 0o644)
  await assert.rejects(() => startWeb({ root: p.dir, host: "127.0.0.1", port: 0, tokenFile: loose }), /other users/)
  const blocked = join(tmp(), "not-a-dir"); writeFileSync(blocked, "x")
  for (const [args, expect] of [
    [["web", "--token-file", join(blocked, "token")], /^Cannot write the token file\.$/],
    [["web", "--token-file", join(p.dir, ".board/token")], /\.board/],
  ] as const) {
    const proc = spawn(process.execPath, [join(ROOT, "src/main.ts"), ...args], { cwd: p.dir, env: process.env })
    let err = ""; proc.stderr.setEncoding("utf8"); proc.stderr.on("data", (c) => { err += c })
    const code = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => { proc.kill("SIGKILL"); resolve(null) }, 3000)
      proc.on("exit", (c) => { clearTimeout(timer); resolve(c) })
    })
    assert.equal(code, 1)
    const lines = err.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("("))
    assert.equal(lines.length, 1); assert.match(lines[0]!, expect)
  }
})

test("web stops on SIGTERM", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "web", "--port", "0", "--read-only"], { cwd: p.dir, env: process.env })
  let out = ""; child.stdout.setEncoding("utf8"); child.stdout.on("data", (c) => { out += c })
  const started = Date.now()
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
  try {
    while (!out.includes("read-only · Ctrl+C stops\n") && Date.now() - started < STATE_CEILING_MS) await new Promise((r) => setTimeout(r, 30))
    assert.match(out, /^OpenBoard web: http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]{22}\nread-only · Ctrl\+C stops\n$/)
  } finally { child.kill("SIGTERM"); await exited }
  assert.equal(child.exitCode, 0)
})

test("a hostile title stays data in the view and the page does not eval", () => {
  const hostile = `<img src=x onerror=alert(1)></script>${"A".repeat(80)}`
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "spec" }, "planner")
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("s-plan", spec.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-crit", spec.id, { verdict: "accept" }); t.board.decide(spec.id, "approve")
  t.board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" })
  const filed = t.board.file({ kind: "task", title: hostile, cites: [spec.id] }, "planner")
  const drawn = JSON.stringify(viewsFromBoard(t.board, { now: new Date(), view: "board" }).board)
  assert.ok(drawn.includes(filed.id)); assert.ok(drawn.includes(hostile.replace(/\u0001/g, "")))
  assert.doesNotMatch(readFileSync(join(ROOT, "src/web/app/main.tsx"), "utf8"), /\beval\s*\(/)
  assert.doesNotMatch(readFileSync(join(ROOT, "src/web/server.ts"), "utf8"), /OPENCODE/)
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
    while (!stream.text().includes('"chat":true') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    assert.match(stream.text(), /event: changed/); assert.match(stream.text(), /"chat":true/)
    assert.doesNotMatch(stream.text(), /private answer/)
    deposit(boardDir, "chat", { text: "private question" }, undefined, new Date(), "web")
    await drainInbox(board, boardDir, { primary: { turn: async (id, text) => { chat.message("user", text, new Date(), undefined, id) } } })
    const current = JSON.parse((await call(web.port, "GET", "/api/chat", auth(web.token))).body)
    assert.deepEqual(current.messages.map((m: { text: string }) => m.text), ["private answer", "private question"])
    assert.equal(board.events.find((e) => e.type === "inbox_applied")?.data.action, "chat")
    board.file({ kind: "decision", title: "Public marker" }, "owner")
    while (!output.some((l) => l.includes("Public marker")) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    assert.ok(output.some((l) => l.includes("Public marker")))
    assert.doesNotMatch(output.join("\n"), /private (question|answer)/)
    assert.doesNotMatch(readFileSync(logPath, "utf8"), /private (question|answer)/)
  } finally { stop.stop(); stream.req.destroy(); await web.close(); board.close() }
})
