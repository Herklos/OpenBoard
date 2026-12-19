import { test } from "node:test"
import assert from "node:assert/strict"
import { rmSync, writeFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { tmpProject, readyTask } from "../helpers.ts"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { readActivity } from "../../src/activity.ts"
import { sessionPath } from "../../src/session-log/read.ts"

test("two parallel reads keep their own target and duration", async () => {
  const { default: plugin } = await import("../../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const boardDir = join(p.dir, ".board")
  const configPath = join(boardDir, "config.yaml")
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace(/^runner:\n(?:  .*\n)*/m, "").trimEnd() + "\nrunner:\n  require_configured_model: false\n")
  const board = Board.open(p.log, loadConfig(boardDir))
  readyTask({ dir: p.dir, logPath: p.log, board, reopen: () => board })
  board.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_OPENCODE_BIN: "/nonexistent/opencode" }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  const hooks = new Map<string, (event: Record<string, unknown>) => void>()
  let sessionId = ""
  const ctx = {
    location: { directory: p.dir },
    tool: {
      transform(fn: (editor: { add: () => void }) => void) { fn({ add() {} }) },
      hook(name: string, fn: (event: Record<string, unknown>) => void) { hooks.set(name, fn) },
    },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} },
    permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      list: async () => [],
      update: async () => {},
      create: async () => ({ id: "ses-par" }),
      prompt: async () => {},
      get: async () => ({}),
      context: async () => [],
      wait: () => new Promise(() => {}),
      interrupt: async () => {},
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: { model: { providerID: "openai", id: "gpt-test" } } }) },
  }
  let close: (() => Promise<void>) | undefined
  try {
    close = await plugin.setup(ctx)
    for (let i = 0; i < 50; i++) {
      const start = readActivity(boardDir).find((line) => line.type === "start")
      if (start) { sessionId = start.session; break }
      await delay(20)
    }
    assert.ok(sessionId, "runner session did not start")
    const a = join(p.dir, "a.ts")
    const b = join(p.dir, "b.ts")
    writeFileSync(a, "export {}\n")
    writeFileSync(b, "export {}\n")
    hooks.get("execute.before")!({ sessionID: sessionId, tool: "read", id: "call-a", agent: "builder", input: { filePath: a } })
    await delay(30)
    hooks.get("execute.before")!({ sessionID: sessionId, tool: "read", id: "call-b", agent: "builder", input: { filePath: b } })
    await delay(30)
    hooks.get("execute.after")!({ sessionID: sessionId, tool: "read", id: "call-b", agent: "builder", input: { filePath: b }, ok: true })
    await delay(20)
    hooks.get("execute.after")!({ sessionID: sessionId, tool: "read", id: "call-a", agent: "builder", input: { filePath: a }, ok: true })
    const tools = readActivity(boardDir).filter((line) => line.type === "tool" && line.tool === "read")
    const byCall = new Map(tools.map((line) => [line.call, line]))
    assert.equal(byCall.get("call-a")?.target, "a.ts")
    assert.equal(byCall.get("call-b")?.target, "b.ts")
    const msA = byCall.get("call-a")?.ms ?? 0
    const msB = byCall.get("call-b")?.ms ?? 0
    assert.ok(msA > msB, `expected call-a to outlast call-b (${msA} vs ${msB})`)
  } finally {
    await close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})

test("plugin subscription writes a transcript from OpenCode 2.5 events", async () => {
  const { default: plugin } = await import("../../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const boardDir = join(p.dir, ".board")
  const configPath = join(boardDir, "config.yaml")
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace(/^runner:\n(?:  .*\n)*/m, "").trimEnd() + "\nrunner:\n  require_configured_model: false\nobservability:\n  show: [sessions, tools, flow, config, text, reasoning, output]\n")
  const board = Board.open(p.log, loadConfig(boardDir))
  readyTask({ dir: p.dir, logPath: p.log, board, reopen: () => board })
  board.close()
  const original = process.env
  process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_OPENCODE_BIN: "/nonexistent/opencode" }
  delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  const pending: { type: string; data: Record<string, unknown> }[] = []
  const ctx = {
    location: { directory: p.dir },
    tool: { transform(fn: (editor: { add: () => void }) => void) { fn({ add() {} }) }, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} },
    permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: {
      list: async () => [], update: async () => {}, create: async () => ({ id: "ses-v2" }), prompt: async () => {},
      get: async () => ({}), context: async () => [], wait: () => new Promise(() => {}), interrupt: async () => {},
      form: { create: async () => ({ id: "f1" }), cancel: async () => {} },
    },
    event: {
      subscribe: async function* ({ types, signal }: { types?: string[]; signal?: AbortSignal }) {
        const mine = new Set(types ?? [])
        while (!signal?.aborted) {
          const at = pending.findIndex((ev) => mine.has(ev.type))
          if (at < 0) { await delay(15); continue }
          yield pending.splice(at, 1)[0]
        }
      },
    },
    agent: { get: async () => ({ data: { model: { providerID: "openai", id: "gpt-test" } } }) },
  }
  let close: (() => Promise<void>) | undefined
  try {
    close = await plugin.setup(ctx)
    let sessionId = ""
    for (let i = 0; i < 50 && !sessionId; i++) {
      sessionId = readActivity(boardDir).find((line) => line.type === "start")?.session ?? ""
      if (!sessionId) await delay(20)
    }
    assert.ok(sessionId)
    const child = "child_v2"
    const msg = "msg_1"
    const events = [
      { type: "session.created", data: { sessionID: child, parentID: sessionId, projectID: "p", location: { directory: p.dir }, slug: "child", version: "2.5" } },
      { type: "session.execution.started", data: { sessionID: child } },
      { type: "session.step.started", data: { sessionID: child, assistantMessageID: msg, agent: "builder", model: { providerID: "openai", id: "gpt-test" }, started: 1 } },
      { type: "session.text.started", data: { sessionID: child, assistantMessageID: msg, ordinal: 0 } },
      { type: "session.text.delta", data: { sessionID: child, assistantMessageID: msg, ordinal: 0, delta: "Hello from v2" } },
      { type: "session.text.ended", data: { sessionID: child, assistantMessageID: msg, ordinal: 0, text: "Hello from v2" } },
      { type: "session.reasoning.started", data: { sessionID: child, assistantMessageID: msg, ordinal: 1 } },
      { type: "session.reasoning.delta", data: { sessionID: child, assistantMessageID: msg, ordinal: 1, delta: "thinking" } },
      { type: "session.reasoning.ended", data: { sessionID: child, assistantMessageID: msg, ordinal: 1, text: "thinking" } },
      { type: "session.tool.input.started", data: { sessionID: child, assistantMessageID: msg, id: "call-1", name: "read" } },
      { type: "session.tool.called", data: { sessionID: child, assistantMessageID: msg, id: "call-1", input: { filePath: "a.ts" }, executed: true } },
      { type: "session.tool.success", data: { sessionID: child, assistantMessageID: msg, id: "call-1", content: [{ type: "text", text: "file body" }], executed: true } },
      { type: "session.step.ended", data: { sessionID: child, assistantMessageID: msg, finish: "stop", cost: 0.01, tokens: { input: 3, output: 4 } } },
      { type: "session.execution.succeeded", data: { sessionID: child } },
    ]
    pending.push(...events)
    let raw = ""
    for (let i = 0; i < 40 && !raw.includes("Hello from v2"); i++) {
      await delay(25)
      try { raw = readFileSync(sessionPath(boardDir, child), "utf8") } catch { raw = "" }
    }
    assert.match(raw, /Hello from v2/)
    assert.match(raw, /thinking/)
    assert.match(raw, /"tool":"read"/)
    assert.match(raw, /"status":"completed"/)
    assert.match(raw, /"type":"step"/)
    const { readTranscript } = await import("../../src/session-log/read.ts")
    const page = readTranscript(boardDir, child, 0, undefined, { show: ["text", "reasoning", "output"], readOnly: false, roots: [] })
    assert.equal(page?.head.state, "done")
    assert.ok(page?.head.startedAt)
    assert.ok(page?.head.endedAt)
  } finally {
    await close?.()
    process.env = original
    rmSync(p.dir, { recursive: true, force: true })
  }
})
