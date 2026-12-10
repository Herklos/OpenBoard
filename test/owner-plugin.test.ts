import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpProject, A, PASS, readyTask, approvedSpecAndTask } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { sandboxUsable } from "../src/sandbox.ts"

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)) }

test("/file through the owner agent files a spec row", async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
  const registered = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: string }>>()
  const ctx = {
    location: { directory: p.dir },
    tool: { transform: (f: Function) => f({ add: (def: any) => registered.set(def.name, def.execute) }), hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) }, shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: { list: async () => [], update: async () => {}, create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: {} }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    const filed = JSON.parse((await registered.get("board_file")!({ kind: "spec_row", title: "Retry bound" }, { sessionID: "owner-session", agent: "owner" })).content)
    assert.equal(filed.id, "S-1")
    assert.equal(filed.step, "planner.draft_spec")
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("/requeue through the owner agent sends a held record back; a builder is refused", async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const { task } = approvedSpecAndTask({ dir: p.dir, logPath: p.log, board, reopen: () => board })
  board.claim("builder", A)
  board.requestApproval(A.session, task.id, "the check is not green")
  board.decide(task.id, "reject", "not yet")
  board.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
  const registered = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: string }>>()
  const ctx = {
    location: { directory: p.dir },
    tool: { transform: (f: Function) => f({ add: (def: any) => registered.set(def.name, def.execute) }), hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) }, shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: { list: async () => [], update: async () => {}, create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: {} }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    const sent = JSON.parse((await registered.get("board_requeue")!({ id: task.id, note: "try the other index" }, { sessionID: "owner-session", agent: "owner" })).content)
    assert.equal(sent.phase, "queued")
    await assert.rejects(registered.get("board_requeue")!({ id: task.id }, { sessionID: "b", agent: "builder" }), /owner_only/)
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("board_status reports an unreadable family and the same family as the work", async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const boot = async (model: { providerID: string; id: string } | undefined) => {
    const p = tmpProject()
    assert.equal(p.cli(["init", p.dir]).code, 0)
    const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
    const s = board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
    board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
    board.submit("s-plan", s.id, { summary: "draft" })
    board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
    board.verify("s-crit", s.id, { verdict: "accept" })
    board.decide(s.id, "approve")
    const task = board.file({ kind: "task", title: "Bound retries", cites: [s.id] }, "builder")
    board.claim("builder", A)
    board.submit(A.session, task.id, { evidence: PASS })
    board.close()
    const original = process.env
    process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
    const registered = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: string }>>()
    const ctx = {
      location: { directory: p.dir },
      tool: { transform: (f: Function) => f({ add: (def: any) => registered.set(def.name, def.execute) }), hook() {} },
      rpc: { register: async () => ({ events: { emit: async () => {} } }) }, shell: { hook() {} }, permission: { hook() {} },
      storage: { get: async () => undefined, set: async () => {} },
      session: { list: async () => [], update: async () => {}, create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
      event: { subscribe: async function* () {} },
      agent: { get: async () => ({ data: model ? { model } : {} }) },
    }
    let close: (() => void) | undefined
    try {
      close = await plugin.setup(ctx)
      return JSON.parse((await registered.get("board_status")!({}, { sessionID: "owner-session", agent: "owner" })).content).text as string
    } finally {
      close?.()
      process.env = original
      rmSync(p.dir, { recursive: true, force: true })
    }
  }
  assert.match(await boot(undefined), /blocked: the family of reviewer cannot be read/)
  assert.match(await boot({ providerID: "openai", id: "gpt-6.2-sol" }), /blocked: same family as the work \(openai\)/)
})

test("an ask permission other than shell stops the runner session", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const cfgPath = join(p.dir, ".board/config.yaml")
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8") + "runner:\n  enabled: true\n")
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const s = seeded.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  seeded.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  seeded.submit("s-plan", s.id, { summary: "draft" })
  seeded.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  seeded.verify("s-crit", s.id, { verdict: "accept" })
  seeded.decide(s.id, "approve")
  seeded.file({ kind: "task", title: "Bound retries", cites: [s.id] }, "builder")
  seeded.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state") }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  const perms: ((e: any) => Promise<void>)[] = []
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} },
    permission: { hook(_name: string, fn: (e: any) => Promise<void>) { perms.push(fn) } },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      create: async () => ({ id: "ses-runner" }),
      prompt: async () => {},
      wait: () => new Promise(() => {}),
      interrupt: async () => {},
      list: async () => [],
      update: async () => {},
      get: async () => ({}),
      context: async () => [],
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: { permissions: [] } }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    await settle()
    await perms[0]!({ action: "edit", effect: "ask", resources: ["src/app.ts"], sessionID: "ses-runner", agent: "builder" })
    await settle()
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const stopped = board.events.filter((e) => e.type === "runner_stopped").at(-1)
    assert.equal(stopped?.data.reason, "permission_pending")
    assert.equal(stopped?.data.cause.action, "edit")
    board.close()
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("a shell ask journals the agent command, not the sandbox wrapper", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const cfgPath = join(p.dir, ".board/config.yaml")
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8") + "runner:\n  enabled: true\n")
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const s = seeded.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  seeded.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  seeded.submit("s-plan", s.id, { summary: "draft" })
  seeded.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  seeded.verify("s-crit", s.id, { verdict: "accept" })
  seeded.decide(s.id, "approve")
  seeded.file({ kind: "task", title: "Bound retries", cites: [s.id] }, "builder")
  seeded.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state") }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  const shells: ((e: any) => void)[] = []
  const perms: ((e: any) => Promise<void>)[] = []
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook(_name: string, fn: (e: any) => void) { shells.push(fn) } },
    permission: { hook(_name: string, fn: (e: any) => Promise<void>) { perms.push(fn) } },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      create: async () => ({ id: "ses-runner" }),
      prompt: async () => {},
      wait: () => new Promise(() => {}),
      interrupt: async () => {},
      list: async () => [],
      update: async () => {},
      get: async () => ({}),
      context: async () => [],
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: { permissions: [] } }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    await settle()
    const command = "ls -la " + "n ".repeat(200)
    const ev = { command, shell: "/bin/bash", env: {} as Record<string, string> }
    shells[0]!(ev)
    assert.notEqual(ev.command, command)
    await perms[0]!({ action: "shell", resources: [ev.command], sessionID: "ses-runner", agent: "builder" })
    await settle()
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const stopped = board.events.filter((e) => e.type === "runner_stopped").at(-1)
    assert.equal(stopped?.data.cause.resource, command.slice(0, 300))
    assert.ok(!String(stopped?.data.cause.resource).includes("sandbox-exec"))
    assert.ok(!String(stopped?.data.cause.resource).includes("bwrap"))
    board.close()
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("a shell ask stops a runner session when the command is not classifiable or missing from the map", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const cfgPath = join(p.dir, ".board/config.yaml")
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8") + "runner:\n  enabled: true\n")
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const s = seeded.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  seeded.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  seeded.submit("s-plan", s.id, { summary: "draft" })
  seeded.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  seeded.verify("s-crit", s.id, { verdict: "accept" })
  seeded.decide(s.id, "approve")
  seeded.file({ kind: "task", title: "Bound retries", cites: [s.id] }, "builder")
  seeded.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state") }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  const shells: ((e: any) => void)[] = []
  const perms: ((e: any) => Promise<void>)[] = []
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook(_name: string, fn: (e: any) => void) { shells.push(fn) } },
    permission: { hook(_name: string, fn: (e: any) => Promise<void>) { perms.push(fn) } },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      create: async () => ({ id: "ses-runner" }),
      prompt: async () => {},
      wait: () => new Promise(() => {}),
      interrupt: async () => {},
      list: async () => [],
      update: async () => {},
      get: async () => ({}),
      context: async () => [],
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: { permissions: [{ action: "shell", resource: "*", effect: "allow" }] } }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    await settle()
    const command = "echo $HOME && cat `echo x` > out"
    const ev = { command, shell: "/bin/bash", env: {} as Record<string, string> }
    shells[0]!(ev)
    await perms[0]!({ action: "shell", effect: "ask", resources: [ev.command], sessionID: "person", agent: "builder" })
    await settle()
    const quiet = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    assert.equal(quiet.events.filter((e) => e.type === "runner_stopped").length, 0)
    quiet.close()
    await perms[0]!({ action: "shell", effect: "ask", resources: [ev.command], sessionID: "ses-runner", agent: "builder" })
    await settle()
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const stopped = board.events.filter((e) => e.type === "runner_stopped").at(-1)
    assert.equal(stopped?.data.reason, "permission_pending")
    assert.equal(stopped?.data.cause.resource, command)
    board.close()

    close?.()
    close = undefined
    const again = Board.open(p.log, loadConfig(join(p.dir, ".board")))
    again.file({ kind: "task", title: "Another", cites: [s.id] }, "builder")
    again.close()
    close = await plugin.setup(ctx)
    await settle()
    await perms[1]!({ action: "shell", effect: "ask", resources: ["rm -rf /tmp/not-in-map"], sessionID: "ses-runner", agent: "builder" })
    await settle()
    const board2 = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const missing = board2.events.filter((e) => e.type === "runner_stopped").at(-1)
    assert.equal(missing?.data.reason, "permission_pending")
    assert.equal(missing?.data.cause.resource, "rm -rf /tmp/not-in-map")
    board2.close()
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("a message update with no tool call pushes the runner idle stop back", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  writeFileSync(join(p.dir, ".board/config.yaml"), readFileSync(join(p.dir, ".board/config.yaml"), "utf8") + "runner:\n  enabled: true\n  idle_stop_seconds: 2\n")
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  readyTask({ board: seeded } as ReturnType<typeof import("./helpers.ts").tmpBoard>)
  seeded.close()
  const RealDate = Date
  let now = RealDate.now()
  class Clock extends RealDate {
    constructor(...args: ConstructorParameters<typeof RealDate>) {
      super(...(args.length ? args : [now]))
    }
    static now() { return now }
    static parse = RealDate.parse
    static UTC = RealDate.UTC
  }
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_SWEEP_MS: "20" }
  globalThis.Date = Clock as DateConstructor
  type Ev = { type: string; data: { sessionID?: string } }
  const listeners: { types: string[]; queue: Ev[]; wake: () => void }[] = []
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      create: async () => ({ id: "ses-text" }),
      prompt: async () => {},
      wait: () => new Promise(() => {}),
      interrupt: async () => {},
      list: async () => [],
      update: async () => {},
      get: async () => ({}),
      context: async () => [],
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: {
      subscribe({ types, signal }: { types: string[]; signal: AbortSignal }) {
        const bucket = { types, queue: [] as Ev[], wake: () => {} }
        listeners.push(bucket)
        return (async function* () {
          while (!signal.aborted) {
            if (!bucket.queue.length) await new Promise<void>((resolve) => { bucket.wake = resolve })
            const ev = bucket.queue.shift()
            if (ev) yield ev
          }
        })()
      },
    },
    agent: { get: async () => ({ data: { model: { providerID: "openai", id: "gpt-6.2-sol" }, permissions: [] } }) },
  }
  const emit = (ev: Ev) => {
    for (const bucket of listeners) if (bucket.types.includes(ev.type)) {
      bucket.queue.push(ev)
      bucket.wake()
    }
  }
  const stopped = () => readFileSync(p.log, "utf8").includes("runner_stopped")
  const started = () => readFileSync(p.log, "utf8").includes("runner_started")
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    const begun = RealDate.now()
    while (!started() && RealDate.now() - begun < 1000) await new Promise((r) => setTimeout(r, 20))
    assert.ok(started())
    now += 1500
    emit({ type: "message.part.updated", data: { sessionID: "ses-text" } })
    await new Promise((r) => setTimeout(r, 30))
    now += 1500
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(stopped(), false)
    now += 2001
    const later = RealDate.now()
    while (!stopped() && RealDate.now() - later < 500) await new Promise((r) => setTimeout(r, 20))
    assert.equal(stopped(), true)
    const line = readFileSync(p.log, "utf8").trim().split("\n").filter((l) => l.includes("runner_stopped")).at(-1)!
    assert.equal(JSON.parse(line).data.reason, "idle")
  } finally {
    close?.()
    globalThis.Date = RealDate
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})
