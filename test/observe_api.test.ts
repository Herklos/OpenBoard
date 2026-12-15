import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { readyTask, tmpProject, A, PASS } from "./helpers.ts"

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
    const start = events.find((event) => event.kind === "runner" && event.verb === "Started")
    const stop = events.find((event) => event.kind === "runner" && event.verb === "Stopped")
    assert.equal(start?.session, A.session)
    assert.equal(typeof start?.t, "string")
    assert.equal(stop?.reason, "no_progress")
    const tools = events.filter((event) => event.kind === "tool")
    assert.deepEqual(tools.map((event) => event.verb), ["Read", "Edited"])
    assert.equal(tools[0]?.ok, true)
    assert.equal(tools[0]?.durationMs, 12)
    assert.equal(tools[0]?.target, "src/[redacted].ts")
    assert.equal(tools[1]?.target, "src/app.ts")
    assert.equal(all.body?.includes(secret) || JSON.stringify(all).includes(secret), false)
    assert.equal(JSON.stringify(all).includes("\"tool\":"), false)
    const seqs = events.map((event) => event.seq as number)
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
    assert.equal(all.truncated, false)
    assert.equal(all.next, undefined)
    const page = await ctx.get(`/api/cards/${id}/events?after=${first.seq}&limit=1`)
    const one = page.events as { seq: number }[]
    assert.equal(one.length, 1)
    assert.ok(one[0]!.seq > first.seq)
    assert.equal(page.truncated, true)
    assert.equal(page.next, one[0]!.seq)
    const followed = await ctx.get(`/api/cards/${id}/events?after=${page.next}&limit=1`)
    const second = followed.events as { seq: number }[]
    assert.equal(second.length, 1)
    assert.ok(second[0]!.seq > one[0]!.seq)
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

test("agent rows add why, step limit, recent events and last tool age", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  appendFileSync(join(boardDir, "config.yaml"), "\nusage: { stop: { tokens: 100000 } }\n")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  const get = async (path: string) => {
    const res = await call(web.port, path, auth(web.token))
    assert.equal(res.status, 200, res.body.slice(0, 200))
    return JSON.parse(res.body) as Record<string, unknown>
  }
  try {
    const first = readyTask({ board }, "Decide one")
    const second = readyTask({ board }, "Decide two")
    board.claim("builder", A, first)
    board.requestApproval(A.session, first, "please")
    board.claim("builder", { ...A, session: "s-two" }, second)
    board.requestApproval("s-two", second, "please")
    const waiting = ((await get("/api/agents")).agents as Record<string, unknown>[]).find((row) => row.role === "builder")
    assert.equal(waiting?.state, "idle")
    assert.equal(waiting?.why, `Waiting for you: ${first} and ${second} need a decision.`)
    assert.equal(waiting?.stepLimit, 400)
    assert.ok(Array.isArray(waiting?.recentEvents))
    const reviewer = ((await get("/api/agents")).agents as Record<string, unknown>[]).find((row) => row.role === "reviewer")
    assert.equal(reviewer?.why, "Idle: no claimable work.")
    const primary = ((await get("/api/agents")).agents as Record<string, unknown>[]).find((row) => row.role === "primary")
    assert.equal(primary?.why, "Disabled: this role is interactive.")
    const id = readyTask({ board }, "Run a step")
    board.claim("builder", { ...A, session: "s-run" }, id)
    board.note("runner_started", { role: "builder", session: "s-run", model: "openai/gpt-6.2-sol" })
    const tool = board.note("runner_tool", { session: "s-run", tool: "read" })
    const day = new Date().toISOString().slice(0, 10)
    const activityDir = join(boardDir, "state", "activity")
    mkdirSync(activityDir, { recursive: true })
    appendFileSync(join(activityDir, `${day}.ndjson`), JSON.stringify({ ts: tool.ts, type: "tool", session: "s-run", role: "builder", tool: "read", target: "src/app.ts", ok: true, ms: 8 }) + "\n")
    const running = ((await get("/api/agents")).agents as Record<string, unknown>[]).find((row) => row.role === "builder")
    assert.equal(running?.state, "running")
    assert.match(String(running?.why), /^Working: step \d+ of at most 400\. Last tool call \d+ s ago\.$/)
    assert.equal(running?.lastToolAt, tool.ts)
    assert.equal(typeof running?.lastToolAgeSeconds, "number")
    assert.ok((running?.lastToolAgeSeconds as number) >= 0)
    const recent = running?.recentEvents as { verb: string; kind: string; session: string }[]
    assert.ok(recent.length > 0 && recent.length <= 4)
    assert.equal(recent.at(-1)?.verb, "Read")
    assert.equal(recent.at(-1)?.kind, "tool")
    assert.equal(recent.at(-1)?.session, "s-run")
    board.release("s-run", id)
    board.note("runner_stopped", { role: "builder", session: "s-run", record: id, outcome: "limit", reason: "step_limit" })
    board.note("runner_usage_stopped", { key: "tokens", limit: 100000, used: 102436 })
    const stopped = ((await get("/api/agents")).agents as Record<string, unknown>[]).find((row) => row.role === "builder")
    assert.equal(stopped?.why, "Stopped: usage limit reached (tokens 102,436 of 100,000).")
  } finally {
    board.close()
    await web.close()
  }
})

test("waiting reasons name merge, step limit, provider status and an expired lease", async () => {
  const past = new Date(Date.now() - 3_600_000)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir), () => past)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  const get = async (path: string) => {
    const res = await call(web.port, path, auth(web.token))
    assert.equal(res.status, 200, res.body.slice(0, 240))
    return JSON.parse(res.body) as Record<string, unknown>
  }
  try {
    const merge = readyTask({ board }, "Wait on the branch")
    board.note("worktree_waiting", { id: merge, target: "T-0", branch: "board/T-0-add", base: "main" })
    const limited = readyTask({ board }, "Hit the cap")
    board.claim("builder", { ...A, session: "s-cap" }, limited)
    board.note("runner_stopped", { role: "builder", session: "s-cap", record: limited, outcome: "limit", reason: "step_limit" })
    board.release("s-cap", limited)
    const provider = readyTask({ board }, "Provider down")
    board.claim("builder", { ...A, session: "s-http" }, provider)
    board.note("runner_stopped", {
      role: "builder", session: "s-http", record: provider, outcome: "failed", reason: "provider_error",
      cause: { kind: "provider_error", message: "overloaded", status: 503, provider: "openai" },
    })
    board.release("s-http", provider)
    const expired = readyTask({ board }, "Lease ran out")
    board.claim("builder", { ...A, session: "s-lease" }, expired)
    const boardView = await get("/api/view/board?kind=task")
    const cards = (boardView.columns as { cards: Record<string, unknown>[] }[]).flatMap((column) => column.cards)
    const reason = (id: string) => cards.find((card) => card.id === id)?.waitingReason as { code: string; text: string }
    assert.equal(reason(merge).code, "merge_wait")
    assert.match(reason(merge).text, /board\/T-0-add/)
    assert.match(reason(merge).text, /main/)
    assert.equal(reason(merge).text.endsWith("."), true)
    assert.equal(reason(limited).code, "step_limit")
    assert.match(reason(limited).text, /step limit/)
    assert.equal(reason(provider).code, "provider_failing")
    assert.match(reason(provider).text, /openai/)
    assert.match(reason(provider).text, /503/)
    assert.equal(reason(expired).code, "lease_expired")
    assert.match(reason(expired).text, /lease expired/i)
    for (const id of [merge, limited, provider, expired]) assert.equal(reason(id).text.split(".").length, 2)
  } finally {
    board.close()
    await web.close()
  }
})

test("the live stream pushes a card event and refuses an anonymous listener", async () => {
  const ctx = await opened()
  try {
    const denied = await call(ctx.web.port, "/api/stream")
    assert.equal(denied.status, 401)
    const id = readyTask({ board: ctx.board }, "Push a tool")
    ctx.board.claim("builder", A, id)
    ctx.board.note("runner_started", { role: "builder", session: A.session })
    const day = new Date().toISOString().slice(0, 10)
    const activityDir = join(ctx.boardDir, "state", "activity")
    mkdirSync(activityDir, { recursive: true })
    const body = await new Promise<string>((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1", port: ctx.web.port, path: "/api/stream", method: "GET",
        headers: { ...auth(ctx.web.token), host: `127.0.0.1:${ctx.web.port}` },
      }, (res) => {
        let buf = ""
        const timer = setTimeout(() => reject(new Error(`no event\n${buf}`)), 8_000)
        res.setEncoding("utf8")
        res.on("data", (chunk) => {
          buf += chunk
          if (buf.includes("event: event") && buf.includes("\"verb\":\"Read\"")) {
            clearTimeout(timer)
            resolve(buf)
          }
        })
      })
      req.on("error", reject)
      req.end()
      setTimeout(() => {
        appendFileSync(join(activityDir, `${day}.ndjson`), JSON.stringify({ ts: new Date().toISOString(), type: "tool", session: A.session, role: "builder", tool: "read", target: join(ctx.p.dir, "src", "app.ts"), ok: true, ms: 3 }) + "\n")
        ctx.board.note("runner_tool", { session: A.session, tool: "read" })
      }, 50)
    })
    assert.match(body, /event: event/)
    const data = body.split("event: event\n").pop()!.split("\n\n")[0]!
    const item = JSON.parse(data.replace(/^data: /, "")) as { card: string; kind: string; verb: string; target?: string; durationMs?: number; session: string; seq: number; t: string }
    assert.equal(item.card, id)
    assert.equal(item.kind, "tool")
    assert.equal(item.verb, "Read")
    assert.equal(item.session, A.session)
    assert.equal(item.target, "src/app.ts")
    assert.equal(item.durationMs, 3)
    assert.equal(typeof item.seq, "number")
    assert.equal(typeof item.t, "string")
  } finally {
    ctx.board.close()
    await ctx.web.close()
  }
})

test("card events use the stream verbs for submit, verify, skill, handoff and a phase change", async () => {
  const ctx = await opened()
  try {
    const id = readyTask({ board: ctx.board }, "Verbs")
    ctx.board.claim("builder", A, id)
    ctx.board.release(A.session, id)
    ctx.board.claim("builder", A, id)
    ctx.board.submit(A.session, id, { summary: "done", evidence: PASS })
    ctx.board.claim("reviewer", { ...A, session: "s-rev", model: "anthropic/claude-opus-5-5", agent: "reviewer" }, id)
    ctx.board.verify("s-rev", id, { verdict: "accept" })
    ctx.board.note("runner_tool", { session: A.session, tool: "skill" })
    const day = new Date().toISOString().slice(0, 10)
    const activityDir = join(ctx.boardDir, "state", "activity")
    mkdirSync(activityDir, { recursive: true })
    appendFileSync(join(activityDir, `${day}.ndjson`), JSON.stringify({ ts: new Date().toISOString(), type: "tool", session: A.session, role: "builder", tool: "skill", target: "implement", ok: true }) + "\n")
    const filed = ctx.board.file({ kind: "task", title: "From the spec", refs: [id] }, "planner", { handoff: { from: id } })
    const events = (await ctx.get(`/api/cards/${id}/events`)).events as { kind: string; verb: string; target?: string }[]
    assert.ok(events.some((event) => event.verb === "Claimed"))
    assert.ok(events.some((event) => event.kind === "worklog" && event.verb === "Submitted"))
    assert.ok(events.some((event) => event.verb === "Verified"))
    assert.ok(events.some((event) => event.verb.startsWith("Status: ") && event.verb.includes(" -> ")))
    const skill = events.find((event) => event.verb === "Loaded skill")
    assert.equal(skill?.kind, "tool")
    assert.equal(skill?.target, "implement")
    const handoff = (await ctx.get(`/api/cards/${filed.id}/events`)).events as { kind: string; verb: string; target?: string }[]
    assert.ok(handoff.some((event) => event.kind === "handoff" && event.target === id))
  } finally {
    ctx.board.close()
    await ctx.web.close()
  }
})
