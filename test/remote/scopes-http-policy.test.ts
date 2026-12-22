import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import type { IncomingMessage } from "node:http"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../../src/config.ts"
import { pendingHash } from "../../src/inbox.ts"
import { Board, stepLabel } from "../../src/store.ts"
import { parseRemote } from "../../src/web/remote/config.ts"
import { addDevice } from "../../src/web/remote/devices.ts"
import { isSecureDecisionTransport } from "../../src/web/remote/host.ts"
import { startWeb } from "../../src/web/server.ts"
import { shellLeaseRegistry, tmpProject } from "../helpers.ts"

const TMP = process.env.TMPDIR || "/tmp"
const VERSION = "0.13.0-test"
const TS_HOST = "mac.tail.ts.net"

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string }
type Caps = { write: boolean; decide: boolean; http_decisions: boolean }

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

function remoteBlock(lines: string[]): string {
  return `\nremote:\n${lines.map((line) => `  ${line}`).join("\n")}\n`
}

function seed(dir: string) {
  const boardDir = join(dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const gateOf = (title: string, plan: string, rev: string) => {
    const row = board.file({ kind: "spec_row", title }, "planner")
    board.claim("planner", { session: plan, model: "anthropic/claude-opus-5-5", agent: "planner" }, row.id)
    board.submit(plan, row.id, { summary: "draft" })
    board.claim("reviewer", { session: rev, model: "openai/gpt-6.2-sol", agent: "reviewer" }, row.id)
    board.verify(rev, row.id, { verdict: "accept" })
    const rec = board.get(row.id)
    return {
      id: row.id,
      seen: { phase: rec.run.phase, step: stepLabel(rec.flow[rec.run.pos]) ?? "", pendingHash: pendingHash(rec) },
    }
  }
  const approve = gateOf("Approve me", "s-plan-a", "s-rev-a")
  const reject = gateOf("Reject me", "s-plan-b", "s-rev-b")
  const parent = board.file({ kind: "spec_row", title: "Parent" }, "planner")
  board.claim("planner", { session: "s-plan-c", model: "anthropic/claude-opus-5-5", agent: "planner" }, parent.id)
  board.submit("s-plan-c", parent.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-c", model: "openai/gpt-6.2-sol", agent: "reviewer" }, parent.id)
  board.verify("s-rev-c", parent.id, { verdict: "accept" })
  board.decide(parent.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, parent.id)
  const task = board.file({ kind: "task", title: "Ask", cites: [parent.id] }, "planner")
  board.submit("s-split", parent.id, { summary: "tasks" })
  board.claim("builder", { session: "s-b", model: "openai/gpt-6.2-sol", agent: "builder" }, task.id)
  board.block("s-b", task.id, "question", "Which store?", "technical")
  board.release("s-b", task.id, "waiting for an answer")
  board.close()
  return { approve, reject, askId: task.id }
}

async function setup(remote?: string) {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const cards = seed(p.dir)
  if (remote) {
    const cfg = join(p.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8") + remote)
  }
  const stateDir = mkdtempSync(join(TMP, "openboard-s4-"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: VERSION, stateDir, registryParent: shellLeaseRegistry() })
  return {
    dir: p.dir,
    cards,
    ...web,
    async done() {
      await web.close()
      rmSync(stateDir, { recursive: true, force: true })
    },
  }
}

function send(port: number, method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body === undefined ? undefined : JSON.stringify(body)
  return call(port, path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(raw ? { "Content-Type": "application/json" } : {}), ...headers },
    body: raw,
  })
}

function assertErr(res: Res, error: string) {
  assert.equal(res.status, 403)
  assert.equal(res.headers["cache-control"], "no-store")
  assert.deepEqual(JSON.parse(res.body), { error })
}

function assertQueued(res: Res) {
  assert.equal(res.status, 202)
  assert.equal(typeof (JSON.parse(res.body) as { queued?: unknown }).queued, "string")
}

function caps(res: Res): Caps {
  assert.equal(res.status, 200)
  return (JSON.parse(res.body) as { capabilities: Caps }).capabilities
}

function transport(headers: Record<string, string>, socket: { encrypted?: boolean; remoteAddress?: string }) {
  return isSecureDecisionTransport({ headers, socket } as IncomingMessage, [TS_HOST])
}

test("parseRemote accepts allow_http_decisions and rejects bad values and unknown keys", () => {
  assert.deepEqual(parseRemote(undefined), { hosts: [], allow_http_decisions: false })
  assert.deepEqual(parseRemote({}), { hosts: [], allow_http_decisions: false })
  assert.deepEqual(parseRemote({ hosts: [TS_HOST] }), { hosts: [TS_HOST], allow_http_decisions: false })
  assert.equal(parseRemote({ allow_http_decisions: true }).allow_http_decisions, true)
  assert.equal(parseRemote({ allow_http_decisions: false }).allow_http_decisions, false)
  assert.throws(() => parseRemote({ allow_http_decisions: "yes" }), /allow_http_decisions/)
  assert.throws(() => parseRemote({ allow_http_decisions: 1 }), /allow_http_decisions/)
  assert.throws(() => parseRemote({ extra: true }), /remote\.extra/)
})

test("isSecureDecisionTransport trusts TLS and a single loopback Tailscale https hop", () => {
  assert.equal(transport({}, { encrypted: true, remoteAddress: "203.0.113.9" }), true)
  assert.equal(transport({ host: TS_HOST, "x-forwarded-proto": "https" }, { remoteAddress: "127.0.0.1" }), true)
  assert.equal(transport({ host: TS_HOST, "x-forwarded-proto": "https" }, { encrypted: false, remoteAddress: "203.0.113.9" }), false)
  assert.equal(transport({ host: "127.0.0.1:9", "x-forwarded-proto": "https" }, { remoteAddress: "127.0.0.1" }), false)
  assert.equal(transport({ host: TS_HOST, "x-forwarded-proto": "http, https" }, { remoteAddress: "127.0.0.1" }), false)
  assert.equal(transport({ host: TS_HOST, "x-forwarded-proto": "https", forwarded: "proto=http" }, { remoteAddress: "127.0.0.1" }), false)
})

test("a read device token cannot write or decide and can revoke itself over plain HTTP", async () => {
  const web = await setup()
  try {
    const dev = addDevice(web.dir, { name: "Phone", platform: "ios", access: "read" }, { stateDir: web.stateDir })
    const origin = `http://127.0.0.1:${web.port}`
    const got = caps(await send(web.port, "GET", "/api/instance", dev.token))
    assert.equal(got.write, false)
    assert.equal(got.decide, false)
    for (const path of ["/api/chat", "/api/attachments/storage", "/api/snapshot"]) {
      const res = await send(web.port, "GET", path, dev.token)
      assert.equal(res.status, 200)
      assert.equal((JSON.parse(res.body) as { write: boolean }).write, false)
    }
    const headers = { Origin: origin }
    const bodies: Array<[string, string, unknown]> = [
      ["POST", "/api/action", { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }],
      ["POST", "/api/action", { action: "reject", id: web.cards.reject.id, seen: web.cards.reject.seen, note: "no" }],
      ["POST", "/api/action", { action: "answer", id: web.cards.askId, text: "SQLite." }],
      ["POST", "/api/action", { action: "file", kind: "task", title: "Nope" }],
      ["POST", "/api/action", { action: "requeue", id: web.cards.askId, note: "later" }],
      ["PUT", "/api/settings", { changes: [] }],
      ["POST", "/api/settings/pause", {}],
      ["POST", "/api/chat", { text: "hi" }],
      ["PUT", "/api/attachment", { id: web.cards.askId }],
      ["POST", "/api/attachments/commit", { commit: false }],
    ]
    for (const [method, path, body] of bodies) assertErr(await send(web.port, method, path, dev.token, body, headers), "scope")
    assertErr(await send(web.port, "DELETE", "/api/inbox/abc", dev.token, undefined, headers), "scope")
    const revoked = await send(web.port, "POST", "/api/devices/self/revoke", dev.token)
    assert.equal(revoked.status, 200)
    assert.deepEqual(JSON.parse(revoked.body), { revoked: true })
  } finally { await web.done() }
})

test("a decide token over plain HTTP is read-only for decisions unless allow_http_decisions is set", async () => {
  const web = await setup()
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const origin = `http://127.0.0.1:${web.port}`
    const got = caps(await send(web.port, "GET", "/api/instance", dev.token))
    assert.equal(got.write, false)
    assert.equal(got.decide, false)
    assert.equal(got.http_decisions, false)
    const headers = { Origin: origin }
    for (const body of [
      { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen },
      { action: "reject", id: web.cards.reject.id, seen: web.cards.reject.seen, note: "no" },
      { action: "answer", id: web.cards.askId, text: "SQLite." },
    ]) assertErr(await send(web.port, "POST", "/api/action", dev.token, body, headers), "http_read_only")
    for (const body of [
      { action: "file", kind: "task", title: "Nope" },
      { action: "edit", id: web.cards.askId },
      { action: "requeue", id: web.cards.askId, note: "later" },
      { action: "cancel", id: web.cards.askId, note: "stop" },
      { action: "choose", id: web.cards.askId, option: "a", hash: "ab" },
      { action: "overrule", id: web.cards.askId, ref: 1, text: "No." },
      { action: "proposal_reject", proposalId: "p-1", via: "web" },
      { action: "runner_resume", role: "builder" },
      { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen, proposalId: "p-1", via: "web" },
    ]) assertErr(await send(web.port, "POST", "/api/action", dev.token, body, headers), "scope")
    for (const [method, path, body] of [
      ["PUT", "/api/settings", { changes: [] }],
      ["POST", "/api/settings/pause", {}],
      ["POST", "/api/chat", { text: "hi" }],
      ["PUT", "/api/attachment", { id: web.cards.askId }],
      ["POST", "/api/attachments/commit", { commit: false }],
    ] as const) assertErr(await send(web.port, method, path, dev.token, body, headers), "scope")
    assertErr(await send(web.port, "DELETE", "/api/inbox/abc", dev.token, undefined, headers), "scope")
    const revoked = await send(web.port, "POST", "/api/devices/self/revoke", dev.token)
    assert.equal(revoked.status, 200)
    assert.deepEqual(JSON.parse(revoked.body), { revoked: true })
  } finally { await web.done() }
})

test("a decide token can approve, reject, and answer over Tailscale HTTPS and nothing else", async () => {
  const web = await setup(remoteBlock([`hosts:`, `  - ${JSON.stringify(TS_HOST)}`]))
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const headers = { Host: TS_HOST, "X-Forwarded-Proto": "https", Origin: `https://${TS_HOST}` }
    const got = caps(await send(web.port, "GET", "/api/instance", dev.token, undefined, { Host: TS_HOST, "X-Forwarded-Proto": "https" }))
    assert.equal(got.write, false)
    assert.equal(got.decide, true)
    assert.equal(got.http_decisions, false)
    for (const body of [
      { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen },
      { action: "reject", id: web.cards.reject.id, seen: web.cards.reject.seen, note: "no" },
      { action: "answer", id: web.cards.askId, text: "SQLite." },
    ]) assertQueued(await send(web.port, "POST", "/api/action", dev.token, body, headers))
    for (const body of [
      { action: "file", kind: "task", title: "Nope" },
      { action: "requeue", id: web.cards.askId, note: "later" },
      { action: "choose", id: web.cards.askId, option: "a", hash: "ab" },
    ]) assertErr(await send(web.port, "POST", "/api/action", dev.token, body, headers), "scope")
    assertErr(await send(web.port, "PUT", "/api/settings", dev.token, { changes: [] }, headers), "scope")
    assertErr(await send(web.port, "POST", "/api/chat", dev.token, { text: "hi" }, headers), "scope")
    assertErr(await send(web.port, "PUT", "/api/attachment", dev.token, { id: web.cards.askId }, headers), "scope")
    const spoofed = await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, { ...headers, "X-Forwarded-Proto": "http, https" })
    assert.equal(spoofed.status, 403)
    const evil = await send(web.port, "POST", "/api/action", dev.token, { action: "answer", id: web.cards.askId, text: "SQLite." }, { ...headers, Origin: "https://evil.example" })
    assert.equal(evil.status, 403)
  } finally { await web.done() }
})

test("allow_http_decisions lets a decide token decide on plain HTTP until config reload clears it", async () => {
  const web = await setup(remoteBlock(["allow_http_decisions: true"]))
  try {
    const dev = addDevice(web.dir, { name: "Tablet", platform: "android", access: "decide" }, { stateDir: web.stateDir })
    const headers = { Origin: `http://127.0.0.1:${web.port}` }
    const got = caps(await send(web.port, "GET", "/api/instance", dev.token))
    assert.equal(got.write, false)
    assert.equal(got.decide, true)
    assert.equal(got.http_decisions, true)
    for (const body of [
      { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen },
      { action: "reject", id: web.cards.reject.id, seen: web.cards.reject.seen, note: "no" },
      { action: "answer", id: web.cards.askId, text: "SQLite." },
    ]) assertQueued(await send(web.port, "POST", "/api/action", dev.token, body, headers))
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "file", kind: "task", title: "Nope" }, headers), "scope")
    assertErr(await send(web.port, "PUT", "/api/settings", dev.token, { changes: [] }, headers), "scope")
    assertErr(await send(web.port, "POST", "/api/chat", dev.token, { text: "hi" }, headers), "scope")
    const cfg = join(web.dir, ".board", "config.yaml")
    writeFileSync(cfg, readFileSync(cfg, "utf8").replace("allow_http_decisions: true", "allow_http_decisions: false"))
    assertErr(await send(web.port, "POST", "/api/action", dev.token, { action: "approve", id: web.cards.approve.id, seen: web.cards.approve.seen }, headers), "http_read_only")
  } finally { await web.done() }
})
