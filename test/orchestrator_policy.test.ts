import assert from "node:assert/strict"
import http from "node:http"
import { test } from "node:test"
import { ChatStore } from "../src/chat.ts"
import { boardHealth, boardNext } from "../src/health.ts"
import { drainInbox } from "../src/inbox.ts"
import { BoardError } from "../src/store.ts"
import { codeOf, tmpBoard, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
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

test("confirming a proposal after expiresAt is refused and the chat payload says expired", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const board = (await import("../src/store.ts")).Board.open(p.log, (await import("../src/config.ts")).loadConfig(p.dir + "/.board"))
  try {
    const filed = board.file({ kind: "decision", title: "Keep" }, "owner")
    const chat = new ChatStore(p.dir + "/.board")
    const proposal = chat.propose(board, {
      action: "requeue", fields: { id: filed.id }, title: "Requeue", steps: ["Send it back"],
    }, new Date(Date.now() - 86_400_001))
    const auth = { authorization: `Bearer ${web.token}` }
    const view = JSON.parse((await call(web.port, "GET", "/api/chat", auth)).body)
    assert.equal(view.proposals.find((row: { id: string }) => row.id === proposal.id).state, "expired")
    const body = JSON.stringify({ action: proposal.action, ...proposal.fields, via: "web", proposalId: proposal.id })
    const origin = `http://127.0.0.1:${web.port}`
    const confirmed = await call(web.port, "POST", "/api/action", {
      ...auth, origin, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
    }, body)
    assert.equal(confirmed.status, 409)
    assert.equal(JSON.parse(confirmed.body).error, "expired")
  } finally { await web.close(); board.close() }
})

test("the seventh proposal in a turn is refused and an owner message resets the count", () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  const now = new Date("2026-06-01T00:00:00.000Z")
  const one = (title: string) => chat.propose(t.board, {
    action: "runner_stop", fields: {}, title, steps: ["Stop the runner"],
  }, now)
  try {
    for (let n = 1; n <= 6; n++) one(`Stop ${n}`)
    const refused = codeOf(() => one("Stop 7"))
    assert.equal(refused, "proposal_limit")
    try { one("Stop 7") } catch (error) {
      assert.match((error as BoardError).message, /6/)
    }
    chat.message("user", "continue", now)
    one("Stop again")
    assert.equal(chat.read().proposals.length, 7)
  } finally { t.board.close() }
})

test("a proposal targets one card and does not keep an ids list", () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  const now = new Date("2026-06-01T00:00:00.000Z")
  try {
    const first = t.board.file({ kind: "decision", title: "One" }, "owner")
    const second = t.board.file({ kind: "decision", title: "Two" }, "owner")
    const proposal = chat.propose(t.board, {
      action: "cancel", fields: { id: first.id, ids: [second.id], note: "duplicate" },
      title: "Cancel one", steps: ["Cancel the first"],
    }, now)
    assert.equal(proposal.fields.id, first.id)
    assert.equal(Object.hasOwn(proposal.fields, "ids"), false)
    assert.deepEqual(proposal.steps, ["Cancel the first"])
  } finally { t.board.close() }
})

test("an owner web cancel without a proposal still queues and applies", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const { Board } = await import("../src/store.ts")
  const { loadConfig } = await import("../src/config.ts")
  const board = Board.open(p.log, loadConfig(p.dir + "/.board"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  try {
    const filed = board.file({ kind: "decision", title: "Drop" }, "owner")
    const body = JSON.stringify({ action: "cancel", id: filed.id, note: "not needed" })
    const origin = `http://127.0.0.1:${web.port}`
    const posted = await call(web.port, "POST", "/api/action", {
      authorization: `Bearer ${web.token}`, origin, "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
    }, body)
    assert.equal(posted.status, 202)
    assert.equal(JSON.parse(posted.body).error, undefined)
    await drainInbox(board, p.dir + "/.board")
    assert.equal(board.get(filed.id).status, "cancelled")
  } finally { await web.close(); board.close() }
})

test("proposal_reject records Rejected for a pending proposal and refuses the others", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const { Board } = await import("../src/store.ts")
  const { loadConfig } = await import("../src/config.ts")
  const board = Board.open(p.log, loadConfig(p.dir + "/.board"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const readOnly = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const chat = new ChatStore(p.dir + "/.board")
    const now = new Date()
    const pending = chat.propose(board, { action: "runner_stop", fields: {}, title: "Stop", steps: ["Stop the runner"] }, now)
    const expired = chat.propose(board, { action: "runner_resume", fields: { role: "runner" }, title: "Resume", steps: ["Resume the runner"] }, new Date(now.getTime() - 86_400_001))
    const origin = `http://127.0.0.1:${web.port}`
    const auth = { authorization: `Bearer ${web.token}`, origin, "content-type": "application/json" }
    const post = (port: number, token: string, body: string, host = origin) => call(port, "POST", "/api/action", {
      authorization: `Bearer ${token}`, origin: host, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
    }, body)
    const reject = JSON.stringify({ action: "proposal_reject", proposalId: pending.id, via: "web" })
    const denied = await post(readOnly.port, readOnly.token, reject, `http://127.0.0.1:${readOnly.port}`)
    assert.equal(denied.status, 403)
    const missingVia = JSON.stringify({ action: "proposal_reject", proposalId: pending.id })
    const bad = await post(web.port, web.token, missingVia)
    assert.equal(bad.status, 400)
    const ok = await post(web.port, web.token, reject)
    assert.equal(ok.status, 200)
    assert.equal(JSON.parse(ok.body).state, "Rejected")
    const view = JSON.parse((await call(web.port, "GET", "/api/chat", { authorization: `Bearer ${web.token}` })).body)
    assert.equal(view.proposals.find((row: { id: string }) => row.id === pending.id).state, "Rejected")
    const again = await post(web.port, web.token, reject)
    assert.equal(again.status, 409)
    assert.equal(JSON.parse(again.body).error, "already_queued")
    const late = await post(web.port, web.token, JSON.stringify({ action: "proposal_reject", proposalId: expired.id, via: "web" }))
    assert.equal(late.status, 409)
    assert.equal(JSON.parse(late.body).error, "expired")
    assert.equal(chat.read().resolutions.get(pending.id)?.state, "Rejected")
  } finally { await web.close(); await readOnly.close(); board.close() }
})

test("suggestions are empty after the first message and otherwise at most three from health and next", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const { Board } = await import("../src/store.ts")
  const { loadConfig } = await import("../src/config.ts")
  const board = Board.open(p.log, loadConfig(p.dir + "/.board"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  try {
    const ids: string[] = []
    for (let n = 0; n < 4; n++) ids.push(board.file({ kind: "task", title: `Loose ${n}` }, "owner").id)
    const now = new Date()
    const problemIds = boardHealth(board, now).checks
      .filter((check) => check.state === "warn" || check.state === "fail")
      .flatMap((check) => check.ids ?? [])
      .filter((id) => ids.includes(id))
    const nextIds = boardNext(board, now).map((item) => item.id)
    const allowed = new Set([...problemIds, ...nextIds])
    assert.ok(allowed.size >= 4)
    const auth = { authorization: `Bearer ${web.token}` }
    const open = JSON.parse((await call(web.port, "GET", "/api/chat", auth)).body)
    assert.ok(open.suggestions.length > 0)
    assert.ok(open.suggestions.length <= 3)
    assert.equal(open.suggestions.length, Math.min(3, allowed.size))
    for (const item of open.suggestions) {
      assert.equal(typeof item.title, "string")
      assert.ok(item.title)
      assert.equal(typeof item.action, "string")
      assert.ok(allowed.has(item.fields.id))
    }
    const text = JSON.stringify({ text: "hello" })
    const origin = `http://127.0.0.1:${web.port}`
    assert.equal((await call(web.port, "POST", "/api/chat", {
      ...auth, origin, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)),
    }, text)).status, 202)
    const after = JSON.parse((await call(web.port, "GET", "/api/chat", auth)).body)
    assert.deepEqual(after.suggestions, [])
  } finally { await web.close(); board.close() }
})
