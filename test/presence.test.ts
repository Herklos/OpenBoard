import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { EventLog } from "../src/events.ts"
import { processStart } from "../src/lock.ts"
import { writeProjections } from "../src/projections.ts"
import { Presence, type Timer, type Timers } from "../src/presence.ts"
import { loadConfig } from "../src/config.ts"
import { Board, BoardError } from "../src/store.ts"
import { readyTask, tmp, tmpProject } from "./helpers.ts"

function clock(start = "2026-12-10T12:00:00.000Z") {
  let now = new Date(start)
  const queue: { at: number; fn: () => void; dead: boolean }[] = []
  const timers: Timers = {
    delay(ms, fn): Timer {
      const item = { at: now.getTime() + ms, fn, dead: false }
      queue.push(item)
      return { clear() { item.dead = true } }
    },
  }
  return {
    now: () => new Date(now),
    timers,
    random: () => 0,
    advance(ms: number) { now = new Date(now.getTime() + ms) },
    fire() {
      const due = queue.filter((item) => !item.dead && item.at <= now.getTime()).sort((a, b) => a.at - b.at)
      for (const item of due) {
        item.dead = true
        item.fn()
      }
      return due.length
    },
  }
}

function project() {
  const dir = tmp()
  mkdirSync(join(dir, "log"), { recursive: true })
  return { dir, logPath: join(dir, "log", "events.ndjson"), config: loadConfig(dir) }
}

function hold(pid: number, start: string, id = "holder") {
  return JSON.stringify({ pid, start, id })
}

test("a reader stays a reader while the holder is alive and takes over on the next interval", async (t) => {
  const p = project()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"])
  t.after(() => child.kill())
  const start = processStart(child.pid!)
  assert.ok(start)
  writeFileSync(join(p.dir, "log", ".lock"), hold(child.pid!, start!))
  const c = clock()
  let noted = 0
  const presence = await Presence.open({
    logPath: p.logPath, config: p.config, now: c.now, timers: c.timers, random: c.random, eager: true,
    onWriter: (board, info) => {
      noted++
      board.note("server_started", { takeover: info.takeover, previous: info.previous, pid: process.pid })
    },
    onDemote: () => {},
  })
  assert.equal(presence.mode, "reader")
  assert.equal(noted, 0)
  child.kill("SIGKILL")
  await new Promise((r) => child.once("exit", r))
  assert.equal(c.fire(), 0)
  assert.equal(presence.mode, "reader")
  c.advance(4999)
  c.fire()
  assert.equal(presence.mode, "reader")
  c.advance(1)
  c.fire()
  await new Promise((r) => setImmediate(r))
  assert.equal(presence.mode, "writer")
  assert.equal(noted, 1)
  const started = EventLog.openReadOnly(p.logPath).events.find((e) => e.type === "server_started")
  assert.equal(started?.data.takeover, true)
  assert.equal((started?.data.previous as { pid: number }).pid, child.pid)
  await presence.close()
})

test("a changed lock demotes the writer without a second writer", async (t) => {
  const p = project()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  const c = clock()
  const presence = await Presence.open({
    logPath: p.logPath, config: p.config, now: c.now, timers: c.timers, random: () => 0, eager: true, sweepMs: 1000,
    onWriter: (board) => { board.note("server_started", { pid: process.pid, takeover: false }) },
    onDemote: () => {},
  })
  const before = EventLog.openReadOnly(p.logPath).events.length
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"])
  t.after(() => child.kill())
  const start = processStart(child.pid!)
  assert.ok(start)
  writeFileSync(join(p.dir, "log", ".lock"), hold(child.pid!, start!, "other"))
  await presence.sweepNow()
  assert.equal(presence.mode, "reader")
  assert.equal(EventLog.openReadOnly(p.logPath).events.length, before)
  assert.equal(JSON.parse(readFileSync(join(p.dir, "log", ".lock"), "utf8")).id, "other")
  await presence.close()
})

test("a lock taken between detection and the demotion write adds no events", async (t) => {
  const p = project()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"])
  t.after(() => child.kill())
  const start = processStart(child.pid!)
  assert.ok(start)
  const c = clock()
  let steal = false
  const presence = await Presence.open({
    logPath: p.logPath, config: p.config, timers: c.timers, random: () => 0, eager: true, sweepMs: 1000,
    now: () => {
      if (steal) writeFileSync(join(p.dir, "log", ".lock"), hold(child.pid!, start!, "thief"))
      return c.now()
    },
    onWriter: (board) => { board.note("server_started", { pid: process.pid, takeover: false }) },
    onDemote: (board, write) => { if (write) board.note("runner_stopped", { reason: "demoted" }) },
  })
  const before = EventLog.openReadOnly(p.logPath).events.length
  unlinkSync(join(p.dir, "log", ".lock"))
  steal = true
  await presence.sweepNow()
  assert.equal(presence.mode, "reader")
  const events = EventLog.openReadOnly(p.logPath).events
  assert.equal(events.length, before)
  assert.equal(events.some((e) => e.type === "server_demoted" || e.type === "runner_stopped"), false)
  assert.equal(JSON.parse(readFileSync(join(p.dir, "log", ".lock"), "utf8")).id, "thief")
  await presence.close()
})

test("claim refuses while a live holder owns the lock, before any write and during a slow demotion", async (t) => {
  const p = project()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"])
  t.after(() => child.kill())
  const start = processStart(child.pid!)
  assert.ok(start)
  const c = clock()
  let release: () => void = () => {}
  let entered = false
  const presence = await Presence.open({
    logPath: p.logPath, config: p.config, now: c.now, timers: c.timers, random: () => 0, eager: true, sweepMs: 1000,
    onWriter: (board) => { board.note("server_started", { pid: process.pid, takeover: false }) },
    onDemote: () => {
      entered = true
      return new Promise<void>((r) => { release = r })
    },
  })
  const before = EventLog.openReadOnly(p.logPath).events.length
  writeFileSync(join(p.dir, "log", ".lock"), hold(child.pid!, start!, "other"))
  await assert.rejects(presence.claim(), (e: unknown) => {
    assert.ok(e instanceof BoardError)
    assert.equal(e.code, "board_locked")
    assert.match(e.message, new RegExp(`pid ${child.pid}`))
    assert.match(e.message, /retries every \d+ s and takes over when the holder exits/)
    assert.equal(typeof e.next, "string")
    return true
  })
  assert.equal(EventLog.openReadOnly(p.logPath).events.length, before)
  for (let i = 0; i < 10 && !entered; i++) await new Promise((r) => setImmediate(r))
  assert.equal(entered, true)
  assert.equal(presence.mode, "writer")
  await assert.rejects(presence.claim(), (e: unknown) => {
    assert.ok(e instanceof BoardError)
    assert.equal(e.code, "board_locked")
    return true
  })
  assert.equal(EventLog.openReadOnly(p.logPath).events.length, before)
  release()
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
  assert.equal(presence.mode, "reader")
  assert.equal(EventLog.openReadOnly(p.logPath).events.length, before)
  await presence.close()
})

test("a second plugin setup in this process stops the first with plugin_reloaded", async (t) => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const cfgPath = join(p.dir, ".board/config.yaml")
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8").replace(/require_configured_model:\s*true/, "require_configured_model: false"))
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  readyTask({ dir: p.dir, logPath: p.log, board, reopen: () => board })
  board.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_RUNNER: "1" }
  let n = 0
  const waiting = new Map<string, () => void>()
  const ctx = {
    location: { directory: p.dir },
    tool: { transform(f: Function) { f({ add() {} }) }, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) }, shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      list: async () => [], update: async () => {},
      create: async () => ({ id: `ses-${++n}` }),
      get: async () => ({}), context: async () => [],
      prompt: async () => {},
      wait: (sessionID: string) => new Promise<void>((resolve) => waiting.set(sessionID, resolve)),
      interrupt: async (input: { sessionID: string }) => { waiting.get(input.sessionID)?.() },
      form: { create: async () => ({ id: "f" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: { model: { providerID: "openai", id: "gpt-6.2-sol" } } }) },
  }
  let first: (() => Promise<void>) | undefined
  let second: (() => Promise<void>) | undefined
  try {
    first = await plugin.setup(ctx)
    for (let i = 0; i < 50; i++) {
      const read = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
      const started = read.events.some((e) => e.type === "runner_started")
      read.close()
      if (started) break
      await new Promise((r) => setTimeout(r, 20))
    }
    second = await plugin.setup({ ...ctx, tool: { transform(f: Function) { f({ add() {} }) }, hook() {} } })
    await first()
    first = undefined
    const read = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const stopped = read.events.filter((e) => e.type === "runner_stopped").at(-1)
    read.close()
    assert.equal(stopped?.data.reason, "plugin_reloaded")
    assert.equal(stopped?.data.outcome, "neutral")
  } finally {
    await first?.()
    await second?.()
    process.env = original
  }
})

const planner = { session: "ses-old", model: "anthropic/claude", agent: "planner" }

test("a second writer releases a lease claimed under the previous server", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const config = loadConfig(join(p.dir, ".board"))
  const first = Board.open(p.log, config)
  first.note("server_started", { pid: 111, lock_start: "100" })
  const filed = first.file({ kind: "spec_row", title: "held" })
  first.claim("planner", planner)
  first.close()
  const presence = await Presence.open({
    logPath: p.log, config, eager: true,
    onWriter: (board) => {
      board.note("server_started", { pid: process.pid, lock_start: "200" })
      board.releaseOrphanLeases()
    },
    onDemote: () => {},
  })
  try {
    const rec = presence.board.get(filed.id)
    assert.equal(rec.run.phase, "queued")
    assert.equal(rec.run.lease, undefined)
    const released = presence.board.events.filter((e) => e.type === "lease_released")
    assert.equal(released.length, 1)
    assert.equal(released[0]!.data.reason, "server_restart")
    assert.equal(released[0]!.data.session, "ses-old")
    assert.equal(released[0]!.data.id, filed.id)
    assert.deepEqual(released[0]!.data.previous, { pid: 111, start: "100" })
    const again = presence.board.claim("planner", { ...planner, session: "ses-new" })
    assert.equal("resumed_from" in again && again.resumed_from?.summary, "the previous server stopped")
    writeProjections(join(p.dir, ".board"), presence.board)
  } finally {
    await presence.close()
  }
  const verify = p.cli(["verify"])
  assert.equal(verify.code, 0, verify.out)
})

test("a dead pid releases the lease as server_restart", (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  try {
    board.note("server_started", { pid: 111, lock_start: "Mon Dec 14 17:45:16 2026" })
    const filed = board.file({ kind: "spec_row", title: "gone" })
    board.claim("planner", planner)
    board.note("server_started", { pid: process.pid, lock_start: processStart(process.pid) ?? "now" })
    board.releaseOrphanLeases()
    assert.equal(board.get(filed.id).run.phase, "queued")
    assert.equal(board.events.filter((e) => e.type === "lease_released")[0]?.data.reason, "server_restart")
  } finally { board.close() }
})

test("an ambiguous claim is not released and is noted once", (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  try {
    const filed = board.file({ kind: "spec_row", title: "old journal" })
    board.claim("planner", planner)
    board.note("server_started", { pid: process.pid, lock_start: "now" })
    board.releaseOrphanLeases()
    board.releaseOrphanLeases()
    assert.equal(board.get(filed.id).run.phase, "leased")
    const notes = board.events.filter((e) => e.type === "lease_release_skipped")
    assert.equal(notes.length, 1)
    assert.equal(notes[0]!.data.reason, "ambiguous")
    assert.equal(notes[0]!.data.id, filed.id)
  } finally { board.close() }
})

test("SIGKILL of the writer queues its lease before the next process continues", async (t) => {
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init", p.dir]).code, 0)
  writeFileSync(join(p.dir, ".board", "config.yaml"), readFileSync(join(p.dir, ".board", "config.yaml"), "utf8") + "server:\n  lock_retry_seconds: 1\n")
  const worker = `
    import { Presence } from ${JSON.stringify(new URL("../src/presence.ts", import.meta.url).href)};
    import { loadConfig } from ${JSON.stringify(new URL("../src/config.ts", import.meta.url).href)};
    const root = process.argv[1];
    const logPath = root + "/.board/log/events.ndjson";
    const config = loadConfig(root + "/.board");
    const presence = await Presence.open({
      logPath, config, eager: true,
      onWriter: (board, info) => {
        board.note("server_started", { takeover: info.takeover === true, previous: info.previous, pid: process.pid, lock_start: "proc" });
        board.releaseOrphanLeases();
        if (process.env.CLAIM === "1") {
          board.file({ kind: "spec_row", title: "held" });
          board.claim("planner", { session: "ses-dead", model: "anthropic/claude", agent: "planner" });
        }
        console.log("writer");
      },
      onDemote: () => {},
    });
    console.log(presence.mode);
    setInterval(() => {}, 1000);
  `
  const spawnWorker = (claim: boolean) => spawn(process.execPath, ["--input-type=module", "-e", worker, p.dir], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ...(claim ? { CLAIM: "1" } : {}) },
  })
  const first = spawnWorker(true)
  t.after(() => first.kill())
  const lines = readLines(first)
  assert.equal(await lines.next(), "writer")
  const second = spawnWorker(false)
  t.after(() => second.kill())
  const secondLines = readLines(second)
  assert.equal(await secondLines.next(), "reader")
  first.kill("SIGKILL")
  await new Promise((resolve) => first.once("exit", resolve))
  const budgetMs = 2 * (1000 + 1000) + 1500
  const deadline = Date.now() + budgetMs
  let took = false
  while (Date.now() < deadline && !took) {
    const line = await secondLines.next(deadline - Date.now())
    if (line === "writer") took = true
  }
  assert.equal(took, true)
  second.kill("SIGTERM")
  await new Promise((r) => second.once("exit", r))
  const events = EventLog.openReadOnly(p.log).events
  const seqs = events.map((e) => e.seq)
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1))
  assert.equal(new Set(seqs).size, seqs.length)
  const released = events.filter((e) => e.type === "lease_released")
  assert.equal(released.length, 1)
  assert.equal(released[0]!.data.reason, "server_restart")
  assert.equal(released[0]!.data.session, "ses-dead")
  const after = events.filter((e) => e.seq > released[0]!.seq && JSON.stringify(e.data).includes("ses-dead"))
  assert.deepEqual(after, [])
  const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
  try {
    const held = board.list().find((r) => r.title === "held")
    assert.equal(held?.run.phase, "queued")
    writeProjections(join(p.dir, ".board"), board)
  } finally { board.close() }
  const verify = p.cli(["verify"])
  assert.equal(verify.code, 0, verify.out)
})

function readLines(child: ReturnType<typeof spawn>) {
  let buf = ""
  const lines: string[] = []
  const waiters: ((line: string) => void)[] = []
  const push = (line: string) => {
    const waiter = waiters.shift()
    if (waiter) waiter(line)
    else lines.push(line)
  }
  child.stdout!.on("data", (chunk) => {
    buf += chunk.toString()
    let i
    while ((i = buf.indexOf("\n")) >= 0) {
      push(buf.slice(0, i).trim())
      buf = buf.slice(i + 1)
    }
  })
  return {
    next: (ms = 3000) => new Promise<string>((resolve, reject) => {
      const ready = lines.shift()
      if (ready !== undefined) return resolve(ready)
      const timer = setTimeout(() => reject(new Error("no line")), ms)
      waiters.push((line) => { clearTimeout(timer); resolve(line) })
    }),
  }
}

test("claim does not tell the caller to stop a live opencode holder", async (t) => {
  const p = project()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)", "opencode"])
  t.after(() => child.kill())
  writeFileSync(join(p.dir, "log", ".lock"), hold(child.pid!, processStart(child.pid!)!, "oc"))
  const presence = await Presence.open({ logPath: p.logPath, config: p.config, random: () => 0, eager: false, sweepMs: 1000 })
  await assert.rejects(presence.claim(), (e: unknown) => {
    assert.ok(e instanceof BoardError)
    assert.doesNotMatch(e.message + e.next, /Stop that process/)
    assert.match(e.next!, /openboard (file|approve)/)
    return true
  })
  await presence.close()
})
