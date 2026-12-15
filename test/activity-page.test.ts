import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { appendActivity } from "../src/activity.ts"
import type { ActivityLine } from "../src/activity.ts"
import { views } from "../src/views.ts"
import { tmpBoard, tmpProject } from "./helpers.ts"
import { join } from "node:path"

const NOW = new Date("2026-12-10T12:00:00.000Z")

function board() {
  const t = tmpBoard(() => NOW)
  return { runner: t.board.runner, config: t.board.config }
}

function page(events: { ts: string; type: string; data: Record<string, unknown> }[], opts: Record<string, unknown> = {}, lines: ActivityLine[] = []) {
  const base = board()
  return views({
    records: [{ id: "T-1", title: "Ship the board", kind: "task", body: "", status: "open", workflow: "coding-task", flow: [], cites: [], links: [], tags: [], fields: {}, run: { pos: 0, phase: "queued", loops: 0 }, seq: 1 }],
    history: () => undefined,
    events,
    runner: base.runner,
    config: base.config,
  }, { now: NOW, view: "activity", activity: lines, ...opts }).activity as {
    summary: { sessions: number; cardsDone: number; mostActiveRole: string | null; perHour: number[] }
    problems: number
    rows: {
      ts: string
      day: string
      clock: string
      icon: string
      kind: string
      card: string | null
      title?: string
      outcome?: string
      role?: string
      summary: string
      eventCount: number
      updates?: number
      changes?: { field: string; from: string; to: string }[]
    }[]
    cursor?: string
    range: string
    filter: string
  }
}

test("activity ranges fill 24 hour buckets, 7 day buckets and 30 day buckets", () => {
  const hour = 3600_000
  const day = 24 * hour
  const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
  const events = [
    { ts: at(24 * hour - 60_000), type: "filed", data: { id: "T-9", title: "Old", by: { role: "builder" } } },
    { ts: at(30 * 60_000), type: "filed", data: { id: "T-8", title: "New", by: { role: "builder" } } },
    { ts: at(30 * 60_000), type: "advanced", data: { id: "T-1", status: "done", phase: "done", by: { role: "builder" } } },
    { ts: at(hour / 2), type: "filed", data: { id: "T-7", title: "Also", by: { role: "reviewer" } } },
    { ts: at(8 * day), type: "filed", data: { id: "T-6", title: "Outside", by: { role: "builder" } } },
  ]
  const lines: ActivityLine[] = [
    { ts: at(2 * hour), session: "s1", role: "builder", type: "start" },
    { ts: at(2 * hour - 1000), session: "s1", role: "builder", type: "end", outcome: "advanced", card: "T-1" },
    { ts: at(90 * 60_000), session: "s2", role: "builder", type: "start" },
    { ts: at(80 * 60_000), session: "s2", role: "builder", type: "end", outcome: "advanced", card: "T-1" },
  ]
  const dayPage = page(events, {}, lines)
  assert.equal(dayPage.range, "24h")
  assert.equal(dayPage.summary.perHour.length, 24)
  assert.equal(dayPage.summary.perHour[0], 1)
  assert.ok(dayPage.summary.perHour[23]! >= 1)
  assert.equal(dayPage.summary.sessions, 2)
  assert.equal(dayPage.summary.cardsDone, 1)
  assert.equal(dayPage.summary.mostActiveRole, "builder")
  assert.equal(dayPage.rows.some((row) => row.card === "T-6"), false)
  const week = page(events, { range: "7d" }, lines)
  assert.equal(week.summary.perHour.length, 7)
  assert.equal(week.rows.some((row) => row.card === "T-6"), false)
  const month = page([{ ts: at(30 * day - 60_000), type: "filed", data: { id: "T-3", title: "Month", by: { role: "builder" } } }], { range: "30d" })
  assert.equal(month.summary.perHour.length, 30)
  assert.equal(month.summary.perHour[0], 1)
  assert.equal(page(events, { range: "90d" }).range, "24h")
  assert.equal(page([]).summary.perHour.length, 24)
  assert.equal(page([]).rows.some((row) => row.summary === "left a handoff"), false)
})

test("activity filters select you, agents and problems and include the problem count", () => {
  const ts = "2026-12-10T11:00:00.000Z"
  const events = [
    { ts, type: "filed", data: { id: "T-1", title: "Ship the board", by: { role: "owner" }, via: "web" } },
    { ts, type: "edited", data: { id: "T-2", title: "Notes", by: { role: "builder" }, field: "title", from: "A", to: "B" } },
    { ts, type: "held", data: { id: "T-3", title: "No", by: { role: "reviewer" }, reason: "rejected: too broad" } },
    { ts, type: "lease_expired", data: { id: "T-4", title: "Stale", role: "builder", session: "s-lease" } },
    { ts, type: "check_failed", data: { id: "T-5", title: "Red", role: "builder", reason: "exit 1" } },
    { ts, type: "runner_stopped", data: { id: "T-1", role: "builder", session: "s-fail", outcome: "failed", reason: "disk full" } },
  ]
  const lines: ActivityLine[] = [
    { ts, session: "s-fail", role: "builder", type: "start", card: "T-1" },
    { ts, session: "s-fail", role: "builder", type: "end", card: "T-1", outcome: "failed" },
  ]
  const all = page(events, { filter: "all" }, lines)
  assert.equal(all.problems, 4)
  assert.equal(all.filter, "all")
  const you = page(events, { filter: "you" }, lines)
  assert.equal(you.problems, 4)
  assert.equal(you.rows.length, 1)
  assert.match(you.rows[0]!.summary, /Ship the board|filed/)
  const agents = page(events, { filter: "agents" }, lines)
  assert.ok(agents.rows.length >= 1)
  assert.equal(agents.rows.some((row) => row.card === "T-1" && row.kind === "person"), false)
  const problems = page(events, { filter: "problems" }, lines)
  assert.equal(problems.problems, 4)
  assert.equal(problems.rows.length, 4)
  assert.ok(problems.rows.some((row) => row.summary.includes("disk full")))
  assert.ok(problems.rows.some((row) => row.summary.includes("too broad") || row.outcome === "rejected"))
  assert.ok(problems.rows.some((row) => row.icon === "expired" || row.outcome === "expired"))
  assert.ok(problems.rows.some((row) => row.icon === "check" || row.summary.includes("exit 1")))
  const found = page(events, { q: "disk" }, lines)
  assert.equal(found.rows.length, 1)
  assert.equal(found.problems, 1)
})

test("consecutive edits fold into one row with old to new values", () => {
  const events = [
    { ts: "2026-12-10T10:00:00.000Z", type: "edited", data: { id: "T-1", title: "Ship the board", by: { role: "owner" }, via: "web", field: "title", from: "Old", to: "New" } },
    { ts: "2026-12-10T10:01:00.000Z", type: "edited", data: { id: "T-1", title: "Ship the board", by: { role: "owner" }, via: "web", field: "status", from: "open", to: "held" } },
    { ts: "2026-12-10T10:02:00.000Z", type: "handoff", data: { id: "T-1", by: { role: "builder" }, handoff: "secret handoff body that must not leak" } },
    { ts: "2026-12-10T10:03:00.000Z", type: "runner_suspended", data: { role: "builder", reason: "quiet" } },
    { ts: "2026-12-10T10:04:00.000Z", type: "runner_suspended", data: { role: "builder", reason: "quiet" } },
    { ts: "2026-12-10T10:05:00.000Z", type: "runner_suspended", data: { role: "builder", reason: "quiet" } },
  ]
  const seen = page(events)
  const edit = seen.rows.find((row) => row.updates === 2)
  assert.ok(edit)
  assert.deepEqual(edit!.changes, [
    { field: "title", from: "Old", to: "New" },
    { field: "status", from: "open", to: "held" },
  ])
  assert.equal(edit!.card, "T-1")
  assert.equal(edit!.day, "2026-12-10")
  const handoff = seen.rows.find((row) => row.summary === "left a handoff")
  assert.ok(handoff)
  assert.equal(JSON.stringify(seen).includes("secret handoff body"), false)
  const runner = seen.rows.filter((row) => row.kind === "runner")
  assert.equal(runner.length, 1)
  assert.equal(runner[0]!.eventCount, 3)
  assert.equal(runner[0]!.summary, "quiet")
})

test("a quota suspension row names the role and provider once", () => {
  const message = "ChatGPT usage limit reached. Check ChatGPT Settings -> Usage for details."
  const named = page([
    { ts: "2026-12-10T11:00:00.000Z", type: "runner_suspended", data: { role: "reviewer", cause: { kind: "quota", message } } },
  ], { models: { reviewer: "openai/gpt-6.2-sol" } })
  assert.equal(named.rows[0]!.summary, "Reviewer paused: openai quota")
  assert.doesNotMatch(named.rows[0]!.summary, /unknown|ChatGPT/)
  const anon = page([
    { ts: "2026-12-10T11:00:00.000Z", type: "runner_suspended", data: { cause: { kind: "quota", message, provider: "openai" } } },
  ])
  assert.equal(anon.rows[0]!.summary, "Paused: openai quota")
})

test("edits by the same actor on the same card merge inside 10 minutes and split after", () => {
  const near = page([
    { ts: "2026-12-10T10:00:00.000Z", type: "edited", data: { id: "T-1", by: { role: "builder" }, field: "title", from: "A", to: "B" } },
    { ts: "2026-12-10T10:09:00.000Z", type: "edited", data: { id: "T-1", by: { role: "builder" }, field: "title", from: "B", to: "C" } },
  ])
  assert.equal(near.rows.filter((row) => row.kind === "edit").length, 1)
  assert.equal(near.rows.find((row) => row.kind === "edit")!.updates, 2)
  assert.equal(near.rows.find((row) => row.kind === "edit")!.clock, "10:09")
  const far = page([
    { ts: "2026-12-10T10:00:00.000Z", type: "edited", data: { id: "T-1", by: { role: "builder" }, field: "title", from: "A", to: "B" } },
    { ts: "2026-12-10T10:11:00.000Z", type: "edited", data: { id: "T-1", by: { role: "builder" }, field: "title", from: "B", to: "C" } },
  ])
  assert.equal(far.rows.filter((row) => row.kind === "edit").length, 2)
  const other = page([
    { ts: "2026-12-10T10:00:00.000Z", type: "edited", data: { id: "T-1", by: { role: "builder" }, field: "title", from: "A", to: "B" } },
    { ts: "2026-12-10T10:01:00.000Z", type: "edited", data: { id: "T-2", by: { role: "builder" }, field: "title", from: "A", to: "B" } },
  ])
  assert.equal(other.rows.filter((row) => row.kind === "edit").length, 2)
})

test("activity cursor pages older rows and stays bounded without raw text", () => {
  const events = []
  for (let i = 0; i < 60; i++) {
    const ts = new Date(NOW.getTime() - (60 - i) * 60_000).toISOString()
    events.push({ ts, type: "filed", data: { id: `T-${i}`, title: `Card ${i}`, by: { role: "owner" }, via: "cli" } })
  }
  const first = page(events)
  assert.equal(first.rows.length, 50)
  assert.equal(typeof first.cursor, "string")
  const second = page(events, { cursor: first.cursor })
  assert.equal(second.rows.length, 10)
  assert.equal(second.cursor, undefined)
  assert.equal(second.rows.some((row) => first.rows.some((kept) => kept.card === row.card)), false)
  const secret = "SECRET_RAW_TEXT_SHOULD_NOT_LEAK_" + "x".repeat(400)
  const lines: ActivityLine[] = []
  for (let i = 0; i < 80; i++) {
    lines.push({ ts: "2026-12-10T11:00:00.000Z", session: `s${i}`, role: "builder", type: "start", card: "T-1" })
    lines.push({ ts: "2026-12-10T11:00:01.000Z", session: `s${i}`, role: "builder", type: "text", text: secret })
    lines.push({ ts: "2026-12-10T11:00:02.000Z", session: `s${i}`, role: "builder", type: "tool", tool: "bash", target: secret })
    lines.push({ ts: "2026-12-10T11:00:03.000Z", session: `s${i}`, role: "builder", type: "end", card: "T-1", outcome: "failed" })
  }
  const bounded = page([
    { ts: "2026-12-10T11:00:03.000Z", type: "runner_stopped", data: { id: "T-1", role: "builder", session: "s0", outcome: "failed", reason: "disk full", text: secret } },
  ], {}, lines)
  assert.ok(bounded.rows.length <= 50)
  assert.equal(bounded.rows.length, 50)
  assert.equal(JSON.stringify(bounded).includes(secret), false)
  assert.equal(JSON.stringify(bounded).includes("text"), false)
  assert.ok(bounded.rows.some((row) => row.summary.includes("disk full")))
  const longChange = "L".repeat(200)
  const clipped = page([{ ts: "2026-12-10T11:00:00.000Z", type: "edited", data: { id: "T-1", by: { role: "owner" }, field: "body", from: "short", to: longChange } }])
  assert.equal(JSON.stringify(clipped).includes(longChange), false)
})

test("GET /api/activity serves the page when range is set and stays authenticated", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const secret = "SECRET_RAW_TEXT_SHOULD_NOT_LEAK"
  appendActivity(join(project.dir, ".board"), { session: "s", role: "builder", type: "text", text: secret }, NOW)
  appendActivity(join(project.dir, ".board"), { session: "s", role: "builder", type: "end", outcome: "failed", card: "T-1" }, NOW)
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  const call = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path, method: "GET", headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    assert.equal((await call("/api/activity?range=24h")).status, 401)
    const auth = { authorization: `Bearer ${web.token}` }
    const body = await call("/api/activity?range=7d&filter=problems", auth)
    assert.equal(body.status, 200)
    const parsed = JSON.parse(body.body) as { summary: { perHour: number[] }; rows: unknown[]; problems: number; lines?: unknown; text?: unknown }
    assert.equal(parsed.summary.perHour.length, 7)
    assert.equal(typeof parsed.problems, "number")
    assert.equal(parsed.lines, undefined)
    assert.equal(parsed.text, undefined)
    assert.equal(body.body.includes(secret), false)
    const legacy = await call("/api/activity", auth)
    assert.equal(legacy.status, 200)
    assert.equal(JSON.parse(legacy.body).text, false)
  } finally {
    await web.close()
  }
})
