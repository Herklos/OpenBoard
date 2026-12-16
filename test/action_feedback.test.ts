import assert from "node:assert/strict"
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { canonical } from "../src/events.ts"
import { drainInbox } from "../src/inbox.ts"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { A, B, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

type Res = { status: number; body: string }

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}

function inboxNames(boardDir: string): string[] {
  try { return readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json")) } catch { return [] }
}

async function webOn(dir: string, opts: { now?: () => Date; clickMax?: number } = {}) {
  const web = await startWeb({ root: dir, host: "127.0.0.1", port: 0, write: true, now: opts.now, clickMax: opts.clickMax })
  const origin = `http://127.0.0.1:${web.port}`
  const post = (payload: unknown) => {
    const body = JSON.stringify(payload)
    return call(web.port, "POST", "/api/action", {
      authorization: `Bearer ${web.token}`, origin, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
    }, body)
  }
  const record = async (id: string) => {
    const res = await call(web.port, "GET", `/api/record/${id}`, { authorization: `Bearer ${web.token}` })
    return JSON.parse(res.body) as { version: number; id: string }
  }
  return { web, post, record }
}

function openBoard(dir: string) {
  const boardDir = join(dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  return { board, boardDir }
}

test("a repeated clickId is applied once and returns the same body, including when the first is in flight", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { web, post } = await webOn(project.dir)
  const { boardDir } = openBoard(project.dir)
  const clickId = "click-same-01"
  try {
    const first = post({ action: "setup_dismiss", pitch: "One", clickId })
    const second = post({ action: "setup_dismiss", pitch: "Two", clickId })
    const [a, b] = await Promise.all([first, second])
    assert.equal(a.status, b.status)
    assert.equal(a.body, b.body)
    assert.equal(a.status, 202)
    assert.equal(inboxNames(boardDir).length, 1)
    const again = await post({ action: "setup_dismiss", pitch: "Three", clickId })
    assert.equal(again.status, a.status)
    assert.equal(again.body, a.body)
    assert.equal(inboxNames(boardDir).length, 1)
  } finally { await web.close() }
})

test("a duplicate clickId gets the same error when the first request fails", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const chatDir = join(project.dir, ".board", "chat")
  mkdirSync(chatDir, { recursive: true })
  const chatLog = join(chatDir, "primary.ndjson")
  writeFileSync(chatLog, "{\"type\":\"message\"}\n")
  chmodSync(chatLog, 0o000)
  const { web, post } = await webOn(project.dir)
  const clickId = "click-fail-01"
  const payload = { action: "setup_dismiss", pitch: "One", clickId, proposalId: "0123456789abcdef", via: "web" }
  try {
    const first = post(payload)
    const second = post({ ...payload, pitch: "Two" })
    const hung = new Promise<Res[]>((_, reject) => {
      const timer = setTimeout(() => reject(new Error("duplicate click hung")), 1000)
      timer.unref()
    })
    const [a, b] = await Promise.race([Promise.all([first, second]), hung])
    assert.equal(a.status, 500)
    assert.equal(b.status, a.status)
    assert.equal(b.body, a.body)
  } finally { await web.close() }
})

test("different click ids both apply", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { web, post } = await webOn(project.dir)
  const { boardDir } = openBoard(project.dir)
  try {
    const a = await post({ action: "setup_dismiss", pitch: "A", clickId: "click-aaaa" })
    const b = await post({ action: "setup_dismiss", pitch: "B", clickId: "click-bbbb" })
    assert.equal(a.status, 202)
    assert.equal(b.status, 202)
    assert.notEqual(a.body, b.body)
    assert.equal(inboxNames(boardDir).length, 2)
  } finally { await web.close() }
})

test("a clickId expires after 10 minutes", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  let now = Date.parse("2026-12-16T12:00:00.000Z")
  const { web, post } = await webOn(project.dir, { now: () => new Date(now) })
  const { boardDir } = openBoard(project.dir)
  try {
    const first = await post({ action: "setup_dismiss", pitch: "A", clickId: "click-expire" })
    assert.equal(first.status, 202)
    now += 10 * 60 * 1000
    const same = await post({ action: "setup_dismiss", pitch: "B", clickId: "click-expire" })
    assert.equal(same.body, first.body)
    assert.equal(inboxNames(boardDir).length, 1)
    now += 1
    const again = await post({ action: "setup_dismiss", pitch: "C", clickId: "click-expire" })
    assert.equal(again.status, 202)
    assert.notEqual(again.body, first.body)
    assert.equal(inboxNames(boardDir).length, 2)
  } finally { await web.close() }
})

test("click memory is bounded", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { web, post } = await webOn(project.dir, { clickMax: 2 })
  const { boardDir } = openBoard(project.dir)
  try {
    assert.equal((await post({ action: "setup_dismiss", pitch: "1", clickId: "click-old1" })).status, 202)
    assert.equal((await post({ action: "setup_dismiss", pitch: "2", clickId: "click-old2" })).status, 202)
    assert.equal((await post({ action: "setup_dismiss", pitch: "3", clickId: "click-new3" })).status, 202)
    const forgotten = await post({ action: "setup_dismiss", pitch: "1b", clickId: "click-old1" })
    const kept = await post({ action: "setup_dismiss", pitch: "3b", clickId: "click-new3" })
    assert.equal(forgotten.status, 202)
    assert.equal(kept.status, 202)
    assert.equal(inboxNames(boardDir).length, 4)
  } finally { await web.close() }
})

test("a stale baseVersion is refused with 409 and nothing is written", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { board, boardDir, id } = drafted(project.dir)
  const { web, post, record } = await webOn(project.dir)
  const secret = "SECRET_AGENT_TEXT please rewrite the whole spec"
  try {
    const before = await record(id)
    assert.equal(typeof before.version, "number")
    board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
    board.verify("s-rev", id, { verdict: "reject", reason: secret })
    const current = await record(id)
    assert.ok(current.version > before.version)
    const res = await post({
      action: "approve", id, baseVersion: before.version, clickId: "click-stale1",
      seen: { phase: "awaiting_approval", step: "human.approve", pendingHash: "deadbeef" },
    })
    assert.equal(res.status, 409)
    const body = JSON.parse(res.body) as { code: string; cardId: string; version: number; sentence: string }
    assert.equal(body.code, "card_changed")
    assert.equal(body.cardId, id)
    assert.equal(body.version, current.version)
    assert.match(body.sentence, new RegExp(`^Nothing was approved\\. ${id} changed \\d+ s ago: reviewer sent it back to planner\\.draft_spec$`))
    assert.equal(body.sentence.includes(secret), false)
    assert.equal(inboxNames(boardDir).length, 0)
  } finally { await web.close(); board.close() }
})

test("a matching baseVersion applies and a missing baseVersion keeps the old behavior", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { board, boardDir, id } = awaiting(project.dir)
  const { web, post, record } = await webOn(project.dir)
  try {
    const view = await record(id)
    const seenRes = await call(web.port, "GET", "/api/view/needs", { authorization: `Bearer ${web.token}` })
    const seen = (JSON.parse(seenRes.body) as { items: { id: string; seen: unknown }[] }).items.find((item) => item.id === id)!.seen
    const ok = await post({ action: "approve", id, seen, baseVersion: view.version, clickId: "click-match1" })
    assert.equal(ok.status, 202)
    assert.equal(inboxNames(boardDir).length, 1)
    const other = tmpProject()
    assert.equal(other.cli(["init"]).code, 0)
    const held = awaiting(other.dir)
    const second = await webOn(other.dir)
    try {
      const seenRes2 = await call(second.web.port, "GET", "/api/view/needs", { authorization: `Bearer ${second.web.token}` })
      const seen2 = (JSON.parse(seenRes2.body) as { items: { seen: unknown }[] }).items[0]!.seen
      const queued = await second.post({ action: "approve", id: held.id, seen: seen2 })
      assert.equal(queued.status, 202)
      assert.equal(inboxNames(held.boardDir).length, 1)
    } finally { await second.web.close(); held.board.close() }
  } finally { await web.close(); board.close() }
})

test("click is recorded on the journal event and ignored by the fold", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { board, boardDir } = openBoard(project.dir)
  const { web, post } = await webOn(project.dir)
  const clickId = "click-journal"
  try {
    assert.equal((await post({ action: "setup_dismiss", pitch: "Noted", clickId })).status, 202)
    await drainInbox(board, boardDir)
    const applied = board.events.filter((event) => event.data.click === clickId)
    assert.ok(applied.length >= 1)
    assert.equal(canonical(board.snapshotState()).includes(clickId), false)
    const { viewsFromBoard } = await import("../src/views.ts")
    assert.equal(JSON.stringify(viewsFromBoard(board, { now: new Date() })).includes(clickId), false)
  } finally { await web.close(); board.close() }
})

test("a baseVersion that goes stale before apply is refused on the inbox path", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { board, boardDir, id } = awaiting(project.dir)
  const { web, post, record } = await webOn(project.dir)
  const secret = "SECRET_AGENT_TEXT do not copy this note"
  try {
    const view = await record(id)
    const seenRes = await call(web.port, "GET", "/api/view/needs", { authorization: `Bearer ${web.token}` })
    const seen = (JSON.parse(seenRes.body) as { items: { id: string; seen: unknown }[] }).items.find((item) => item.id === id)!.seen
    const queued = await post({ action: "approve", id, seen, baseVersion: view.version, clickId: "click-race01" })
    assert.equal(queued.status, 202)
    board.decide(id, "reject", secret)
    await drainInbox(board, boardDir)
    const rejected = readdirSync(join(boardDir, "inbox", "rejected")).filter((name) => name.endsWith(".json"))
    assert.equal(rejected.length, 1)
    const item = JSON.parse(readFileSync(join(boardDir, "inbox", "rejected", rejected[0]!), "utf8")) as { error: { code: string; message: string; next?: string } }
    assert.equal(item.error.code, "card_changed")
    assert.match(item.error.message, /^Nothing was approved\./)
    assert.equal(item.error.message.includes(secret), false)
    assert.equal(typeof item.error.next, "string")
    assert.equal(board.get(id).run.phase, "held")
  } finally { await web.close(); board.close() }
})

function drafted(dir: string) {
  const { board, boardDir } = openBoard(dir)
  const { id } = board.file({ kind: "spec_row", title: "Needs a decision" }, "planner")
  board.claim("planner", { ...A, session: "s-plan", agent: "planner" })
  board.submit("s-plan", id, { summary: "draft" })
  return { board, boardDir, id }
}

function awaiting(dir: string) {
  const ready = drafted(dir)
  ready.board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
  ready.board.verify("s-rev", ready.id, { verdict: "accept" })
  return ready
}
