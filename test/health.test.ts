import assert from "node:assert/strict"
import http from "node:http"
import { test } from "node:test"
import { boardHealth, boardNext } from "../src/health.ts"
import { TOOLS, runTool } from "../src/tools.ts"
import { viewsFromBoard } from "../src/views.ts"
import { A, B, PASS, built, readyTask, tmpBoard, tmpProject } from "./helpers.ts"

const DAY = 86_400_000
const check = (health: ReturnType<typeof boardHealth>, id: string) => health.checks.find((item) => item.id === id)!

test("board health applies blocked, stalled, failures and release pace, then the worst tag", () => {
  let now = new Date("2026-01-01T00:00:00.000Z")
  const t = tmpBoard(() => now)
  try {
    const young = boardHealth(t.board, now)
    assert.equal(young.tag, "Healthy")
    assert.deepEqual(young.checks.map((item) => item.id), ["blocked", "stalled", "failures", "release"])
    assert.equal(check(young, "blocked").state, "ok")
    assert.equal(check(young, "stalled").state, "ok")
    assert.equal(check(young, "failures").state, "ok")
    assert.equal(check(young, "release").state, "na")
    assert.equal(check(young, "release").sentence, "Not enough history yet")
    assert.equal(check(young, "blocked").ids, undefined)
    const pace = t.board.file({ kind: "release", title: "0.9", fields: { date: "2026-01-20" } }, "owner")
    assert.equal(check(boardHealth(t.board, now), "release").sentence, "Not enough history yet")

    const blocked = t.board.file({ kind: "task", title: "blocker", cites: [] }, "owner")
    const waiting = readyTask(t, "depends")
    t.board.link(waiting, { type: "depends_on", target: blocked.id }, "owner")
    const heldId = readyTask(t, "held")
    t.board.claim("builder", A, heldId)
    t.board.submit(A.session, heldId, { evidence: PASS, commit: "abc1234" })
    t.board.claim("reviewer", B, heldId)
    t.board.verify(B.session, heldId, { verdict: "blocked", reason: "needs a product decision" })
    const blockedHealth = boardHealth(t.board, now)
    const blockedCheck = check(blockedHealth, "blocked")
    assert.equal(blockedCheck.state, "warn")
    assert.ok(blockedCheck.ids?.includes(waiting))
    assert.ok(blockedCheck.ids?.includes(heldId))
    assert.equal(blockedHealth.tag, "At risk")

    now = new Date(now.getTime() + 14 * 60_000)
    assert.equal(check(boardHealth(t.board, now), "stalled").state, "ok")
    t.board.note("runner_started", { role: "builder", session: "ses-stall" })
    now = new Date(now.getTime() + 60_000)
    assert.equal(check(boardHealth(t.board, now), "stalled").state, "ok")
    now = new Date(now.getTime() + 15 * 60_000)
    const stalled = check(boardHealth(t.board, now), "stalled")
    assert.equal(stalled.state, "warn")
    assert.ok(stalled.ids?.includes("ses-stall"))

    const stale = readyTask(t, "stale")
    now = new Date(now.getTime() + 7 * DAY)
    const stalledCards = check(boardHealth(t.board, now), "stalled")
    assert.equal(stalledCards.state, "warn")
    assert.ok(stalledCards.ids?.includes(stale))

    t.board.note("runner_stopped", { role: "builder", session: "ses-old", outcome: "failed" })
    now = new Date(now.getTime() + DAY)
    t.board.note("runner_stopped", { role: "builder", session: "ses-1", outcome: "failed" })
    t.board.note("runner_stopped", { role: "builder", session: "ses-2", outcome: "failed" })
    const warned = boardHealth(t.board, now)
    assert.equal(check(warned, "failures").state, "warn")
    assert.deepEqual(check(warned, "failures").ids, ["ses-1", "ses-2"])
    assert.equal(warned.tag, "At risk")
    t.board.note("runner_stopped", { role: "reviewer", session: "ses-3", outcome: "failed" })
    const failed = boardHealth(t.board, now)
    assert.equal(check(failed, "failures").state, "fail")
    assert.equal(failed.tag, "Unhealthy")

    const late = readyTask(t, "late")
    const early = readyTask(t, "early")
    t.board.link(late, { type: "ships_in", target: pace.id }, "owner")
    t.board.link(early, { type: "ships_in", target: pace.id }, "owner")
    const behindHealth = boardHealth(t.board, now)
    assert.equal(check(behindHealth, "release").state, "warn")
    assert.match(check(behindHealth, "release").sentence, /behind/)
    assert.deepEqual(check(behindHealth, "release").ids, [pace.id])

    const overdue = t.board.file({ kind: "release", title: "0.8", fields: { date: "2026-01-02" } }, "owner")
    const overdueHealth = boardHealth(t.board, now)
    assert.equal(check(overdueHealth, "release").state, "fail")
    assert.match(check(overdueHealth, "release").sentence, /overdue/)
    assert.deepEqual(check(overdueHealth, "release").ids, [overdue.id])
    assert.equal(overdueHealth.tag, "Unhealthy")
  } finally { t.board.close() }
})

test("release pace is na without an active release after a week of journal", () => {
  let now = new Date("2026-02-01T00:00:00.000Z")
  const t = tmpBoard(() => now)
  try {
    t.board.note("server_started", { pid: 1 })
    now = new Date(now.getTime() + 8 * DAY)
    const pace = check(boardHealth(t.board, now), "release")
    assert.equal(pace.state, "na")
    assert.equal(pace.sentence, "No active release")
    assert.equal(boardHealth(t.board, now).tag, "Healthy")
  } finally { t.board.close() }
})

test("a release with finished content is on track once the journal is a week old", () => {
  let now = new Date("2026-01-01T00:00:00.000Z")
  const t = tmpBoard(() => now)
  try {
    t.board.note("server_started", { pid: 1 })
    now = new Date(now.getTime() + 8 * DAY)
    const release = t.board.file({ kind: "release", title: "0.9", fields: { date: "2026-01-20" } }, "owner")
    const id = readyTask(t, "shipped")
    t.board.link(id, { type: "ships_in", target: release.id }, "owner")
    t.board.claim("builder", A, id)
    t.board.submit(A.session, id, { evidence: PASS, commit: "abc1234" })
    t.board.claim("reviewer", B, id)
    t.board.verify(B.session, id, { verdict: "accept" })
    const pace = check(boardHealth(t.board, now), "release")
    assert.equal(pace.state, "ok")
    assert.match(pace.sentence, /on track/)
    assert.equal(boardHealth(t.board, now).tag, "Healthy")
  } finally { t.board.close() }
})

test("next up follows the runner claim order and skips blocked, held and waiting cards", () => {
  const t = tmpBoard(() => new Date("2026-03-01T00:00:00.000Z"))
  try {
    const first = readyTask(t, "first")
    const dep = readyTask(t, "dep")
    const blocked = readyTask(t, "blocked")
    t.board.link(blocked, { type: "depends_on", target: dep }, "owner")
    const held = readyTask(t, "held")
    t.board.claim("builder", A, held)
    t.board.submit(A.session, held, { evidence: PASS, commit: "abc1234" })
    t.board.claim("reviewer", B, held)
    t.board.verify(B.session, held, { verdict: "blocked", reason: "stop" })
    const parked = readyTask(t, "parked")
    t.board.claim("builder", { ...A, session: "s-park" }, parked)
    t.board.requestApproval("s-park", parked, "wait")
    const high = t.board.file({ kind: "task", title: "high", cites: [t.board.get(first).cites[0]!], fields: { priority: "high" }, links: [{ type: "ships_in", target: t.board.file({ kind: "release", title: "0.9" }, "owner").id }] }, "planner")
    const doneDep = readyTask(t, "done dep")
    t.board.claim("builder", { ...A, session: "s-done" }, doneDep)
    t.board.submit("s-done", doneDep, { evidence: PASS, commit: "abc1234" })
    t.board.claim("reviewer", { ...B, session: "s-done-r" }, doneDep)
    t.board.verify("s-done-r", doneDep, { verdict: "accept" })
    const unblocked = t.board.file({ kind: "task", title: "after", cites: [t.board.get(first).cites[0]!], links: [{ type: "depends_on", target: doneDep }] }, "planner")
    t.board.config.runner.triggers.push({ kind: "task", step: "builder.implement" })
    const before = t.board.events.length
    const items = boardNext(t.board, new Date("2026-03-01T00:00:00.000Z"))
    assert.equal(t.board.events.length, before)
    assert.ok(items.length <= 5)
    assert.ok(items.length >= 1)
    assert.equal(items.some((item) => item.id === blocked || item.id === held || item.id === parked), false)
    const highItem = items.find((item) => item.id === high.id)
    assert.ok(highItem)
    assert.match(highItem.reason, /high priority/)
    assert.match(highItem.reason, /in release 0\.9/)
    const after = items.find((item) => item.id === unblocked.id)
    assert.match(after?.reason ?? "", new RegExp(`unblocked when ${doneDep} merges`))
    const claimed: string[] = []
    for (let i = 0; i < items.length; i++) {
      const session = `run-${i}`
      t.board.note("runner_started", { role: "builder", session })
      const result = t.board.claim("builder", { session, model: "openai/gpt-6.2-sol", agent: "builder" })
      assert.ok("record" in result)
      claimed.push(result.record.id)
    }
    assert.deepEqual(claimed, items.map((item) => item.id))
    assert.equal(claimed[0], first)
    assert.ok(claimed.includes(high.id))
    assert.ok(claimed.indexOf(high.id) > claimed.indexOf(first))
  } finally { t.board.close() }
})

test("home view, tools and /api/health share the health and next-up payloads", async () => {
  const now = new Date()
  const t = tmpBoard(() => now)
  try {
    const id = readyTask(t, "only")
    const home = viewsFromBoard(t.board, { now }) as { health: ReturnType<typeof boardHealth>; nextUp: { items: { id: string; reason: string }[] } }
    assert.equal(home.health.tag, "Healthy")
    assert.equal(home.nextUp.items[0]?.id, id)
    assert.equal(typeof home.nextUp.items[0]?.reason, "string")
    const events = t.board.events.length
    const healthTool = TOOLS.find((tool) => tool.name === "board_health")!
    const nextTool = TOOLS.find((tool) => tool.name === "board_next")!
    const health = JSON.parse(runTool(healthTool, t.board, { agent: "owner", session: "s", model: "m" }, {}).text)
    const next = JSON.parse(runTool(nextTool, t.board, { agent: "owner", session: "s", model: "m" }, {}).text)
    assert.equal(t.board.events.length, events)
    assert.equal(health.tag, home.health.tag)
    assert.deepEqual(next.items.map((item: { id: string }) => item.id), home.nextUp.items.map((item) => item.id))
    t.board.config.roles.primary = { class: "manager", mode: "interactive", writes: [] }
    assert.equal(JSON.parse(runTool(healthTool, t.board, { agent: "primary", session: "s", model: "m" }, {}).text).tag, "Healthy")
  } finally { t.board.close() }

  built()
  const { startWeb } = await import("../src/web/server.ts")
  const project = tmpProject()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const call = (path: string, authorization?: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path, method: "GET", headers: { host: `127.0.0.1:${web.port}`, ...(authorization ? { authorization } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    assert.equal((await call("/api/health")).status, 401)
    assert.equal((await call("/api/next")).status, 401)
    const health = await call("/api/health", `Bearer ${web.token}`)
    assert.equal(health.status, 200)
    const body = JSON.parse(health.body)
    assert.equal(typeof body.tag, "string")
    assert.equal(body.checks.length, 4)
    for (const item of body.checks) {
      assert.equal(typeof item.id, "string")
      assert.equal(typeof item.label, "string")
      assert.ok(["ok", "warn", "fail", "na"].includes(item.state))
      assert.equal(typeof item.sentence, "string")
    }
    const next = JSON.parse((await call("/api/next", `Bearer ${web.token}`)).body)
    assert.ok(Array.isArray(next.items))
    const snap = JSON.parse((await call("/api/snapshot", `Bearer ${web.token}`)).body)
    assert.equal(snap.views.health.tag, body.tag)
    assert.ok(Array.isArray(snap.views.nextUp.items))
  } finally { await web.close() }
})
