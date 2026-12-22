import assert from "node:assert/strict"
import { appendFileSync } from "node:fs"
import { join } from "node:path"
import plugin from "../src/plugin.ts"
import { test } from "node:test"
import { Primary, primaryErrorDetail } from "../src/primary.ts"
import { ChatStore } from "../src/chat.ts"
import { CHAT_TOOLS, OWNER_TOOLS, READ_TOOLS, TOOLS, runTool } from "../src/tools.ts"
import { cancelInboxItem, deposit, drainInbox, pendingHash, waitingItems, watchInbox } from "../src/inbox.ts"
import { replying } from "../src/web/app/orchestrator-model.ts"
import { tmp, tmpBoard, tmpProject } from "./helpers.ts"

test("Primary serializes prompts, reuses sessions, and recreates a missing session", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  const values = new Map<string, string>()
  const prompts: string[] = []
  let releases!: () => void
  const pause = new Promise<void>((resolve) => { releases = resolve })
  let starts!: () => void
  const started = new Promise<void>((resolve) => { starts = resolve })
  let creates = 0
  let missing = false
  let installed = false
  const primary = new Primary({
    available: () => installed, chat, now: () => new Date("2026-01-01"),
    storage: { get: async (key) => values.get(key), set: async (key, value) => { values.set(key, value) } },
    client: {
      create: async () => String(++creates),
      get: async () => { if (missing) throw new Error("gone"); return true },
      prompt: async (id, text) => {
        prompts.push(id)
        assert.match(text, /untrusted/)
        assert.match(text, /board_say/)
        if (prompts.length === 1) { starts(); await pause }
      },
    },
  })
  try {
    await assert.rejects(primary.turn("000000000000000a", "hello"), { code: "primary_unavailable" })
    installed = true
    const first = primary.turn("000000000000000a", "first")
    const second = primary.turn("000000000000000b", "second")
    await started
    assert.deepEqual(prompts, ["1"])
    assert.deepEqual(chat.read().messages.map((m) => m.text), ["first"])
    releases()
    await Promise.all([first, second])
    missing = true
    await primary.turn("000000000000000c", "third")
    assert.deepEqual(prompts, ["1", "1", "2"])
    assert.deepEqual(chat.read().messages.map((m) => m.text), ["first", "second", "third"])
  } finally { t.board.close() }
})

test("interactive tools enforce the allowlist and validate stored proposals", () => {
  const t = tmpBoard()
  const run = (name: string, input: unknown, agent = "primary") => {
    const def = [...TOOLS, ...OWNER_TOOLS].find((tool) => tool.name === name)!
    return JSON.parse(runTool(def, t.board, { agent, session: "test", model: "" }, input).text)
  }
  try {
    t.board.config.roles.primary = { class: "manager", mode: "interactive", writes: [] }
    for (const { name } of [...TOOLS, ...OWNER_TOOLS]) {
      if (!READ_TOOLS.has(name) && !CHAT_TOOLS.some((tool) => tool.name === name)) assert.equal(run(name, {}).error, "primary_read_only", name)
    }
    for (const { name } of CHAT_TOOLS) assert.equal(run(name, {}, "planner").error, "interactive_only", name)
    assert.equal(run("board_say", { text: "hi\x01" + "a".repeat(4000), refs: Array(9).fill("E-1") }).text.length, 4000)
    const chat = new ChatStore(t.dir)
    assert.equal(chat.read().messages[0]?.text.includes("\x01"), false)
    assert.equal(chat.read().messages[0]?.refs?.length, 8)
    assert.equal(run("board_say", { text: "🌱".repeat(4001) }).text, "🌱".repeat(4000))
    for (const [action, fields] of [
      ["unknown", {}], ["file", { kind: "fake", title: "Bad" }],
      ["file", { kind: "task", title: "Too big", body: "x".repeat(4096) }],
    ] as const) assert.ok(run("board_propose", { action, fields, title: "Proposal", steps: ["Review"] }).error)
    const record = t.board.file({ kind: "spec_row", title: "Target" }, "owner")
    const proposal = run("board_propose", { action: "requeue", fields: { id: record.id }, title: "Requeue", steps: ["Review"] })
    assert.equal(proposal.targetHash, pendingHash(record))
  } finally { t.board.close() }
})

test("the chat reader skips invalid rows and a torn final line across appends", () => {
  const chat = new ChatStore(tmp())
  const now = new Date("2026-01-01")
  const first = chat.message("assistant", "first", now)
  appendFileSync(chat.path, `broken\n${JSON.stringify({ ...first, role: "invalid" })}\n${JSON.stringify({ ...first, text: "torn" })}`)
  assert.deepEqual(chat.read().messages.map(({ text }) => text), ["first"])
  chat.message("assistant", "second", now)
  assert.deepEqual(chat.read().messages.map(({ text }) => text), ["first", "second"])
})

test("the writer handles chat queued before startup through its interactive tools", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const chat = new ChatStore(boardDir)
  const { item } = deposit(boardDir, "chat", { text: "Question before startup" }, undefined, new Date(), "web")
  const tools = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: string }>>()
  const actor = { agent: "primary", sessionID: "primary-session" }
  const ctx = {
    location: { directory: p.dir },
    tool: { transform: (transform: Function) => transform({ add: (def: any) => tools.set(def.name, def.execute) }), hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} }, permission: { hook() {} },
    event: { subscribe: async function* () {} },
    storage: { get: async () => undefined, set: async () => {} },
    agent: { get: async () => undefined },
    session: {
      list: async () => [], update: async () => {}, get: async () => undefined,
      create: async ({ agent }: { agent?: string }) => ({ id: agent === "primary" ? actor.sessionID : "notice" }),
      prompt: async ({ sessionID, text }: { sessionID: string; text: string }) => {
        if (sessionID === actor.sessionID) {
          assert.match(text, /Question before startup/)
          await tools.get("board_say")!({ text: "Answer from the writer" }, actor)
        }
      },
      wait: async () => {},
    },
  }
  const close = await plugin.setup(ctx)
  try {
    const end = Date.now() + 5000
    while (!chat.read().messages.some(({ role }) => role === "assistant") && Date.now() < end)
      await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(chat.read().messages.map(({ text }) => text), ["Question before startup", "Answer from the writer"])
    assert.equal(chat.read().messages[0]?.id, item.id)
    for (const [name, execute] of tools) {
      if (READ_TOOLS.has(name) || CHAT_TOOLS.some((tool) => tool.name === name)) continue
      await assert.rejects(execute({}, actor), /primary_read_only/)
    }
  } finally { await close() }
})

test("Primary preserves and logs underlying error cause on failure", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  const logged: string[] = []
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    onError: (_err, detail) => { logged.push(detail) },
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => "s1",
      get: async () => true,
      prompt: async () => { throw new Error("provider rate limit 429") },
    },
  })
  try {
    await assert.rejects(
      primary.turn("0000000000000010", "Delete T3"),
      (err: any) => err.code === "primary_failed" && /provider rate limit 429/.test(err.message),
    )
    assert.equal(logged.length, 1)
    assert.match(logged[0]!, /provider rate limit 429/)
  } finally { t.board.close() }
})

test("drainInbox writes a system message on primary failure, no-reply, and missing primary so replying clears", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  try {
    deposit(t.dir, "chat", { text: "Delete T3 and T4" }, undefined, new Date("2026-01-01T00:00:00.000Z"), "web")
    await drainInbox(t.board, t.dir, {
      primary: { turn: async () => { throw new Error("opencode crashed") } },
    })
    let msgs = chat.read().messages
    assert.equal(msgs.some((m) => m.role === "user" && m.text === "Delete T3 and T4"), true)
    assert.equal(msgs.some((m) => m.role === "system" && /opencode crashed|failed/i.test(m.text)), true)
    assert.equal(replying(msgs), false)

    deposit(t.dir, "chat", { text: "Silent turn" }, undefined, new Date("2026-01-01T00:01:00.000Z"), "web")
    await drainInbox(t.board, t.dir, {
      primary: new Primary({
        available: () => true,
        chat,
        now: () => new Date("2026-01-01T00:01:01.000Z"),
        boardDir: t.dir,
        storage: { get: async () => undefined, set: async () => {} },
        client: {
          create: async () => "silent",
          get: async () => true,
          prompt: async () => {},
          wait: async () => {},
        },
      }),
    })
    msgs = chat.read().messages
    assert.equal(msgs.at(-1)?.role, "system")
    assert.match(msgs.at(-1)?.text ?? "", /no reply/i)
    assert.equal(replying(msgs), false)

    deposit(t.dir, "chat", { text: "No primary attached" }, undefined, new Date("2026-01-01T00:02:00.000Z"), "web")
    await drainInbox(t.board, t.dir, {})
    msgs = chat.read().messages
    assert.equal(msgs.at(-1)?.role, "system")
    assert.match(msgs.at(-1)?.text ?? "", /unavailable/i)
    assert.equal(replying(msgs), false)
  } finally { t.board.close() }
})


test("primaryErrorDetail redacts bearer tokens, api keys, sk-, token=, and Authorization", () => {
  const samples = [
    "provider said Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig rejected",
    "Authorization: Bearer secret-token-value-here failed",
    "bad key sk-abcdefghijklmnopqrstuvwxyz0123",
    "upstream token=supersecrettokenvalue123",
    "api_key=plain-api-key-value-here-xx",
    '{"api_key":"json-api-key-secret-value","token":"json-token-secret-value"}',
    "{\"api_key\" : \"spaced-json-api-key-secret\"}",
  ]
  for (const sample of samples) {
    const out = primaryErrorDetail(new Error(sample))
    assert.doesNotMatch(out, /eyJhbGciOiJIUzI1NiJ9|secret-token-value-here|sk-abcdefghijklmnopqrstuvwxyz0123|supersecrettokenvalue123|plain-api-key-value-here|json-api-key-secret-value|json-token-secret-value|spaced-json-api-key-secret/)
    assert.match(out, /\[redacted\]/)
  }
})

test("Primary times out a hung wait, interrupts, settles chat, and unblocks the drain", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  const interrupted: string[] = []
  let release!: () => void
  const hung = new Promise<void>((resolve) => { release = resolve })
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    boardDir: t.dir,
    turnTimeoutMs: 50,
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => "hang",
      get: async () => true,
      prompt: async () => {},
      wait: async () => hung,
      interrupt: async (id) => { interrupted.push(id); release() },
    },
  })
  try {
    const id = "00000000000000aa"
    await assert.rejects(primary.turn(id, "Hang please"), (err: any) => err.code === "primary_failed" && /10 minutes/.test(err.message))
    assert.deepEqual(interrupted, ["hang"])
    const msgs = chat.read().messages
    assert.equal(replying(msgs), false)
    assert.match(msgs.at(-1)?.text ?? "", /10 minutes|No reply/i)
  } finally { release(); t.board.close() }
})

test("Primary.cancel settles a hung turn so a later chat is not blocked behind it", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  let release!: () => void
  const hung = new Promise<void>((resolve) => { release = resolve })
  const interrupted: string[] = []
  let waiting = false
  let hang = true
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    boardDir: t.dir,
    turnTimeoutMs: 5_000,
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => "c1",
      get: async () => true,
      prompt: async () => { if (!hang) chat.message("assistant", "Retry ok", new Date("2026-01-01T00:01:00.000Z")) },
      wait: async () => { if (!hang) return; waiting = true; return hung },
      interrupt: async (id) => { interrupted.push(id); release() },
    },
  })
  try {
    const id = "00000000000000bb"
    const turning = primary.turn(id, "Please cancel me")
    const end = Date.now() + 2000
    while (!waiting && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
    assert.equal(waiting, true)
    assert.equal(primary.cancel(id), true)
    await assert.rejects(turning, (err: any) => err.code === "cancelled")
    assert.deepEqual(interrupted, ["c1"])
    assert.equal(replying(chat.read().messages), false)
    assert.match(chat.read().messages.at(-1)?.text ?? "", /Cancelled/)

    const { item } = deposit(t.dir, "chat", { text: "queued cancel" }, undefined, new Date("2026-01-01T00:00:30.000Z"), "web")
    assert.equal(cancelInboxItem(t.dir, item.id), "cancelled")
    assert.equal(waitingItems(t.dir).some(({ item: row }) => row.id === item.id), false)
    assert.equal(replying(chat.read().messages), false)

    hang = false
    await primary.turn("00000000000000cc", "Retry after cancel")
    assert.equal(chat.read().messages.some((m) => m.text === "Retry after cancel"), true)
    assert.equal(replying(chat.read().messages), false)
  } finally { release(); t.board.close() }
})

test("Primary times out a hung prompt before wait, settles without awaiting a hung interrupt", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  const interrupted: string[] = []
  let promptStarted = false
  let releasePrompt!: () => void
  const stuckPrompt = new Promise<void>((resolve) => { releasePrompt = resolve })
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    boardDir: t.dir,
    turnTimeoutMs: 50,
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => "prompt-hang",
      get: async () => true,
      prompt: async () => { promptStarted = true; await stuckPrompt },
      wait: async () => {},
      interrupt: async (id) => { interrupted.push(id) },
    },
  })
  try {
    const id = "00000000000000dd"
    const turning = primary.turn(id, "Hang in prompt")
    const end = Date.now() + 2000
    while (!promptStarted && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
    assert.equal(promptStarted, true)
    await assert.rejects(turning, (err: any) => err.code === "primary_failed" && /10 minutes/.test(err.message))
    assert.deepEqual(interrupted, ["prompt-hang"])
    assert.equal(replying(chat.read().messages), false)
    assert.match(chat.read().messages.at(-1)?.text ?? "", /10 minutes|No reply/i)
  } finally { releasePrompt(); t.board.close() }
})

test("cancelling a queued chat does not settle-interrupt a different active turn", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  let release!: () => void
  const hung = new Promise<void>((resolve) => { release = resolve })
  const interrupted: string[] = []
  let waiting = false
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    boardDir: t.dir,
    turnTimeoutMs: 5_000,
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => "active",
      get: async () => true,
      prompt: async () => {},
      wait: async () => { waiting = true; return hung },
      interrupt: async (id) => { interrupted.push(id); release() },
    },
  })
  try {
    const activeId = "00000000000000a1"
    const turning = primary.turn(activeId, "Active turn A")
    const end = Date.now() + 2000
    while (!waiting && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
    assert.equal(waiting, true)
    const { item: queued } = deposit(t.dir, "chat", { text: "Queued turn B" }, undefined, new Date("2026-01-01T00:00:30.000Z"), "web")
    assert.equal(cancelInboxItem(t.dir, queued.id), "cancelled")
    await new Promise((r) => setTimeout(r, 600))
    assert.deepEqual(interrupted, [])
    assert.equal(chat.read().messages.some((m) => m.id === queued.id), false)
    assert.equal(replying(chat.read().messages), true)
    chat.message("assistant", "A finished", new Date("2026-01-01T00:00:02.000Z"))
    release()
    await turning
    assert.deepEqual(interrupted, [])
    assert.equal(chat.read().messages.some((m) => m.id === activeId), true)
  } finally { release(); t.board.close() }
})

test("after board_say the poll interrupts the hung wait and ignores a late rejection", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  let rejectWait!: (error: Error) => void
  const hung = new Promise<void>((_resolve, reject) => { rejectWait = reject })
  const interrupted: string[] = []
  let waiting = false
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    boardDir: t.dir,
    turnTimeoutMs: 5_000,
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => "said",
      get: async () => true,
      prompt: async () => { chat.message("assistant", "Done via board_say", new Date("2026-01-01T00:00:01.000Z")) },
      wait: async () => { waiting = true; return hung },
      interrupt: async (id) => { interrupted.push(id) },
    },
  })
  try {
    const id = "00000000000000a2"
    const turning = primary.turn(id, "Please reply")
    const end = Date.now() + 2000
    while (!waiting && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
    assert.equal(waiting, true)
    await turning
    assert.deepEqual(interrupted, ["said"])
    assert.equal(chat.read().messages.some((m) => m.role === "assistant"), true)
    rejectWait(new Error("wait aborted after settle"))
    await new Promise((r) => setTimeout(r, 20))
  } finally { t.board.close() }
})

test("cancelInboxItem settles an orphan chat turn when the inbox file is already gone", () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  try {
    const id = "00000000000000c1"
    chat.message("user", "Left waiting after upgrade", new Date("2026-01-01T00:00:00.000Z"), undefined, id)
    assert.equal(replying(chat.read().messages), true)
    assert.equal(cancelInboxItem(t.dir, id), "cancelled")
    assert.equal(replying(chat.read().messages), false)
    assert.match(chat.read().messages.at(-1)?.text ?? "", /Cancelled/)
  } finally { t.board.close() }
})

test("cancelInboxItem is idempotent when the turn already has an assistant or system row", () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  try {
    const assistantId = "00000000000000c2"
    chat.message("user", "Already answered", new Date("2026-01-01T00:00:00.000Z"), undefined, assistantId)
    chat.message("assistant", "Done", new Date("2026-01-01T00:00:01.000Z"))
    assert.equal(cancelInboxItem(t.dir, assistantId), "cancelled")
    assert.equal(chat.read().messages.filter((m) => m.role === "system").length, 0)
    const systemId = "00000000000000c3"
    chat.message("user", "Already timed out", new Date("2026-01-01T00:00:02.000Z"), undefined, systemId)
    chat.message("system", "No reply after 10 minutes", new Date("2026-01-01T00:10:02.000Z"))
    const before = chat.read().messages.length
    assert.equal(cancelInboxItem(t.dir, systemId), "cancelled")
    assert.equal(chat.read().messages.length, before)
    assert.equal(cancelInboxItem(t.dir, "00000000000000c9"), "not_found")
  } finally { t.board.close() }
})

test("Primary times out or cancels a hung session create before prompt", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  let release!: () => void
  const hung = new Promise<string>((resolve) => { release = () => resolve("late") })
  const interrupted: string[] = []
  let creating = false
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    boardDir: t.dir,
    turnTimeoutMs: 50,
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => { creating = true; return hung },
      get: async () => true,
      prompt: async () => { throw new Error("prompt must not run") },
      wait: async () => {},
      interrupt: async (id) => { interrupted.push(id) },
    },
  })
  try {
    const id = "00000000000000d1"
    const turning = primary.turn(id, "Hang in create")
    const end = Date.now() + 2000
    while (!creating && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
    assert.equal(creating, true)
    await assert.rejects(turning, (err: any) => err.code === "primary_failed" && /10 minutes/.test(err.message))
    assert.equal(replying(chat.read().messages), false)
  } finally { release(); t.board.close() }
})

test("cancelInboxItem aborts an active Primary turn via bound cancel", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  let release!: () => void
  const hung = new Promise<void>((resolve) => { release = resolve })
  const interrupted: string[] = []
  let waiting = false
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    boardDir: t.dir,
    turnTimeoutMs: 5_000,
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => "bound",
      get: async () => true,
      prompt: async () => {},
      wait: async () => { waiting = true; return hung },
      interrupt: async (id) => { interrupted.push(id); release() },
    },
  })
  const watch = watchInbox({
    boardDir: t.dir,
    holding: () => true,
    claim: async () => {},
    board: () => t.board,
    runner: () => undefined,
    primary,
  })
  try {
    const id = "00000000000000d2"
    const turning = primary.turn(id, "Cancel via inbox")
    const end = Date.now() + 2000
    while (!waiting && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
    assert.equal(waiting, true)
    assert.equal(cancelInboxItem(t.dir, id), "cancelled")
    await assert.rejects(turning, (err: any) => err.code === "cancelled")
    assert.deepEqual(interrupted, ["bound"])
  } finally { watch.close(); release(); t.board.close() }
})

test("after board_say a hung wait that outlives the timeout still succeeds", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  let release!: () => void
  const hung = new Promise<void>((resolve) => { release = resolve })
  const interrupted: string[] = []
  let waiting = false
  const primary = new Primary({
    available: () => true,
    chat,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    boardDir: t.dir,
    turnTimeoutMs: 80,
    storage: { get: async () => undefined, set: async () => {} },
    client: {
      create: async () => "said-timeout",
      get: async () => true,
      prompt: async () => { chat.message("assistant", "Visible reply", new Date("2026-01-01T00:00:01.000Z")) },
      wait: async () => { waiting = true; return hung },
      interrupt: async (id) => { interrupted.push(id); release() },
    },
  })
  try {
    const id = "00000000000000d3"
    const turning = primary.turn(id, "Reply then hang")
    const end = Date.now() + 2000
    while (!waiting && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
    assert.equal(waiting, true)
    await turning
    assert.deepEqual(interrupted, ["said-timeout"])
    assert.equal(chat.read().messages.some((m) => m.role === "assistant" && m.text === "Visible reply"), true)
    assert.equal(chat.read().messages.some((m) => m.role === "system"), false)
  } finally { release(); t.board.close() }
})
test("a silent turn and a rejected wait are refused so Activity Problems can see them", async () => {
  const t = tmpBoard()
  const chat = new ChatStore(t.dir)
  try {
    deposit(t.dir, "chat", { text: "Silent turn" }, undefined, new Date("2026-01-01T00:01:00.000Z"), "web")
    await drainInbox(t.board, t.dir, {
      primary: new Primary({
        available: () => true,
        chat,
        now: () => new Date("2026-01-01T00:01:01.000Z"),
        boardDir: t.dir,
        storage: { get: async () => undefined, set: async () => {} },
        client: {
          create: async () => "silent",
          get: async () => true,
          prompt: async () => {},
          wait: async () => {},
        },
      }),
    })
    assert.equal(t.board.events.some((e) => e.type === "inbox_refused" && /no reply/i.test(String((e.data as { reason?: string }).reason ?? ""))), true)
    assert.equal(t.board.events.some((e) => e.type === "inbox_applied" && e.data.action === "chat"), false)

    deposit(t.dir, "chat", { text: "Wait rejected" }, undefined, new Date("2026-01-01T00:02:00.000Z"), "web")
    await drainInbox(t.board, t.dir, {
      primary: new Primary({
        available: () => true,
        chat,
        now: () => new Date("2026-01-01T00:02:01.000Z"),
        boardDir: t.dir,
        storage: { get: async () => undefined, set: async () => {} },
        client: {
          create: async () => "reject-wait",
          get: async () => true,
          prompt: async () => {},
          wait: async () => { throw new Error("session ended early") },
        },
      }),
    })
    assert.equal(t.board.events.filter((e) => e.type === "inbox_refused").length >= 2, true)
    assert.equal(replying(chat.read().messages), false)
  } finally { t.board.close() }
})
