import { test } from "node:test"
import assert from "node:assert/strict"
import { rmSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpProject, tmpBoard } from "./helpers.ts"
import { createPush } from "../src/push.ts"
import { loadConfig } from "../src/config.ts"

type Sent = { id: string; sessionID: string; title?: string; body: string; attention?: boolean }
const rec = (id: string, phase: string, pos = 0, title = "Retries are bounded") => ({ id, title, body: "SECRET BODY", run: { phase, pos, pending: { summary: "SECRET SUMMARY" }, reason: "SECRET REASON", last: { evidence: "SECRET EVIDENCE" } } })
function fake(opts: { enabled?: boolean; send?: (n: Sent) => Promise<void>; noSend?: boolean } = {}) {
  const sent: Sent[] = []
  let sessions = 0
  const send = opts.noSend ? undefined : opts.send ?? (async (n: Sent) => { sent.push(n) })
  const push = createPush({ send, enabled: opts.enabled ?? true, session: async () => { sessions++; return "s-approvals" } })
  return { push, sent, sessions: () => sessions }
}

test("a record that needs you is announced once with its id and title, never its body or evidence", async () => {
  const { push, sent } = fake()
  await push.notify([rec("S-1", "awaiting_approval")])
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.sessionID, "s-approvals")
  assert.equal(sent[0]!.attention, true)
  assert.ok(sent[0]!.body.includes("S-1") && sent[0]!.body.includes("Retries are bounded"))
  assert.doesNotMatch(JSON.stringify(sent), /SECRET/)
  assert.ok(sent[0]!.body.length <= 160)
})

test("at most one notification per record and phase; a new phase or a later step notifies again", async () => {
  const { push, sent } = fake()
  await push.notify([rec("S-1", "awaiting_approval")])
  await push.notify([rec("S-1", "awaiting_approval")])
  assert.equal(sent.length, 1)
  await push.notify([rec("S-1", "held")])
  assert.equal(sent.length, 2)
  await push.notify([rec("S-1", "awaiting_approval", 2)])
  assert.equal(sent.length, 3)
  await push.notify([rec("S-2", "held")])
  assert.equal(sent.length, 4)
})

test("records already waiting at start are not announced again", async () => {
  const { push, sent } = fake()
  push.seed([rec("S-1", "awaiting_approval")])
  await push.notify([rec("S-1", "awaiting_approval"), rec("S-2", "held")])
  assert.deepEqual(sent.map((n) => n.id.includes("S-2")), [true])
})

test("a long title is cut", async () => {
  const { push, sent } = fake()
  await push.notify([rec("S-1", "held", 0, "x".repeat(500))])
  assert.ok(sent[0]!.body.length <= 160)
})

test("disabled: nothing is sent and no session is created", async () => {
  const { push, sent, sessions } = fake({ enabled: false })
  await push.notify([rec("S-1", "awaiting_approval")])
  assert.deepEqual([sent.length, sessions()], [0, 0])
})

test("no push API, a failing send or a failing session never throws", async () => {
  await fake({ noSend: true }).push.notify([rec("S-1", "held")])
  await fake({ send: async () => { throw new Error("no device") } }).push.notify([rec("S-1", "held")])
  const failing = createPush({ send: async () => {}, enabled: true, session: async () => { throw new Error("no session") } })
  await failing.notify([rec("S-1", "held")])
})

test("a failed send is retried at the next change, a successful one is not", async () => {
  let fail = true
  const sent: Sent[] = []
  const push = createPush({ send: async (n: Sent) => { if (fail) throw new Error("x"); sent.push(n) }, enabled: true, session: async () => "s" })
  await push.notify([rec("S-1", "held")])
  fail = false
  await push.notify([rec("S-1", "held")])
  await push.notify([rec("S-1", "held")])
  assert.equal(sent.length, 1)
})

test("push.enabled in config.yaml: default true, false turns it off, anything else is refused", () => {
  const t = tmpBoard()
  assert.equal(loadConfig(join(t.dir, "b")).push.enabled, true)
  const path = join(t.dir, "b/config.yaml")
  const base = readFileSync(path, "utf8")
  writeFileSync(path, base + "push:\n  enabled: false\n")
  assert.equal(loadConfig(join(t.dir, "b")).push.enabled, false)
  writeFileSync(path, base + "push:\n  enabled: maybe\n")
  assert.throws(() => loadConfig(join(t.dir, "b")), /push/)
})

test("the plugin announces a record that starts waiting for the owner, once, and stays silent when push is off", async (t) => {
  const { default: plugin } = await import("../src/plugin.ts")
  const run = async (off: boolean) => {
    const p = tmpProject()
    t.after(() => rmSync(p.dir, { recursive: true, force: true }))
    assert.equal(p.cli(["init", p.dir]).code, 0)
    if (off) writeFileSync(join(p.dir, ".board/config.yaml"), readFileSync(join(p.dir, ".board/config.yaml"), "utf8") + "push:\n  enabled: false\n")
    const original = process.env
    process.env = { ...original, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1" }
    const registered = new Map<string, (input: unknown, ctx: unknown) => Promise<{ content: string }>>()
    const sent: Sent[] = []
    const ctx = {
      location: { directory: p.dir },
      tool: { transform: (f: Function) => f({ add: (def: any) => registered.set(def.name, def.execute) }), hook() {} },
      rpc: { register: async () => ({ events: { emit: async () => {} } }) }, shell: { hook() {} }, permission: { hook() {} },
      storage: { get: async () => undefined, set: async () => {} },
      session: { list: async () => [], update: async () => {}, create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [{ id: "m1", type: "assistant", model: { providerID: "anthropic", id: "claude-opus-5-5" } }], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
      event: { subscribe: async function* () {} },
      experimental: { push: { send: async (n: Sent) => { sent.push(n) }, clear: async () => {} } },
    }
    let close: (() => void) | undefined
    try {
      close = await plugin.setup(ctx)
      const as = (agent: string) => ({ sessionID: "s-" + agent, messageID: "m1", agent })
      const spec = JSON.parse((await registered.get("board_file")!({ kind: "spec_row", title: "Retries are bounded" }, as("planner"))).content)
      await registered.get("board_claim")!({}, as("planner"))
      await registered.get("board_request_approval")!({ id: spec.id, summary: "SECRET SUMMARY" }, as("planner"))
      await registered.get("board_list")!({}, as("planner"))
      return sent
    } finally {
      close?.()
      process.env = original
    }
  }
  const on = await run(false)
  assert.equal(on.length, 1)
  assert.ok(on[0]!.body.includes("S-1") && on[0]!.body.includes("Retries are bounded"))
  assert.doesNotMatch(JSON.stringify(on), /SECRET/)
  assert.equal((await run(true)).length, 0)
})
