import { test } from "node:test"
import assert from "node:assert/strict"
import { rmSync, writeFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { tmpProject, readyTask } from "../helpers.ts"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { readActivity } from "../../src/activity.ts"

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
