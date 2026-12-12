import assert from "node:assert/strict"
import { appendFileSync } from "node:fs"
import { join } from "node:path"
import plugin from "../src/plugin.ts"
import { test } from "node:test"
import { Primary } from "../src/primary.ts"
import { ChatStore } from "../src/chat.ts"
import { CHAT_TOOLS, OWNER_TOOLS, READ_TOOLS, TOOLS, runTool } from "../src/tools.ts"
import { deposit, pendingHash } from "../src/inbox.ts"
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
