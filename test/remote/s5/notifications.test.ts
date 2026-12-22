import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../../../src/config.ts"
import { Board } from "../../../src/store.ts"
import { addDevice } from "../../../src/web/remote/devices.ts"
import { revokeDeviceById } from "../../../src/web/remote/devices/store.ts"
import { startWeb } from "../../../src/web/server.ts"
import { shellLeaseRegistry, tmpProject } from "../../helpers.ts"

const TMP = process.env.TMPDIR || "/tmp"
const VERSION = "0.13.0-test"

const CANARIES = [
  "CANARY_SECRET_TITLE_901",
  "CANARY_SECRET_BODY_902",
  "CANARY_SECRET_QUESTION_903",
  "CANARY_SECRET_BLOCK_REASON_904",
  "CANARY_SECRET_SUSPEND_905",
  "CANARY_SECRET_FAIL_MSG_906",
]

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function call(port: number, path: string, opts: { method?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c: Buffer) => chunks.push(c))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

function seedEvents(dir: string) {
  const boardDir = join(dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const row = board.file({ kind: "spec_row", title: CANARIES[0]!, body: CANARIES[1]! }, "planner")
  board.claim("planner", { session: "s-p", model: "anthropic/claude-opus-5-5", agent: "planner" }, row.id)
  board.submit("s-p", row.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-r", model: "openai/gpt-6.2-sol", agent: "reviewer" }, row.id)
  board.verify("s-r", row.id, { verdict: "accept" })
  const approvalSeq = board.events.at(-1)!.seq

  const parent = board.file({ kind: "spec_row", title: "Parent " + CANARIES[0]! }, "planner")
  board.claim("planner", { session: "s-p2", model: "anthropic/claude-opus-5-5", agent: "planner" }, parent.id)
  board.submit("s-p2", parent.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-r2", model: "openai/gpt-6.2-sol", agent: "reviewer" }, parent.id)
  board.verify("s-r2", parent.id, { verdict: "accept" })
  board.decide(parent.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, parent.id)
  const task = board.file({ kind: "task", title: "Secret task " + CANARIES[0]!, cites: [parent.id] }, "planner")
  const task2 = board.file({ kind: "task", title: "Secret task 2 " + CANARIES[0]!, cites: [parent.id] }, "planner")
  board.submit("s-split", parent.id, { summary: "tasks" })
  board.claim("builder", { session: "s-b", model: "openai/gpt-6.2-sol", agent: "builder" }, task.id)
  board.block("s-b", task.id, "question", CANARIES[2]!, "technical")
  const questionSeq = board.events.at(-1)!.seq
  board.claim("builder", { session: "s-b2", model: "openai/gpt-6.2-sol", agent: "builder" }, task2.id)
  board.block("s-b2", task2.id, "conflict", CANARIES[3]!)
  const blockedSeq = board.events.at(-1)!.seq
  board.note("runner_suspended", { role: "builder", reason: CANARIES[4]! })
  const suspendSeq = board.events.at(-1)!.seq
  board.note("runner_stopped", { role: "builder", session: "s-b", outcome: "failed", reason: CANARIES[5]! })
  const failSeq = board.events.at(-1)!.seq
  board.note("runner_breaker_tripped", { role: "builder", reason: CANARIES[5]! })
  const breakerSeq = board.events.at(-1)!.seq
  const lastSeq = board.events.at(-1)!.seq
  board.close()
  return { cardIds: [row.id, task.id, task2.id], approvalSeq, questionSeq, blockedSeq, suspendSeq, failSeq, breakerSeq, lastSeq }
}

async function setup() {
  const p = tmpProject()
  const init = p.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const seeded = seedEvents(p.dir)
  const stateDir = mkdtempSync(join(TMP, "openboard-s5-notif-"))
  const web = await startWeb({
    root: p.dir,
    host: "127.0.0.1",
    port: 0,
    write: true,
    version: VERSION,
    stateDir,
    registryParent: shellLeaseRegistry(),
  })
  return {
    dir: p.dir,
    seeded,
    ...web,
    async done() {
      await web.close()
      rmSync(stateDir, { recursive: true, force: true })
    },
  }
}

test("S5 notifications: capabilities.notifications, auth, tiers 0/1/2, since cursor, and zero card text leakage", async () => {
  const env = await setup()
  try {
    const devRead = addDevice(env.dir, { name: "Phone Read", platform: "ios", access: "read" }, { stateDir: env.stateDir })
    const devDecide = addDevice(env.dir, { name: "Phone Decide", platform: "ios", access: "decide" }, { stateDir: env.stateDir })
    const devRevoked = addDevice(env.dir, { name: "Phone Old", platform: "ios", access: "read" }, { stateDir: env.stateDir })
    await revokeDeviceById(env.dir, devRevoked.device.id, { stateDir: env.stateDir })

    // Instance advertises capabilities.notifications: true
    const inst = await call(env.port, "/api/instance", { headers: { Authorization: `Bearer ${devRead.token}` } })
    assert.equal(inst.status, 200)
    assert.equal((JSON.parse(inst.body) as { capabilities: { notifications: boolean } }).capabilities.notifications, true)

    // Unauthenticated & revoked rejected
    assert.equal((await call(env.port, "/api/notifications")).status, 401)
    const rev = await call(env.port, "/api/notifications", { headers: { Authorization: `Bearer ${devRevoked.token}` } })
    assert.equal(rev.status, 401)
    assert.deepEqual(JSON.parse(rev.body), { error: "revoked" })

    // Non-GET/HEAD method rejected
    const postRes = await call(env.port, "/api/notifications", { method: "POST", headers: { Authorization: `Bearer ${devRead.token}` } })
    assert.equal(postRes.status, 405)

    // Tier 0 returns empty items and zero counts
    const t0 = await call(env.port, "/api/notifications?since=0&tier=0", { headers: { Authorization: `Bearer ${devRead.token}` } })
    assert.equal(t0.status, 200)
    assert.equal(t0.headers["cache-control"], "no-store")
    const b0 = JSON.parse(t0.body) as { tier: number; cursor: number; counts: { needs_you: number; problems: number; total: number }; items: unknown[] }
    assert.equal(b0.tier, 0)
    assert.equal(b0.cursor, env.seeded.lastSeq)
    assert.deepEqual(b0.counts, { needs_you: 0, problems: 0, total: 0 })
    assert.deepEqual(b0.items, [])

    // Tier 1 returns only needs_you events (approval + question), no problems
    const t1 = await call(env.port, "/api/notifications?since=0&tier=1", { headers: { Authorization: `Bearer ${devRead.token}` } })
    assert.equal(t1.status, 200)
    const b1 = JSON.parse(t1.body) as { tier: number; counts: { needs_you: number; problems: number; total: number }; items: { seq: number; tier: number; kind: string; category: string; ts: string }[] }
    assert.equal(b1.tier, 1)
    assert.equal(b1.counts.problems, 0)
    assert.ok(b1.items.length >= 2)
    assert.ok(b1.items.every((item) => item.tier === 1 && item.category === "needs_you"))
    assert.ok(b1.items.some((item) => item.kind === "approval_needed"))
    assert.ok(b1.items.some((item) => item.kind === "question_open"))

    // Tier 2 (default) returns both needs_you and problem events, with zero card text / card id leakage
    const t2 = await call(env.port, "/api/notifications?since=0", { headers: { Authorization: `Bearer ${devDecide.token}` } })
    assert.equal(t2.status, 200)
    for (const canary of [...CANARIES, ...env.seeded.cardIds]) {
      assert.equal(t2.body.includes(canary), false, `must not leak ${canary}`)
    }
    const b2 = JSON.parse(t2.body) as { version: number; tier: number; cursor: number; has_more: boolean; counts: { needs_you: number; problems: number; total: number }; items: Record<string, unknown>[] }
    assert.equal(b2.version, 1)
    assert.equal(b2.tier, 2)
    assert.equal(b2.has_more, false)
    assert.equal(b2.cursor, env.seeded.lastSeq)
    assert.ok(b2.counts.needs_you >= 2)
    assert.ok(b2.counts.problems >= 4)
    assert.equal(b2.counts.total, b2.items.length)
    for (const item of b2.items) {
      assert.deepEqual(Object.keys(item).sort(), ["category", "kind", "seq", "tier", "ts"])
    }

    // Cursor pagination with limit=2 walks all items without gaps or duplicates
    const p1 = await call(env.port, "/api/notifications?since=0&limit=2", { headers: { Authorization: `Bearer ${devRead.token}` } })
    const bp1 = JSON.parse(p1.body) as { cursor: number; has_more: boolean; items: { seq: number }[] }
    assert.equal(bp1.items.length, 2)
    assert.equal(bp1.has_more, true)
    assert.equal(bp1.cursor, bp1.items[1]!.seq)

    const p2 = await call(env.port, `/api/notifications?since=${bp1.cursor}&limit=50`, { headers: { Authorization: `Bearer ${devRead.token}` } })
    const bp2 = JSON.parse(p2.body) as { cursor: number; has_more: boolean; items: { seq: number }[] }
    assert.equal(bp2.has_more, false)
    assert.equal(bp2.cursor, env.seeded.lastSeq)
    assert.deepEqual([...bp1.items, ...bp2.items].map((i) => i.seq), b2.items.map((i) => i.seq))

    // ISO timestamp since filter works
    const futureRes = await call(env.port, "/api/notifications?since=2099-01-01T00:00:00.000Z", { headers: { Authorization: `Bearer ${devRead.token}` } })
    assert.equal(futureRes.status, 200)
    assert.deepEqual((JSON.parse(futureRes.body) as { items: unknown[] }).items, [])

    // Polling with since=lastSeq returns empty
    const emptyRes = await call(env.port, `/api/notifications?since=${env.seeded.lastSeq}`, { headers: { Authorization: `Bearer ${devRead.token}` } })
    assert.equal(emptyRes.status, 200)
    assert.deepEqual((JSON.parse(emptyRes.body) as { items: unknown[] }).items, [])

    // Invalid query params return 400
    for (const qs of ["since=abc", "since=-1", "tier=3", "tier=abc", "limit=0", "limit=999"]) {
      const bad = await call(env.port, `/api/notifications?${qs}`, { headers: { Authorization: `Bearer ${devRead.token}` } })
      assert.equal(bad.status, 400, qs)
    }

    // HEAD works
    const head = await call(env.port, "/api/notifications", { method: "HEAD", headers: { Authorization: `Bearer ${devRead.token}` } })
    assert.equal(head.status, 200)
    assert.equal(head.body, "")
  } finally {
    await env.done()
  }
})
