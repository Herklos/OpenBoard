import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { acquireLock, lockedMessage, processStart, readLock, LockHeld } from "../src/lock.ts"
import { EventLog } from "../src/events.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { tmp, tmpProject } from "./helpers.ts"
import { protectedPaths, readDenies, sandboxEnv, sandboxUsable, wrapShell } from "../src/sandbox.ts"

const modulePath = (name: string) => JSON.stringify(new URL(`../src/${name}.ts`, import.meta.url).href)
const pause = `
  import { createInterface } from "node:readline";
  const commands = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
`
const contender = `
  import { acquireLock, LockHeld } from ${modulePath("lock")};
  ${pause}
  console.log("ready");
  const at = Number(String((await commands.next()).value).trim());
  while (Date.now() < at) {}
  try {
    const lock = acquireLock(process.argv[1]);
    console.log("won");
    await commands.next();
    lock.release();
  } catch (e) {
    if (!(e instanceof LockHeld)) throw e;
    console.log("refused");
  }
  process.stdin.destroy();
`

function child(t: TestContext, script: string, arg: string) {
  const p = spawn(process.execPath, ["--input-type=module", "-e", script, arg], { stdio: ["pipe", "pipe", "inherit"] })
  const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]()
  const exit = once(p, "exit")
  t.after(async () => { p.kill("SIGKILL"); await exit })
  return { p, exit, send: (s: string) => p.stdin.write(s + "\n"), line: async () => (await lines.next()).value }
}

test("take and release preserve the free file, and a live owner cannot be displaced", (t) => {
  const dir = tmp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const held = acquireLock(dir)
  assert.deepEqual(readLock(dir), held.owner)
  assert.throws(() => acquireLock(dir), LockHeld)
  held.release()
  assert.equal(readFileSync(join(dir, ".lock"), "utf8"), "")
  assert.equal(readLock(dir), undefined)
  const next = acquireLock(dir)
  assert.notEqual(next.owner.id, held.owner.id)
  held.release()
  assert.deepEqual(readLock(dir), next.owner)
  next.release()
})

function isZombie(pid: number): boolean {
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      return stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[0] === "Z"
    } catch { return false }
  }
  const ps = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", timeout: 1000 })
  return ps.status === 0 && ps.stdout.trim().startsWith("Z")
}

test("a zombie pid does not keep the lock", async (t) => {
  const dir = tmp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const parent = spawn("/bin/sh", ["-c", "sleep 0 & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore"] })
  t.after(() => parent.kill("SIGKILL"))
  const text = await new Promise<string>((resolve, reject) => {
    let buf = ""
    parent.stdout!.setEncoding("utf8")
    parent.stdout!.on("data", (c) => { buf += c; if (buf.includes("\n")) resolve(buf) })
    parent.once("error", reject)
    parent.once("exit", () => reject(new Error("zombie parent exited")))
  })
  const pid = Number(text.trim())
  let zombie = false
  const confirmed = Date.now() + 2000
  while (Date.now() < confirmed) {
    zombie = isZombie(pid)
    if (zombie) break
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.equal(zombie, true)
  const start = processStart(pid)
  assert.ok(start)
  writeFileSync(join(dir, ".lock"), JSON.stringify({ pid, start, id: "zombie" }))
  assert.equal(readLock(dir), undefined)
  const held = acquireLock(dir)
  held.release()
})

test("a live unrelated pid with a different or unparseable start is not the holder", (t) => {
  const dir = tmp()
  const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"])
  t.after(() => { holder.kill(); rmSync(dir, { recursive: true, force: true }) })
  assert.ok(holder.pid)
  const observed = processStart(holder.pid!)
  assert.ok(observed && observed !== "unknown")
  for (const start of ["not-a-start", "unknown", "Mon Jan 1 00:00:00 1999"]) {
    writeFileSync(join(dir, ".lock"), JSON.stringify({ pid: holder.pid, start, id: "stale" }))
    assert.equal(readLock(dir), undefined, start)
  }
})

const psDenied = () => {
  const ps = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8", timeout: 1000 })
  return (ps.error as NodeJS.ErrnoException | undefined)?.code === "EPERM" || (process.platform === "darwin" && ps.status !== 0)
}

test("a reused pid is refused inside the real sandbox", { skip: !sandboxUsable() && "sandbox not usable" }, (t) => {
  const dir = tmp()
  const home = tmp()
  const denies = readDenies({ HOME: home }).active
  const guarded = protectedPaths(home, { HOME: home })
  const env = { ...process.env, HOME: home, ...sandboxEnv(guarded, process.platform, denies) }
  const probe = spawnSync("bash", ["-c", wrapShell("/bin/ps -o lstart= -p 1", "/bin/bash", guarded, process.platform, denies)], { cwd: dir, encoding: "utf8", env })
  if (probe.error || probe.status !== 0) {
    t.skip("sandbox not usable")
    return
  }
  const script = `import { acquireLock, readLock, processStart } from ${modulePath("lock")}; import { writeFileSync } from "node:fs"; import { join } from "node:path"; const dir = ${JSON.stringify(dir)}; const start = processStart(process.pid); if (!start) process.exit(2); writeFileSync(join(dir, ".lock"), JSON.stringify({ pid: process.pid, start: start + "-old", id: "abcdef" })); if (readLock(dir) !== undefined) process.exit(3); const held = acquireLock(dir); if (held.owner.start !== start) process.exit(4); held.release();`
  const wrapped = wrapShell(`node --experimental-strip-types -e ${JSON.stringify(script)}`, "/bin/bash", guarded, process.platform, denies)
  const run = spawnSync("bash", ["-c", wrapped], { cwd: dir, encoding: "utf8", env })
  assert.equal(run.status, 0, run.stderr + run.stdout)
})

test("8 processes race for a free lock", { timeout: 15000 }, async (t) => {
  const dir = tmp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  acquireLock(dir).release()
  const n = 8
  const children = Array.from({ length: n }, () => child(t, contender, dir))
  assert.deepEqual(await Promise.all(children.map((p) => p.line())), Array(n).fill("ready"))
  const at = String(Date.now() + 200)
  for (const p of children) p.send(at)
  const results = await Promise.all(children.map((p) => p.line()))
  assert.equal(results.filter((r) => r === "won").length, 1, results.join(", "))
  assert.equal(results.filter((r) => r === "refused").length, n - 1)
  children[results.indexOf("won")]!.send("release")
  for (const p of children) assert.deepEqual(await p.exit, [0, null])
})

test("opening a second log in the same process refuses and closing twice is safe", (t) => {
  const dir = tmp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, "events.ndjson")
  const first = EventLog.open(path)
  assert.throws(() => EventLog.open(path), LockHeld)
  first.close()
  const second = EventLog.open(path)
  first.close()
  second.append("test", {}, "now")
  second.close()
  assert.deepEqual(EventLog.verify(path), { ok: true, events: 1, tornBytes: 0 })
})

test("read-only board and CLI can read while the journal is locked", (t) => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const env = { HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), PATH: "/nonexistent" }
  try {
    const record = b.file({ kind: "spec_row", title: "Live writer" }, "planner")
    assert.throws(() => Board.open(p.log, b.config), (e: { code?: string; message: string }) => {
      assert.equal(e.code, "board_locked")
      assert.match(e.message, new RegExp(`read-only: the journal is held by pid ${process.pid} \\(.*started .+\\)`))
      assert.match(e.message, /retries every 5 s and takes over when the holder exits/)
      return true
    })
    const ro = Board.openReadOnly(p.log, b.config)
    assert.equal(ro.list()[0]?.id, record.id)
    ro.close()
    assert.match(p.cli(["list"]).out, /Live writer/)
    assert.match(p.cli(["show", record.id]).out, /Live writer/)
    const verify = p.cli(["verify"])
    assert.equal(verify.code, 0)
    assert.match(verify.out, new RegExp(`writer: pid ${process.pid} holds the journal \\(live\\)`))
    const lockPath = join(p.dir, ".board/log/.lock")
    const before = readFileSync(lockPath)
    const doctor = p.cli(["doctor"], env).out
    assert.deepEqual(readFileSync(lockPath), before)
    assert.equal(readLock(join(p.dir, ".board/log"))?.id, b.lockOwner?.id)
    assert.match(doctor, new RegExp(`warn +lock: held by live pid ${process.pid}.*started .*; takeover every \\d+ s`))
  } finally { b.close() }
  assert.match(p.cli(["doctor"], env).out, /ok +lock: free; takeover every \d+ s/)
})

test("Board.open works inside the real sandbox profile", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const home = tmp()
  const script = `import { Board } from ${modulePath("store")}; import { loadConfig } from ${modulePath("config")}; const b = Board.open(${JSON.stringify(p.log)}, loadConfig(${JSON.stringify(join(p.dir, ".board"))})); b.file({ kind: "spec_row", title: "inside" }, "planner"); b.close();`
  const guarded = protectedPaths(home, { HOME: home })
  const denies = readDenies({ HOME: home }).active
  const wrapped = wrapShell(`node --experimental-strip-types -e ${JSON.stringify(script)}`, "/bin/bash", guarded, process.platform, denies)
  const run = spawnSync("bash", ["-c", wrapped], { cwd: p.dir, encoding: "utf8", env: { ...process.env, HOME: home, ...sandboxEnv(guarded, process.platform, denies) } })
  assert.equal(run.status, 0, run.stderr + run.stdout)
})

test("a second writer is refused during a two-process append workload", { timeout: 15000 }, async (t) => {
  const dir = tmp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, "events.ndjson")
  const writer = child(t, `
    import { EventLog } from ${modulePath("events")};
    ${pause}
    const log = EventLog.open(process.argv[1]);
    const append = (i) => log.append("test", { i }, "now");
    append(0);
    console.log("writing");
    await commands.next();
    for (let i = 1; i < 199; i++) {
      append(i);
      await new Promise(setImmediate);
    }
    await commands.next();
    append(199);
    log.close();
    process.stdin.destroy();
  `, path)
  assert.equal(await writer.line(), "writing")
  writer.send("continue")
  const other = child(t, `
    import { EventLog } from ${modulePath("events")};
    import { LockHeld } from ${modulePath("lock")};
    try { EventLog.open(process.argv[1]); console.log("won"); }
    catch (e) { if (!(e instanceof LockHeld)) throw e; console.log("refused"); }
  `, path)
  assert.equal(await other.line(), "refused")
  const count = EventLog.openReadOnly(path).events.length
  assert.ok(count >= 1 && count < 200)
  writer.send("finish")
  assert.deepEqual(await writer.exit, [0, null])
  assert.deepEqual(EventLog.verify(path), { ok: true, events: 200, tornBytes: 0 })
  assert.equal(readFileSync(path, "utf8").trimEnd().split("\n").length, 200)
})

test("the plugin serves current reads and refuses writes while another writer holds the lock", async (t) => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
  const registered = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: string }>>()
  let close: (() => void) | undefined
  const ctx = {
    location: { directory: p.dir },
    tool: { transform: (f: Function) => f({ add: (def: any) => registered.set(def.name, def.execute) }), hook() {} },
    rpc: { register() {} }, shell: { hook() {} }, permission: { hook() {} },
    session: { list: async () => [], update: async () => {}, create: async () => ({ id: "s-reader" }) },
  }
  try {
    close = await plugin.setup(ctx)
    const record = b.file({ kind: "spec_row", title: "Filed after startup" }, "planner")
    const call = (name: string, input = {}) => registered.get(name)!(input, { sessionID: "reader", agent: "builder" })
    assert.match((await call("board_list")).content, /Filed after startup/)
    assert.match((await call("board_get", { id: record.id })).content, /Filed after startup/)
    const health = JSON.parse((await call("board_health")).content)
    assert.ok(["Healthy", "At risk", "Unhealthy"].includes(health.tag))
    assert.ok(Array.isArray(health.checks))
    const next = JSON.parse((await call("board_next")).content)
    assert.ok(Array.isArray(next.items))
    for (const [name] of registered) {
      if (name === "board_list" || name === "board_get" || name === "board_status" || name === "board_health" || name === "board_next") continue
      await assert.rejects(call(name), (e: Error) => {
        const r = JSON.parse(e.message)
        if (name === "board_say" || name === "board_propose") return r.error === "interactive_only"
        return r.error === "board_locked" && r.message.includes(String(process.pid)) && r.message.includes("read-only") && r.message.includes("retries every 5 s and takes over when the holder exits") && typeof r.next === "string" && r.next.length > 0
      })
    }
    const status = JSON.parse((await call("board_status")).content)
    assert.match(status.text, new RegExp(`Server: read-only \\(held by pid ${process.pid}, started .+\\)\\. Retrying every 5 s, last try \\d{2}:\\d{2}:\\d{2} UTC, next \\d{2}:\\d{2}:\\d{2} UTC\\.`))
    assert.deepEqual(EventLog.verify(p.log), { ok: true, events: 1, tornBytes: 0 })
    await close()
    close = undefined
    b.close()
    await assert.rejects(plugin.setup({ ...ctx, tool: { transform() { throw new Error("setup failed") } } }), /setup failed/)
    assert.equal(readLock(join(p.dir, ".board/log")), undefined)
  } finally { await close?.(); b.close(); process.env = original }
})

test("a live opencode holder is never told to be stopped; any other holder is", async (t) => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  t.after(() => rmSync(p.dir, { recursive: true, force: true }))
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)", "opencode"])
  t.after(() => child.kill())
  const start = processStart(child.pid!)!
  mkdirSync(join(p.dir, ".board/log"), { recursive: true })
  writeFileSync(join(p.dir, ".board/log/.lock"), JSON.stringify({ pid: child.pid, start, id: "oc" }))
  assert.throws(() => Board.open(p.log, loadConfig(join(p.dir, ".board"))), (e: { message: string; next?: string }) => {
    for (const text of [e.message, e.next!]) {
      assert.doesNotMatch(text, /Stop that process/)
      assert.match(text, /openboard (file|approve)/)
    }
    return true
  })
  assert.match(lockedMessage({ pid: 1, start: "x" }, "node scripts/other.js", 5), /Stop that process/)
})

