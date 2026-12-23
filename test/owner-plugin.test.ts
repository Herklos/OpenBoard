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
