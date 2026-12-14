import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { join } from "node:path"
import { tmpProject, A, PASS, readyTask, approvedSpecAndTask } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { sandboxUsable, wrapShell } from "../src/sandbox.ts"
process.env.OPENBOARD_OPENCODE_BIN = "/nonexistent/opencode"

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
  let close: (() => Promise<void>) | undefined
  try {
    close = await plugin.setup(ctx)
    const filed = JSON.parse((await registered.get("board_file")!({ kind: "spec_row", title: "Retry bound" }, { sessionID: "owner-session", agent: "owner" })).content)
    assert.equal(filed.id, "S-1")
    assert.equal(filed.step, "planner.draft_spec")
    const boardDir = join(p.dir, ".board")
    const configPath = join(boardDir, "config.yaml")
    const initial = loadConfig(boardDir)
    const fileAsWriter = () => registered.get("board_file")!({ kind: "spec_row", title: "Live settings" }, { sessionID: "writer-session", agent: "new-writer" })
    const awaitNote = async (type: string, index = 0) => {
      for (let i = 0; i < 100; i++) {
        const board = Board.openReadOnly(p.log, initial)
        const note = board.events.filter((event) => event.type === type)[index]
        board.close()
        if (note) return note.data
        await delay(20)
      }
      assert.fail(`Missing ${type}`)
    }
    await assert.rejects(fileAsWriter(), /unknown_role/)
    const original = readFileSync(configPath, "utf8")
    const valid = original.replace(/^roles:$/m, "roles:\n  new-writer: { class: manager, writes: [spec_row] }")
    writeFileSync(configPath, valid)
    assert.deepEqual(await awaitNote("config_reloaded"), { changed: ["roles"] })
    assert.equal(JSON.parse((await fileAsWriter()).content).id, "S-2")
    writeFileSync(configPath, "roles: [\n")
    assert.equal(typeof (await awaitNote("config_reload_failed")).error, "string")
    assert.equal(JSON.parse((await fileAsWriter()).content).id, "S-3")
    writeFileSync(configPath, valid)
    assert.deepEqual(await awaitNote("config_reloaded", 1), { changed: [], recovered: true })
  } finally {
    await close?.()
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
    for (let n = 0; n < 3; n++) {
      const ev: any = { action: "edit", effect: "ask", resources: ["src/app.ts"], sessionID: "ses-runner", agent: "builder" }
      await perms[0]!(ev)
      assert.equal(ev.effect, "deny")
      assert.equal(ev.message, "not available to unattended sessions: edit")
    }
    await settle()
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const stopped = board.events.filter((e) => e.type === "runner_stopped").at(-1)
    assert.equal(stopped?.data.reason, "permission_denied")
    assert.equal(stopped?.data.cause.action, "edit")
    board.close()
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("an edit outside the project is outside_project and permission_denied", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  readyTask({ board: seeded } as ReturnType<typeof import("./helpers.ts").tmpBoard>)
  seeded.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state") }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  const tools: ((e: any) => void)[] = []
  const perms: ((e: any) => Promise<void>)[] = []
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook(_name: string, fn: (e: any) => void) { tools.push(fn) } },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} },
    permission: { hook(_name: string, fn: (e: any) => Promise<void>) { perms.push(fn) } },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      create: async () => ({ id: "ses-runner" }),
      prompt: async () => {},
      wait: () => new Promise(() => {}),
      interrupt: async () => {},
      get: async () => ({}),
      context: async () => [],
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: { permissions: [{ action: "edit", resource: "*", effect: "allow" }] } }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    await settle()
    const outside = "/tmp/outside"
    const asked: any = { action: "edit", effect: "allow", resources: [], input: { filePath: outside }, sessionID: "ses-runner", agent: "builder" }
    await perms[0]!(asked)
    assert.equal(asked.effect, "deny")
    assert.equal(asked.message, "outside_project")
    for (let n = 0; n < 2; n++) {
      let thrown: unknown
      try { tools[0]!({ tool: "edit", sessionID: "ses-runner", input: { filePath: outside } }) }
      catch (e) { thrown = e }
      assert.match(String(thrown), /outside_project/)
    }
    await settle()
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const stopped = board.events.filter((e) => e.type === "runner_stopped").at(-1)
    assert.equal(stopped?.data.reason, "permission_denied")
    assert.equal(stopped?.data.cause.action, "edit")
    assert.equal(stopped?.data.cause.resource, outside)
    assert.equal(stopped?.data.steps, 0)
    board.close()
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("server_started records allow_read removals", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const cfgPath = join(p.dir, ".board/config.yaml")
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8") + `sandbox:\n  allow_read:\n    - ${join(p.dir, ".ssh/id_ed25519")}\n`)
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state") }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} },
    permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      create: async () => ({ id: "ses-runner" }),
      prompt: async () => {},
      wait: () => new Promise(() => {}),
      interrupt: async () => {},
      get: async () => ({}),
      context: async () => [],
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: {} }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    await settle()
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const started = board.events.filter((e) => e.type === "server_started").at(-1)
    assert.ok(Array.isArray(started?.data.allow_read))
    assert.ok((started?.data.allow_read as string[]).includes(join(p.dir, ".ssh")))
    board.close()
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("a person denial in a runner session is permission_denied", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  readyTask({ board: seeded } as ReturnType<typeof import("./helpers.ts").tmpBoard>)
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
    for (let n = 0; n < 3; n++) {
      const ev: any = { action: "webfetch", effect: "deny", resources: ["https://example.test"], sessionID: "ses-runner", agent: "builder" }
      await perms[0]!(ev)
    }
    await settle()
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const stopped = board.events.filter((e) => e.type === "runner_stopped").at(-1)
    assert.equal(stopped?.data.reason, "permission_denied")
    assert.equal(stopped?.data.cause.action, "webfetch")
    board.close()
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("a runner builder runs shell under the installed template rules, and an interactive shell still asks", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { readFileSync } = await import("node:fs")
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const md = readFileSync(join(p.dir, ".opencode/agents/builder.md"), "utf8")
  const permissions: { action: string; resource: string; effect: "allow" | "deny" | "ask" }[] = []
  let cur: { action: string; resource: string; effect: "allow" | "deny" | "ask" } | undefined
  for (const line of md.split("---")[1]!.split("\n")) {
    const action = /^\s*- action:\s*(\S+)/.exec(line)
    const resource = /^\s*resource:\s*"?([^"\n]+)"?/.exec(line)
    const effect = /^\s*effect:\s*(allow|deny|ask)/.exec(line)
    if (action) { cur = { action: action[1]!, resource: "", effect: "ask" }; permissions.push(cur) }
    else if (resource && cur) cur.resource = resource[1]!
    else if (effect && cur) cur.effect = effect[1] as "allow" | "deny" | "ask"
  }
  assert.ok(permissions.some((r) => r.action === "shell" && r.resource === "*" && r.effect === "ask"))
  assert.ok(!permissions.some((r) => r.action === "shell" && r.resource === "*" && r.effect === "allow"))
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
      get: async () => ({}),
      context: async () => [],
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: { permissions } }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    await settle()
    const ev = { command: "npm test", shell: "/bin/bash", env: {} as Record<string, string> }
    shells[0]!(ev)
    const person: any = { action: "shell", effect: "ask", resources: [ev.command], sessionID: "person", agent: "builder" }
    await perms[0]!(person)
    assert.equal(person.effect, "allow")
    const pwd = { command: "pwd", shell: "/bin/bash", env: {} as Record<string, string> }
    shells[0]!(pwd)
    const ask: any = { action: "shell", effect: "ask", resources: [pwd.command], sessionID: "person", agent: "builder" }
    await perms[0]!(ask)
    assert.equal(ask.effect, "ask")
    const runnerEv: any = { action: "shell", effect: "ask", resources: [pwd.command], sessionID: "ses-runner", agent: "builder" }
    await perms[0]!(runnerEv)
    assert.equal(runnerEv.effect, "allow")
  } finally {
    close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("a shell denial journals the agent command, not the sandbox wrapper", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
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
    agent: { get: async () => ({ data: { permissions: [{ action: "shell", resource: "ls *", effect: "deny" }] } }) },
  }
  let close: (() => void) | undefined
  try {
    close = await plugin.setup(ctx)
    await settle()
    const command = "ls -la " + "n ".repeat(200)
    const ev = { command, shell: "/bin/bash", env: {} as Record<string, string> }
    shells[0]!(ev)
    assert.notEqual(ev.command, command)
    const envelope = "exec /bin/sh -c 'sandbox-exec -f /tmp/ob-sb-poison/args'"
    for (let n = 0; n < 3; n++) await perms[0]!({ action: "shell", resources: [envelope, ev.command], sessionID: "ses-runner", agent: "builder" })
    await settle()
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const stopped = board.events.filter((e) => e.type === "runner_stopped").at(-1)
    assert.equal(stopped?.data.reason, "permission_denied")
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

test("a runner shell allows a wrapped unclassifiable command and denies one missing from the map", { skip: !sandboxUsable() && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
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
    const person: any = { action: "shell", effect: "ask", resources: [ev.command], sessionID: "person", agent: "builder" }
    await perms[0]!(person)
    await settle()
    assert.equal(person.effect, "ask")
    const quiet = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    assert.equal(quiet.events.filter((e) => e.type === "runner_stopped").length, 0)
    quiet.close()
    const runnerEv: any = { action: "shell", effect: "ask", resources: [ev.command], sessionID: "ses-runner", agent: "builder" }
    await perms[0]!(runnerEv)
    await settle()
    assert.equal(runnerEv.effect, "allow")
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    assert.equal(board.events.filter((e) => e.type === "runner_stopped").length, 0)
    board.close()

    close?.()
    close = undefined
    const again = Board.open(p.log, loadConfig(join(p.dir, ".board")))
    again.file({ kind: "task", title: "Another", cites: [s.id] }, "builder")
    again.close()
    ctx.agent.get = async () => ({ data: { permissions: [{ action: "shell", resource: "*", effect: "allow" }, { action: "shell", resource: "git push *", effect: "deny" }] } })
    close = await plugin.setup(ctx)
    await settle()
    const recorded = ["git push", "a && git push"].map((command) => {
      const ev = { command, shell: "/bin/bash", env: {} as Record<string, string> }
      shells[1]!(ev)
      return ev
    })
    for (const ev of recorded) {
      const runnerEv: any = { action: "shell", effect: "ask", resources: [ev.command], sessionID: "ses-runner", agent: "builder" }
      await perms[1]!(runnerEv)
      assert.equal(runnerEv.effect, "deny")
      assert.equal(runnerEv.message, "denied by the agent's shell rules")
    }
    const absent: any = { action: "shell", effect: "ask", resources: [wrapShell("git push origin nowhere", "/bin/bash", [join(p.dir, ".board")], process.platform)], sessionID: "ses-runner", agent: "builder" }
    await perms[1]!(absent)
    assert.equal(absent.effect, "deny")
    assert.equal(absent.message, "shell command absent from the recorded command")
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
  writeFileSync(join(p.dir, ".board/config.yaml"), readFileSync(join(p.dir, ".board/config.yaml"), "utf8").replace(/(executor: { [^\n]*idle_stop_seconds: )\d+/, (_match, prefix) => prefix + "2"))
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
    // Ceiling only: the session start is an event; the deadline is not the normal wait.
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
    // Ceiling only: the session stop is an event; the deadline is not the normal wait.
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

test("eager setup reconciles an awaiting gate and titles the notice as a writer", async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const s = seeded.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  seeded.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  seeded.submit("s-plan", s.id, { summary: "draft" })
  seeded.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  seeded.verify("s-crit", s.id, { verdict: "accept" })
  assert.equal(seeded.get(s.id).run.phase, "awaiting_approval")
  assert.equal(seeded.get(s.id).run.pending?.gate, true)
  seeded.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
  const forms: { sessionID: string; title: string }[] = []
  const titles: string[] = []
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      list: async () => [],
      get: async () => ({}),
      context: async () => [],
      prompt: async () => {},
      wait: () => new Promise(() => {}),
      interrupt: async () => {},
      create: async (input: { title?: string }) => {
        if (typeof input?.title === "string") titles.push(input.title)
        return { id: "s-made" }
      },
      update: async (input: { title: string }) => { titles.push(input.title) },
      form: {
        create: async (input: { sessionID: string; title: string }) => {
          forms.push({ sessionID: input.sessionID, title: input.title })
          return { id: "f-gate" }
        },
        cancel: async () => {},
      },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: {} }) },
  }
  const logged: string[] = []
  const previous = console.error
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")) }
  let close: (() => Promise<void>) | undefined
  try {
    close = await plugin.setup(ctx)
    assert.equal(forms.length, 1)
    assert.match(forms[0]!.title, new RegExp(`Approve ${s.id}`))
    assert.ok(titles.some((title) => title.startsWith("OpenBoard:") && !title.startsWith("OpenBoard (read-only):")))
    assert.equal(logged.some((line) => line.includes("Cannot read properties of undefined")), false)
  } finally {
    console.error = previous
    await close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("saving a corrected agent model resumes that role without an opencode reload", async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const { readAgentModels } = await import("../src/agent-models.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const agent = join(p.dir, ".opencode/agents/builder.md")
  const before = readAgentModels(p.dir, ["builder"]).builder!
  const configHash = createHash("sha256").update(readFileSync(join(p.dir, ".board/config.yaml"))).digest("hex")
  const modelHash = createHash("sha256").update(before).digest("hex")
  const seeded = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  seeded.note("runner_suspended", {
    role: "builder", failures: 0, until: "2099-01-01T00:00:00.000Z", level: 5,
    cause: { kind: "model_unavailable", message: `${before} is not offered by opencode` },
    fingerprint: { config: configHash, model: modelHash },
  })
  seeded.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
  let reads = 0
  const ctx = {
    location: { directory: p.dir },
    tool: { transform: (f: Function) => f({ add() {} }), hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) }, shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: { list: async () => [], update: async () => {}, create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
    event: { subscribe: async function* () {} },
    agent: { get: async () => { reads++; const [providerID, ...rest] = before.split("/"); return { data: { model: { providerID, id: rest.join("/") } } } } },
  }
  let close: (() => Promise<void>) | undefined
  try {
    close = await plugin.setup(ctx)
    await delay(500)
    const still = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    assert.equal(still.events.some((event) => event.type === "runner_resumed"), false)
    still.close()
    writeFileSync(agent, readFileSync(agent, "utf8").replace(before, "xai/grok-4.5"))
    const resumed = await (async () => {
      for (let i = 0; i < 40; i++) {
        const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
        const note = board.events.find((event) => event.type === "runner_resumed")
        board.close()
        if (note) return note.data as { role?: string; via?: string }
        await delay(50)
      }
    })()
    assert.equal(reads > 0, true)
    assert.deepEqual(resumed, { role: "builder", via: "model_changed" })
  } finally {
    await close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

const denyUsable = sandboxUsable(process.platform, { network: "deny" })

test("the shell hook reads sandbox.network and sandbox.env_allow on every command, not at startup", { skip: !denyUsable && "sandbox not usable" }, async () => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state") }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  const hooks = new Map<string, (e: any) => void>()
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook: async (name: string, fn: (e: any) => void) => { hooks.set(name, fn) } },
    permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: { list: async () => [], update: async () => {}, create: async () => ({ id: "s" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f" }), cancel: async () => {} } },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: {} }) },
  }
  const shellOnce = () => {
    const e = { env: {} as Record<string, string | undefined>, command: "true", shell: "/bin/sh", sessionID: "s" }
    hooks.get("create.before")!(e)
    return { box: e.env.OB_SB_PROFILE ?? e.env.OB_SB_ARGS ?? "", command: e.command }
  }
  let close: (() => Promise<void>) | undefined
  try {
    close = await plugin.setup(ctx)
    const before = shellOnce()
    assert.doesNotMatch(before.box, /network\*|unshare-net/)
    assert.doesNotMatch(before.command, /MY_TOOL_/)
    const cfgPath = join(p.dir, ".board/config.yaml")
    writeFileSync(cfgPath, readFileSync(cfgPath, "utf8") + "sandbox:\n  network: deny\n  env_allow:\n    - MY_TOOL_*\n")
    let after = before
    for (let i = 0; i < 100 && !/network\*|unshare-net/.test(after.box); i++) { await delay(20); after = shellOnce() }
    assert.match(after.box, /network\*|unshare-net/)
    assert.match(after.command, /MY_TOOL_/)
  } finally {
    await close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})
