import { test } from "node:test"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { tmpProject, A, PASS } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"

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
    session: { create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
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
      session: { create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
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
