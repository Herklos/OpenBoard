import { test } from "node:test"
import assert from "node:assert/strict"
import { createSessionNotice, sessionTitle } from "../src/notify.ts"
import type { StatusData } from "../src/status.ts"

const base = (over: Partial<StatusData> = {}): StatusData => ({
  server: { mode: "writer", pid: 1 },
  runner: { state: "on", why: "enabled by config" },
  roles: [],
  errors: [],
  attention: [],
  ...over,
})

test("session title is one short line from status", () => {
  assert.equal(sessionTitle(base(), { records: 12, needsYou: 2 }), "OpenBoard: 12 records, 2 need you, runner on")
  assert.equal(sessionTitle(base({ runner: { state: "off", why: "disabled in config" } }), { records: 0, needsYou: 0 }), "OpenBoard: runner off")
  assert.equal(
    sessionTitle(base({ server: { mode: "reader", holder: { pid: 4321, since: "t" } } }), { records: 0, needsYou: 0 }),
    "OpenBoard (read-only): journal held by pid 4321",
  )
  const stopped = sessionTitle(base({
    roles: [{ role: "planner", line: "suspended until 2026-12-10 12:00 UTC (level 1): quota" }],
    errors: [{ ts: "t", role: "planner", kind: "quota", message: "quota exceeded (429)\u0000", untrusted: true }],
  }), { records: 1, needsYou: 0 })
  assert.equal(stopped, "OpenBoard: planner stopped: quota exceeded (429)")
  assert.equal(stopped.length <= 120, true)
  assert.equal(/[\u0000-\u001F\u007F]/.test(stopped), false)
})

test("one OpenBoard session is reused, and a session error does not throw", async () => {
  const updates: string[] = []
  let created = 0
  const notice = createSessionNotice({
    now: () => 0,
    log: () => {},
    status: () => base(),
    counts: () => ({ records: 1, needsYou: 0 }),
    list: async () => [{ id: "ses_a", title: "OpenBoard: old" }, { id: "ses_b", title: "OpenBoard approvals" }],
    create: async () => { created++; return "new" },
    update: async (_id, title) => { updates.push(title) },
  })
  await notice.sync("start")
  await notice.sync("start")
  assert.equal(created, 0)
  assert.deepEqual(updates, ["OpenBoard: 1 records, 0 need you, runner on"])

  const logs: string[] = []
  const broken = createSessionNotice({
    now: () => 0,
    log: (message) => logs.push(message),
    status: () => base(),
    counts: () => ({ records: 0, needsYou: 0 }),
    list: async () => { throw new Error("session list down") },
    create: async () => "x",
    update: async () => {},
  })
  await broken.sync("start")
  assert.deepEqual(logs, ["session list down"])
})

test("a role cause is written at most once per 10 minutes", async () => {
  let now = 1_000
  const updates: string[] = []
  const quota = (message: string): StatusData => base({
    roles: [{ role: "planner", line: "suspended until later (level 1): quota" }],
    errors: [{ ts: "t", role: "planner", kind: "quota", message, untrusted: true }],
  })
  let message = "quota exceeded (429)"
  let mode: "ready" | "cause" | "resume" = "ready"
  const notice = createSessionNotice({
    now: () => now,
    log: () => {},
    status: () => mode === "cause" ? quota(message) : base(),
    counts: () => ({ records: 3, needsYou: 1 }),
    list: async () => [],
    create: async () => "ses",
    update: async (_id, title) => { updates.push(title) },
  })
  await notice.sync("start")
  mode = "cause"
  await notice.sync("cause", "planner")
  message = "quota exceeded again"
  await notice.sync("cause", "planner")
  assert.equal(updates.length, 1)
  now += 10 * 60 * 1000
  await notice.sync("cause", "planner")
  assert.equal(updates.length, 2)
  assert.match(updates[1]!, /quota exceeded again/)
  mode = "resume"
  await notice.sync("resume")
  assert.equal(updates.length, 3)
})
