import assert from "node:assert/strict"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { ChatStore } from "../src/chat.ts"
import { deposit, drainInbox, pendingHash } from "../src/inbox.ts"
import { Board } from "../src/store.ts"
import { viewsFromBoard } from "../src/views.ts"
import { A, B, tmpBoard, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string }

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    let response: Res | undefined
    let failure: Error | undefined
    const req = http.request({ agent: false, hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => { response = { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") } })
      res.on("error", (e) => { failure = e })
    })
    req.on("error", (e) => { failure = e })
    req.on("close", () => { if (response) resolve(response); else reject(failure ?? new Error("request closed before the response ended")) })
    if (body) req.write(body)
    req.end()
  })
}

function awaiting(dir: string) {
  const boardDir = join(dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const { id } = board.file({ kind: "spec_row", title: "Needs a decision" }, "planner")
  board.claim("planner", { ...A, session: "s-plan", agent: "planner" })
  board.submit("s-plan", id, { summary: "draft" })
  board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
  board.verify("s-rev", id, { verdict: "accept" })
  return { board, boardDir, id }
}

async function writable(write = true) {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const fixture = awaiting(p.dir)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write })
  const origin = `http://127.0.0.1:${web.port}`
  const post = (payload: unknown, headers: Record<string, string> = {}) => {
    const body = typeof payload === "string" ? payload : JSON.stringify(payload)
    return call(web.port, "POST", "/api/action", { authorization: `Bearer ${web.token}`, origin, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers }, body)
  }
  const inbox = () => { try { return readdirSync(join(fixture.boardDir, "inbox")).filter((n) => n.endsWith(".json")) } catch { return [] } }
  const item = (name: string) => JSON.parse(readFileSync(join(fixture.boardDir, "inbox", name), "utf8"))
  const seen = async () => {
    const res = await call(web.port, "GET", "/api/view/needs", { authorization: `Bearer ${web.token}` })
    return (JSON.parse(res.body) as { items: { seen: unknown }[] }).items[0]!.seen
  }
  return { ...fixture, web, origin, post, inbox, item, seen, dir: p.dir }
}

test("call does not leave the response socket open", async () => {
  let connection: string | undefined
  const server = http.createServer((req, res) => { connection = req.headers.connection; res.end("ok") })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    assert.equal((await call((server.address() as { port: number }).port, "GET", "/")).status, 200)
    assert.equal(connection, "close")
  } finally { await new Promise<void>((resolve) => { server.close(() => resolve()) }) }
})

test("in read-only mode POST /api/action is refused, write is false and nothing is queued", async () => {
  const w = await writable(false)
  try {
    assert.equal(w.web.write, false); assert.match(w.web.url, /^http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]{22}$/)
    assert.equal((await w.post({ action: "approve", id: w.id, seen: await w.seen() })).status, 405)
    assert.deepEqual(w.inbox(), [])
  } finally { await w.web.close(); w.board.close() }
})

test("write mode is refused on a non-loopback host unless --read-only is passed", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  await assert.rejects(() => startWeb({ root: p.dir, host: "192.0.2.1", port: 0, allowLan: true, write: true }), /--read-only.*non-loopback/)
  const cli = p.cli(["web", "--host", "192.0.2.1", "--allow-lan"])
  assert.notEqual(cli.code, 0); assert.match(cli.out, /--read-only.*non-loopback/)
  await assert.rejects(() => startWeb({ root: p.dir, host: "0.0.0.0", port: 0, allowLan: true, write: true }), /--read-only/)
  const lan = await startWeb({ root: p.dir, host: "0.0.0.0", port: 0, allowLan: true, write: false })
  assert.equal(lan.write, false); await lan.close()
})

test("one token authorizes reads and writes; bad tokens, origins, hosts, types, sizes, bodies and stale approvals are refused", async () => {
  const w = await writable()
  try {
    assert.equal(w.web.write, true)
    assert.match(w.web.token, /^[A-Za-z0-9_-]{22}$/)
    assert.match(w.web.url, new RegExp(`#t=${w.web.token}$`))
    assert.equal((await call(w.web.port, "GET", "/api/snapshot")).status, 401)
    const snap = await call(w.web.port, "GET", "/api/snapshot", { authorization: `Bearer ${w.web.token}` })
    assert.equal(snap.status, 200)
    assert.equal((JSON.parse(snap.body) as { write: boolean }).write, true)
    const seen = await w.seen() as { phase: string; pendingHash: string }
    assert.equal(seen.phase, "awaiting_approval")
    assert.equal(seen.pendingHash, pendingHash(w.board.get(w.id)))
    const ok = { action: "approve", id: w.id, seen }
    const good = await w.post(ok)
    assert.equal(good.status, 202, good.body)
    assert.deepEqual(w.inbox(), [(JSON.parse(good.body) as { queued: string }).queued])
    for (const name of w.inbox()) rmSync(join(w.boardDir, "inbox", name))
    const query = (path: string) => { const body = JSON.stringify(ok); return call(w.web.port, "POST", path, { authorization: `Bearer ${w.web.token}`, origin: w.origin, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }, body) }
    const cases: [number, () => Promise<Res>][] = [
      [401, () => w.post(ok, { authorization: "" })],
      [401, () => w.post(ok, { authorization: "Bearer nope" })],
      [403, () => w.post(ok, { origin: "http://evil.example" })],
      [403, () => w.post(ok, { origin: `http://localhost:${w.web.port}` })],
      [403, () => w.post(ok, { origin: "" })],
      [403, () => w.post(ok, { "sec-fetch-site": "cross-site" })],
      [403, () => w.post(ok, { host: "evil.example" })],
      [415, () => w.post(ok, { "content-type": "text/plain" })],
      [413, () => w.post({ ...ok, note: "x".repeat(9 * 1024) })],
      [400, () => w.post("{not json")],
      [400, () => w.post({ action: "delete", id: w.id })],
      [400, () => w.post({ action: "approve", id: w.id })],
      [400, () => w.post({ action: "reject", id: w.id, seen, note: " \n " })],
      [400, () => w.post({ action: "file", kind: "spec_row" })],
      [400, () => w.post({ action: "file", kind: "unknown", title: "x" })],
      [400, () => w.post({ action: "start" })],
      [400, () => w.post({ ...ok, note: "x".repeat(2001) })],
      [409, () => w.post({ ...ok, seen: { ...seen, pendingHash: "0".repeat(64) } })],
      [413, () => call(w.web.port, "POST", "/api/action", { authorization: `Bearer ${w.web.token}`, origin: w.origin, "content-type": "application/json", "transfer-encoding": "chunked" }, JSON.stringify(ok))],
      [400, () => call(w.web.port, "POST", "/api/action", { authorization: `Bearer ${w.web.token}`, origin: w.origin, "content-type": "application/json" })],
      [401, () => query(`/api/action?token=${w.web.token}`)],
      [401, () => query(`/api/action?t=${w.web.token}`)],
      [414, () => query(`/api/action?x=${"a".repeat(3000)}`)],
    ]
    for (const [status, request] of cases) {
      const res = await request()
      assert.equal(res.status, status, res.body)
      assert.equal(res.headers["access-control-allow-origin"], undefined)
    }
    assert.deepEqual(w.inbox(), [])
  } finally { await w.web.close(); w.board.close() }
})

test("a web approve is queued in the inbox only, flattens the note and is applied with via web", async () => {
  const w = await writable()
  try {
    const log = readFileSync(join(w.boardDir, "log", "events.ndjson"))
    const res = await w.post({ action: "approve", id: w.id, seen: await w.seen(), note: "line one\nline two\r\n\tend" }, { "sec-fetch-site": "same-origin" })
    assert.equal(res.status, 202, res.body)
    const { queued } = JSON.parse(res.body) as { queued: string }
    assert.deepEqual(w.inbox(), [queued])
    const item = w.item(queued)
    assert.equal(item.via, "web"); assert.equal(item.action, "approve")
    assert.equal(item.args.note, "line one line two end")
    assert.deepEqual(readFileSync(join(w.boardDir, "log", "events.ndjson")), log)
    await drainInbox(w.board, w.boardDir)
    assert.equal(w.board.get(w.id).status, "approved")
    assert.equal(w.board.events.filter((e) => e.type === "advanced" && e.data.id === w.id).at(-1)!.data.via, "web")
    assert.deepEqual(w.board.ownerNotes(w.id).map((n) => [n.via, n.note]), [["web", "line one line two end"]])
    assert.equal(w.board.events.filter((e) => e.type === "inbox_applied")[0]!.data.via, "web")
  } finally { await w.web.close(); w.board.close() }
})

test("web files a child spec and queues requeue, start, runner_stop and runner_resume", async () => {
  const w = await writable()
  try {
    assert.equal((await w.post({ action: "file", kind: "spec_row", title: "From\nthe web", body: "first\nsecond" })).status, 400)
    const filed = await w.post({ action: "file", kind: "spec_row", title: "From the web", body: "first\nsecond", parent: w.id })
    assert.equal(filed.status, 202, filed.body)
    for (const [payload, action, args] of [
      [{ action: "requeue", id: w.id, note: "again\nplease" }, "requeue", { id: w.id, note: "again please" }],
      [{ action: "start", role: "builder" }, "start", { role: "builder" }],
      [{ action: "runner_stop" }, "runner_stop", {}],
      [{ action: "runner_resume", role: "builder" }, "runner_resume", { role: "builder" }],
    ] as const) {
      const res = await w.post(payload)
      assert.equal(res.status, 202, res.body)
      const item = w.item((JSON.parse(res.body) as { queued: string }).queued)
      assert.equal(item.via, "web"); assert.equal(item.action, action); assert.deepEqual(item.args, args)
    }
    const name = (JSON.parse(filed.body) as { queued: string }).queued
    assert.deepEqual(w.item(name).args, { kind: "spec_row", title: "From the web", body: "first\nsecond", links: [{ type: "part_of", target: w.id }] })
    for (const n of w.inbox().filter((x) => x !== name)) rmSync(join(w.boardDir, "inbox", n))
    await drainInbox(w.board, w.boardDir)
    const record = w.board.records().find((r) => r.title === "From the web")
    assert.ok(record); assert.deepEqual(record.links, [{ type: "part_of", target: w.id }])
    assert.equal(record.body, "first\nsecond")
    assert.equal(w.board.events.find((e) => e.type === "filed" && e.data.id === record.id)!.data.via, "web")
  } finally { await w.web.close(); w.board.close() }
})

test("web actions are rate limited; overlapping drains apply each item once", async () => {
  const w = await writable()
  try {
    const statuses: number[] = []
    for (let i = 0; i < 31; i++) statuses.push((await w.post({ action: "runner_stop" })).status)
    assert.deepEqual(statuses.slice(0, 30), Array(30).fill(202)); assert.equal(statuses[30], 429)
  } finally { await w.web.close(); w.board.close() }
  const t = tmpBoard(); const boardDir = join(t.dir, "b")
  for (let i = 0; i < 3; i++) deposit(boardDir, "file", { kind: "spec_row", title: `filed ${i}` })
  await Promise.all([drainInbox(t.board, boardDir), drainInbox(t.board, `${boardDir}/`), drainInbox(t.board, join(t.dir, ".", "b"))])
  assert.equal(t.board.events.filter((e) => e.type === "filed").length, 3)
  assert.equal(t.board.events.filter((e) => e.type === "inbox_applied").length, 3)
})

test("needs seen triple matches GET /api/inbox overlay for a queued approve", async () => {
  const t = tmpBoard()
  const { id } = t.board.file({ kind: "spec_row", title: "x" }, "planner")
  t.board.claim("planner", { ...A, session: "s-plan", agent: "planner" })
  t.board.submit("s-plan", id, { summary: "draft" })
  t.board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
  t.board.verify("s-rev", id, { verdict: "accept" })
  const item = (viewsFromBoard(t.board, { view: "needs", now: new Date() }).needs as { items: { seen: { phase: string; pendingHash: string } }[] }).items[0]!
  assert.equal(item.seen.phase, "awaiting_approval")
  assert.equal(item.seen.pendingHash, pendingHash(t.board.get(id)))
  assert.equal((item as unknown as { requeueable: boolean }).requeueable, t.board.get(id).run.pending?.gate !== true)
  t.board.decide(id, "reject", "no")
  const held = (viewsFromBoard(t.board, { view: "needs", now: new Date() }).needs as { items: { id: string; seen: unknown; requeueable: boolean }[] }).items.find((i) => i.id === id)!
  assert.equal(held.seen, null); assert.equal(held.requeueable, true)
  const w = await writable()
  try {
    const seen = await w.seen() as { pendingHash: string }
    const res = await w.post({ action: "approve", id: w.id, seen })
    assert.equal(res.status, 202, res.body)
    const body = JSON.parse(res.body) as { requestId: string }
    assert.match(body.requestId, /^[0-9a-f]{16}$/)
    const overlay = JSON.parse((await call(w.web.port, "GET", "/api/inbox", { authorization: `Bearer ${w.web.token}` })).body) as { writer: { alive: boolean; since?: string }; items: { requestId: string; action: string; state: string; seenHash8?: string; ageMs: number }[] }
    assert.equal(overlay.writer.alive, true); assert.ok(overlay.writer.since)
    const queued = overlay.items.find((i) => i.state === "queued")!
    assert.equal(queued.requestId, body.requestId); assert.equal(queued.action, "approve")
    assert.equal(queued.seenHash8, seen.pendingHash.slice(0, 8)); assert.ok(queued.ageMs >= 0)
    const second = JSON.parse((await call(w.web.port, "GET", "/api/inbox", { authorization: `Bearer ${w.web.token}` })).body)
    assert.equal(second.items[0].requestId, queued.requestId)
  } finally { await w.web.close(); w.board.close() }
})

test("double POST of the same approve returns duplicate; approve then reject is already_queued", async () => {
  const w = await writable()
  try {
    const seen = await w.seen()
    const first = await w.post({ action: "approve", id: w.id, seen })
    assert.equal(first.status, 202, first.body)
    const { requestId, queued } = JSON.parse(first.body) as { requestId: string; queued: string }
    const dup = await w.post({ action: "approve", id: w.id, seen })
    assert.equal(dup.status, 200, dup.body)
    assert.deepEqual(JSON.parse(dup.body), { duplicate: true, requestId }); assert.deepEqual(w.inbox(), [queued])
    const conflict = await w.post({ action: "reject", id: w.id, seen, note: "nope" })
    assert.equal(conflict.status, 409, conflict.body)
    assert.deepEqual(JSON.parse(conflict.body), { error: "already_queued", action: "approve", requestId })
  } finally { await w.web.close(); w.board.close() }
})

test("DELETE /api/inbox cancels a queued web item and refuses the other cases", async () => {
  const w = await writable()
  try {
    const del = (id: string) => call(w.web.port, "DELETE", `/api/inbox/${id}`, { authorization: `Bearer ${w.web.token}`, origin: w.origin })
    const seen = await w.seen()
    const queued = await w.post({ action: "approve", id: w.id, seen })
    const { requestId } = JSON.parse(queued.body) as { requestId: string }
    assert.equal((await del("not-hex")).status, 400); assert.equal((await del("0123456789abcdef")).status, 404)
    const cli = deposit(w.boardDir, "requeue", { id: w.id, note: "cli" })
    const cliConflict = await del(cli.item.id)
    assert.equal(cliConflict.status, 409)
    assert.deepEqual(JSON.parse(cliConflict.body), { error: "not_cancellable" })
    rmSync(join(w.boardDir, "inbox", cli.name))
    const ok = await del(requestId)
    assert.equal(ok.status, 200); assert.deepEqual(JSON.parse(ok.body), { cancelled: true })
    const again = await w.post({ action: "approve", id: w.id, seen })
    const name = JSON.parse(again.body) as { queued: string; requestId: string }
    mkdirSync(join(w.boardDir, "inbox", "done"), { recursive: true })
    renameSync(join(w.boardDir, "inbox", name.queued), join(w.boardDir, "inbox", "done", name.queued))
    assert.deepEqual(JSON.parse((await del(name.requestId)).body), { error: "not_found" })
    const ro = await writable(false)
    try {
      assert.equal((await call(ro.web.port, "DELETE", `/api/inbox/${"a".repeat(16)}`, { authorization: `Bearer ${ro.web.token}`, origin: `http://127.0.0.1:${ro.web.port}` })).status, 405)
    } finally { await ro.web.close(); ro.board.close() }
  } finally { await w.web.close(); w.board.close() }
})

test("proposal confirmation validates the exact payload and target and queues once", async () => {
  const w = await writable()
  const propose = (now = new Date()) => new ChatStore(w.boardDir).propose(w.board, {
    action: "approve", fields: { id: w.id }, title: "Approve", steps: ["Review the record"],
  }, now)
  try {
    const expired = propose(new Date(Date.now() - 86_400_001))
    const current = propose()
    const stale = propose()
    const confirm = (proposal: typeof current, fields = proposal.fields) => w.post({ action: proposal.action, ...fields, via: "web", proposalId: proposal.id })
    assert.equal(JSON.parse((await confirm(expired)).body).error, "expired")
    assert.equal((await confirm(current, { ...current.fields, note: "Different" })).status, 409)
    assert.equal((await confirm(current)).status, 202)
    assert.equal(w.item(w.inbox()[0]!).proposalId, current.id)
    assert.equal((await confirm(current)).status, 409)
    await drainInbox(w.board, w.boardDir)
    assert.equal((await confirm(current)).status, 409)
    assert.equal(JSON.parse((await confirm(stale)).body).error, "stale_proposal")
    assert.equal((await w.post({ action: "file", kind: "decision", title: "A decision", domain: "code", refs: [w.id] })).status, 202)
    const file = w.item(w.inbox()[0]!)
    assert.equal(file.args.domain, "engineering"); assert.deepEqual(file.args.refs, [w.id])
  } finally { await w.web.close(); w.board.close() }
})

test("chat uses the authenticated web API; read-only refuses chat and proposal writes", async () => {
  const w = await writable()
  const authorization = `Bearer ${w.web.token}`
  const post = (text: string, extra: Record<string, string> = {}) => {
    const body = JSON.stringify({ text })
    return call(w.web.port, "POST", "/api/chat", { authorization, origin: w.origin, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...extra }, body)
  }
  try {
    assert.equal((await call(w.web.port, "GET", "/api/chat")).status, 401)
    const emptyChat = JSON.parse((await call(w.web.port, "GET", "/api/chat", { authorization })).body)
    assert.deepEqual(emptyChat, { session: "primary", messages: [], proposals: [], suggestions: emptyChat.suggestions, turn: { status: "idle" }, write: true })
    for (const [headers, status] of [
      [{ authorization: "wrong" }, 401], [{ origin: "http://example.test" }, 403],
      [{ "sec-fetch-site": "cross-site" }, 403], [{ "content-type": "text/plain" }, 415],
    ] as const) assert.equal((await post("hello", headers)).status, status)
    assert.equal((await post("a".repeat(9000))).status, 413)
    assert.equal((await post("a\rb")).status, 400); assert.equal((await post("🌱".repeat(2001))).status, 400)
    const response = await post("private question")
    assert.equal(response.status, 202)
    const { requestId } = JSON.parse(response.body)
    const { messages } = JSON.parse((await call(w.web.port, "GET", "/api/chat", { authorization })).body)
    assert.deepEqual(messages.map(({ id, role, text, pending }: { id: string; role: string; text: string; pending: boolean }) => ({ id, role, text, pending })), [
      { id: requestId, role: "user", text: "private question", pending: true },
    ])
    assert.equal((await post("🌱".repeat(2000))).status, 202)
    let rateStatus = 0
    for (let i = 0; i < 30; i++) rateStatus = (await post("another question")).status
    assert.equal(rateStatus, 429)
  } finally { await w.web.close(); w.board.close() }
  const ro = await writable(false)
  try {
    const auth = `Bearer ${ro.web.token}`
    assert.equal(JSON.parse((await call(ro.web.port, "GET", "/api/chat", { authorization: auth })).body).write, false)
    assert.equal((await call(ro.web.port, "POST", "/api/chat", { authorization: auth, origin: ro.origin })).status, 403)
    assert.equal((await ro.post({ action: "runner_stop", via: "web", proposalId: "1234567890abcdef" })).status, 403)
  } finally { await ro.web.close(); ro.board.close() }
})

test("rejected inbox retry and dismiss stay on that file and refuse read-only and other paths", async () => {
  const w = await writable()
  try {
    const id = "dddddddddddddddd"
    const bad = "eeeeeeeeeeeeeeee"
    const rejected = join(w.boardDir, "inbox", "rejected")
    mkdirSync(rejected, { recursive: true })
    const name = "20260601T120000000Z-dddddddddddddddd.json"
    writeFileSync(join(rejected, name), JSON.stringify({
      version: 1, id, created_at: "2026-06-01T12:00:00.000Z", by: { user: "u" },
      action: "requeue", args: { id: w.id, note: "again" },
      error: { code: "stale_approval", message: "too late", next: "Open the card again." },
    }) + "\n")
    writeFileSync(join(rejected, "bad.json"), JSON.stringify({ id: bad, error: { code: "x", message: "no" } }) + "\n")
    writeFileSync(join(w.boardDir, "inbox", "20260601T120100000Z-eeeeeeeeeeeeeeee.json"), "not-json")
    const sentinel = join(w.dir, "sentinel.txt")
    writeFileSync(sentinel, "keep")
    const headers = { authorization: `Bearer ${w.web.token}`, origin: w.origin }
    const hit = (method: string, path: string) => call(w.web.port, method, path, headers)
    const overlay = JSON.parse((await call(w.web.port, "GET", "/api/inbox", { authorization: `Bearer ${w.web.token}` })).body) as { items: { state: string; requestId: string; file?: string; path?: string; createdAt?: string; action?: string; error?: { code: string; message: string; next?: string } }[] }
    const refused = overlay.items.find((i) => i.state === "refused" && i.requestId === id)!
    assert.equal(refused.file, name); assert.equal(refused.path, `.board/inbox/rejected/${name}`)
    assert.equal(refused.createdAt, "2026-06-01T12:00:00.000Z"); assert.equal(refused.action, "requeue")
    assert.deepEqual(refused.error, { code: "stale_approval", message: "too late", next: "Open the card again." })
    assert.ok(overlay.items.find((i) => i.state === "unreadable"))
    rmSync(join(w.boardDir, "inbox", "20260601T120100000Z-eeeeeeeeeeeeeeee.json"))
    assert.equal((await hit("POST", "/api/inbox/rejected/..%2f..%2fsentinel.txt/retry")).status, 400)
    assert.equal((await hit("DELETE", "/api/inbox/rejected/..%2f..%2fsentinel.txt")).status, 400)
    assert.equal(readFileSync(sentinel, "utf8"), "keep")
    assert.equal((await hit("POST", `/api/inbox/rejected/${"ab".repeat(8)}/retry`)).status, 404)
    assert.equal((await hit("POST", `/api/inbox/rejected/${bad}/retry`)).status, 409)
    assert.equal((await hit("POST", `/api/inbox/rejected/${id}/retry`)).status, 200)
    assert.equal(existsSync(join(rejected, name)), false)
    const waiting = readdirSync(join(w.boardDir, "inbox")).filter((e) => e.endsWith(".json"))
    assert.equal(waiting.length, 1)
    const queued = JSON.parse(readFileSync(join(w.boardDir, "inbox", waiting[0]!), "utf8"))
    assert.equal(queued.action, "requeue"); assert.deepEqual(queued.args, { id: w.id, note: "again" }); assert.equal(queued.error, undefined)
    writeFileSync(join(rejected, name), JSON.stringify({
      version: 1, id, created_at: "2026-06-01T12:00:00.000Z", by: { user: "u" },
      action: "requeue", args: { id: w.id }, error: { code: "x", message: "no" },
    }) + "\n")
    assert.equal((await hit("DELETE", `/api/inbox/rejected/${id}`)).status, 200)
    assert.equal(existsSync(join(rejected, name)), false)
    assert.equal((await hit("DELETE", `/api/inbox/rejected/${id}`)).status, 404)
    const ro = await writable(false)
    try {
      const roHeaders = { authorization: `Bearer ${ro.web.token}`, origin: `http://127.0.0.1:${ro.web.port}` }
      assert.equal((await call(ro.web.port, "POST", `/api/inbox/rejected/${id}/retry`, roHeaders)).status, 405)
      assert.equal((await call(ro.web.port, "DELETE", `/api/inbox/rejected/${id}`, roHeaders)).status, 405)
    } finally { await ro.web.close(); ro.board.close() }
    assert.equal((await call(w.web.port, "POST", `/api/inbox/rejected/${id}/retry`, { authorization: `Bearer ${w.web.token}` })).status, 403)
  } finally { await w.web.close(); w.board.close() }
})
