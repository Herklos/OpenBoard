import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { readyTask, tmpProject, A } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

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

const auth = (token: string) => ({ authorization: `Bearer ${token}` })

async function opened() {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  const get = async (path: string) => {
    const res = await call(web.port, path, auth(web.token))
    assert.equal(res.status, 200, path + " " + res.body.slice(0, 200))
    return JSON.parse(res.body) as Record<string, unknown>
  }
  return { p, board, boardDir, web, get }
}

test("observability routes require the bearer", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    for (const path of ["/api/agents", "/api/cards/T-1/events"]) {
      const res = await call(web.port, path)
      assert.equal(res.status, 401, path)
      assert.equal(res.body, "")
    }
  } finally { await web.close() }
})

test("agents list idle, running and stopped roles without inventing usage", async () => {
  const ctx = await opened()
  try {
    const id = readyTask({ board: ctx.board }, "Ship the log")
    ctx.board.claim("builder", A, id)
    ctx.board.note("runner_started", { role: "builder", session: A.session, model: "openai/gpt-6.2-sol" })
    ctx.board.note("runner_tool", { session: A.session, tool: "read" })
    const live = await ctx.get("/api/agents")
    const agents = live.agents as Record<string, unknown>[]
    const byRole = (role: string) => agents.find((item) => item.role === role)
    const builder = byRole("builder")
    const reviewer = byRole("reviewer")
    const primary = byRole("primary")
    assert.ok(builder && reviewer && primary)
    assert.equal(builder.state, "running")
    assert.equal(builder.class, "executor")
    assert.deepEqual(builder.card, { id, title: "Ship the log" })
    assert.equal(builder.session, A.session)
    assert.equal(typeof builder.startedAt, "string")
    assert.equal(builder.model, "openai/gpt-6.2-sol")
    assert.equal(builder.provider, "openai")
    assert.equal(builder.steps, 1)
    assert.equal(typeof builder.lastEventAt, "string")
    const lease = builder.lease as { holder: string; expiresAt: string; expired: boolean }
    assert.equal(lease.holder, A.session)
    assert.equal(typeof lease.expiresAt, "string")
    assert.equal(lease.expired, false)
    assert.equal(builder.reason, undefined)
    assert.equal(reviewer.state, "idle")
    assert.match(String(reviewer.reason), /no claimable work/)
    assert.equal(primary.state, "disabled")
    assert.match(String(primary.reason), /interactive/)
    assert.equal(JSON.stringify(agents).includes("\"tokens\":0"), false)
    writeFileSync(join(ctx.boardDir, "runner.stop"), "stop\n")
    const stopped = (await ctx.get("/api/agents")).agents as Record<string, unknown>[]
    assert.equal(stopped.find((item) => item.role === "builder")?.state, "running")
    const paused = stopped.find((item) => item.role === "reviewer")
    assert.equal(paused?.state, "stopped")
    assert.match(String(paused?.reason), /runner off/)
    writeFileSync(join(ctx.boardDir, "runner.stop"), "usage\n")
    const usage = (await ctx.get("/api/agents")).agents as Record<string, unknown>[]
    const pausedUsage = usage.find((item) => item.role === "reviewer")
    assert.equal(pausedUsage?.state, "stopped")
    assert.match(String(pausedUsage?.reason), /runner off/)
  } finally {
    ctx.board.close()
    await ctx.web.close()
  }
})

test("a journaled usage stop shows on agents and queued cards until resume", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  appendFileSync(join(boardDir, "config.yaml"), "\nusage: { stop: { tokens: 1000 } }\n")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  const get = async (path: string) => {
    const res = await call(web.port, path, auth(web.token))
    assert.equal(res.status, 200, path + " " + res.body.slice(0, 200))
    return JSON.parse(res.body) as Record<string, unknown>
  }
  try {
    const id = readyTask({ board }, "Wait on usage")
    board.note("runner_stopped", { role: "builder", session: "s-usage", outcome: "advanced", diag: { tokens: { input: 1000 } } })
    board.note("runner_usage_stopped", { key: "tokens", limit: 1000, used: 1000 })
    const agents = (await get("/api/agents")).agents as { role: string; class?: string; state: string; reason?: string }[]
    const builder = agents.find((item) => item.role === "builder")
    assert.equal(builder?.class, "executor")
    assert.equal(builder?.state, "stopped")
    assert.equal(builder?.reason, "usage stop")
    const boardView = await get("/api/view/board?kind=task")
    const cards = (boardView.columns as { cards: Record<string, unknown>[] }[]).flatMap((column) => column.cards)
    const waiting = cards.find((card) => card.id === id)?.waitingReason as { code: string }
    assert.equal(waiting.code, "usage_stopped")
    board.note("runner_usage_resumed", { via: "cli" })
    const resumed = (await get("/api/agents")).agents as { role: string; state: string; reason?: string }[]
    const after = resumed.find((item) => item.role === "builder")
    assert.notEqual(after?.reason, "usage stop")
    assert.notEqual(after?.state, "stopped")
    const again = await get("/api/view/board?kind=task")
    const againCards = (again.columns as { cards: Record<string, unknown>[] }[]).flatMap((column) => column.cards)
    const later = againCards.find((card) => card.id === id)?.waitingReason as { code: string }
    assert.notEqual(later.code, "usage_stopped")
  } finally {
    board.close()
    await web.close()
  }
})

test("a disabled runner is disabled, not a guessed idle", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const configPath = join(p.dir, ".board", "config.yaml")
  writeFileSync(configPath, "runner:\n  enabled: false\n")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const res = await call(web.port, "/api/agents", auth(web.token))
    assert.equal(res.status, 200)
    const agents = (JSON.parse(res.body) as { agents: { role: string; state: string; reason?: string }[] }).agents
    const builder = agents.find((item) => item.role === "builder")
    assert.equal(builder?.state, "disabled")
    assert.match(String(builder?.reason), /runner off/)
    assert.equal(builder?.model === 0, false)
  } finally { await web.close() }
})

test("card events are paged by seq and never include model text", async () => {
  const ctx = await opened()
  try {
    const secret = "SECRET_REPLY_TEXT"
    const id = readyTask({ board: ctx.board }, "Page the log")
    ctx.board.claim("builder", A, id)
    ctx.board.note("runner_started", { role: "builder", session: A.session, reason: "go" })
    const first = ctx.board.note("runner_tool", { session: A.session, tool: "read" })
    ctx.board.note("runner_tool", { session: A.session, tool: "edit" })
    ctx.board.note("runner_stopped", {
      role: "builder", session: A.session, record: id, outcome: "failed", reason: "no_progress",
      cause: { kind: "no_progress", message: "ended without board_submit" },
      diag: { reply: secret, card: id },
    })
    const day = new Date().toISOString().slice(0, 10)
    const activityDir = join(ctx.boardDir, "state", "activity")
    mkdirSync(activityDir, { recursive: true })
    const line = (row: Record<string, unknown>) => appendFileSync(join(activityDir, `${day}.ndjson`), JSON.stringify({ ts: new Date().toISOString(), ...row }) + "\n")
    line({ type: "tool", session: A.session, role: "builder", tool: "read", target: join(ctx.p.dir, "src", "sekret-token.ts"), ok: true, ms: 12 })
    line({ type: "tool", session: A.session, role: "builder", tool: "edit", target: join(ctx.p.dir, "src", "app.ts"), ok: false, ms: 4 })
    line({ type: "text", session: A.session, role: "builder", text: secret })
    process.env.OPENCODE_SERVER_PASSWORD = "sekret-token"
    const all = await ctx.get(`/api/cards/${id}/events`)
    const events = all.events as Record<string, unknown>[]
    assert.ok(events.length >= 4)
    assert.equal(events.some((event) => event.kind === "status"), true)
    const start = events.find((event) => event.kind === "runner" && event.action === "start")
    const stop = events.find((event) => event.kind === "runner" && event.action === "stop")
    assert.equal(start?.session, A.session)
    assert.equal(stop?.reason, "no_progress")
    const tools = events.filter((event) => event.kind === "tool")
    assert.deepEqual(tools.map((event) => event.tool), ["read", "edit"])
    assert.equal(tools[0]?.ok, true)
    assert.equal(tools[0]?.ms, 12)
    assert.equal(tools[0]?.target, "src/[redacted].ts")
    assert.equal(tools[1]?.target, "src/app.ts")
    assert.equal(all.body?.includes(secret) || JSON.stringify(all).includes(secret), false)
    const seqs = events.map((event) => event.seq as number)
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
    const page = await ctx.get(`/api/cards/${id}/events?after=${first.seq}&limit=1`)
    const one = page.events as { seq: number }[]
    assert.equal(one.length, 1)
    assert.ok(one[0]!.seq > first.seq)
    assert.equal(page.truncated, true)
    const record = await ctx.get(`/api/record/${id}`)
    const drawer = record.events as { seq: number; kind: string }[]
    assert.deepEqual(drawer, events.slice(-100))
    assert.equal(JSON.stringify(record).includes(secret), false)
    const missing = await call(ctx.web.port, "/api/cards/missing/events", auth(ctx.web.token))
    assert.equal(missing.status, 404)
  } finally {
    delete process.env.OPENCODE_SERVER_PASSWORD
    ctx.board.close()
    await ctx.web.close()
  }
})

test("queued and blocked cards carry waitingReason and failure", async () => {
  const ctx = await opened()
  try {
    const blocker = readyTask({ board: ctx.board }, "First")
    const blocked = readyTask({ board: ctx.board }, "Second")
    ctx.board.link(blocked, { type: "depends_on", target: blocker }, "owner")
    const approval = readyTask({ board: ctx.board }, "Ask")
    ctx.board.claim("builder", A, approval)
    ctx.board.requestApproval(A.session, approval, "please decide")
    const held = readyTask({ board: ctx.board }, "Hold")
    ctx.board.claim("builder", { ...A, session: "s-hold" }, held)
    ctx.board.requestApproval("s-hold", held, "please")
    ctx.board.decide(held, "reject", "not this")
    const failed = readyTask({ board: ctx.board }, "Boom")
    ctx.board.claim("builder", { ...A, session: "s-fail" }, failed)
    ctx.board.note("runner_stopped", {
      role: "builder", session: "s-fail", record: failed, outcome: "failed", reason: "no_progress",
      cause: { kind: "no_progress", message: "ended without board_submit" },
    })
    ctx.board.release("s-fail", failed)
    writeFileSync(join(ctx.boardDir, "runner.stop"), "stop\n")
    const board = await ctx.get("/api/view/board?kind=task")
    const cards = (board.columns as { cards: Record<string, unknown>[] }[]).flatMap((column) => column.cards)
    const reason = (id: string) => cards.find((card) => card.id === id)?.waitingReason as { code: string; text: string; ids?: string[] }
    assert.equal(reason(blocked).code, "blocked_by")
    assert.deepEqual(reason(blocked).ids, [blocker])
    assert.match(reason(blocked).text, new RegExp(blocker))
    assert.equal(reason(approval).code, "needs_approval")
    assert.equal(reason(held).code, "held")
    assert.equal(reason(failed).code, "no_runner")
    const rows = await ctx.get("/api/view/records?kind=task")
    const row = (rows.items as Record<string, unknown>[]).find((item) => item.id === failed)
    assert.equal((row?.waitingReason as { code: string }).code, "no_runner")
    const failedView = await ctx.get(`/api/record/${failed}`)
    const failure = failedView.failure as { code: string; text: string; at: string; session?: string; role?: string }
    assert.equal(failure.code, "no_progress")
    assert.match(failure.text, /board_submit/)
    assert.equal(typeof failure.at, "string")
    assert.equal(failure.session, "s-fail")
    assert.equal(failure.role, "builder")
    assert.equal(failedView.usage?.tokens ?? undefined, undefined)
    const heldView = await ctx.get(`/api/record/${held}`)
    const rejected = heldView.failure as { code: string; text: string }
    assert.equal(rejected.code, "rejected")
    assert.match(rejected.text, /not this/)
    const listHeld = cards.find((card) => card.id === held)?.failure as { code: string }
    assert.equal(listHeld.code, "rejected")
  } finally {
    ctx.board.close()
    await ctx.web.close()
  }
})
