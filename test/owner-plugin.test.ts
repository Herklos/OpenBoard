import { test } from "node:test"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { tmpProject } from "./helpers.ts"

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
