import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { overrideRows, pausedProviders } from "../../src/fallback/bits.ts"
import { assertResumeModel } from "../../src/fallback/resume.ts"
import { deposit, drainInbox } from "../../src/inbox.ts"
import { Runner } from "../../src/runner.ts"
import { applyOf, readSettings, writeSettings } from "../../src/settings.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { A, PASS, readyTask, tmpBoard, tmpProject } from "../helpers.ts"
import { createHash } from "node:crypto"

const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const now = new Date("2026-12-09T12:00:00.000Z")
const UNTIL = "2026-12-09T18:00:00.000Z"

test("a reviewer override starts a card the configured family would skip", async () => {
  let clock = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => clock)
  const id = readyTask(t)
  t.board.claim("builder", A, id)
  t.board.submit(A.session, id, { evidence: PASS })
  t.board.note("runner_model_override", { role: "reviewer", model: "google/gemini-2.5-pro", until: "2026-12-09T18:00:00.000Z" })
  const created: { agent: string; model?: { providerID: string; id: string } }[] = []
  const runner = new Runner({
    board: t.board,
    boardDir: join(t.dir, "b"),
    now: () => clock,
    sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async (role) => (role === "reviewer" ? "openai" : "anthropic"),
    config: () => t.board.config.runner,
    client: {
      async create(agent: string, _title: string, _directory?: string, model?: { providerID: string; id: string }) {
        created.push({ agent, ...(model ? { model } : {}) })
        return `ses-${created.length}`
      },
      async prompt() {},
      wait: () => new Promise(() => {}),
      async interrupt() {},
    },
  })
  await runner.trigger()
  assert.equal(created[0]?.agent, "reviewer")
  assert.deepEqual(created[0]?.model, { providerID: "google", id: "gemini-2.5-pro" })
  t.board.close()
})

test("an implicit default keeps the first configured fallback for the retry", async () => {
  let clock = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => clock)
  readyTask(t)
  t.board.config.roles.builder!.providers = ["openai/gpt-6.2-sol"]
  const tried: unknown[] = []
  const down = { status: 503, message: "down" }
  const runner = new Runner({
    board: t.board,
    boardDir: join(t.dir, "b"),
    now: () => clock,
    sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai",
    modelOf: async () => undefined,
    providerOf: async () => "opencode",
    config: () => ({ ...t.board.config.runner, max_sessions_per_day: 1 }),
    client: {
      async create(_agent: string, _title: string, _directory?: string, model?: { providerID: string; id: string }) {
        tried.push(model ? `${model.providerID}/${model.id}` : "implicit")
        return `ses-${tried.length}`
      },
      async prompt() {},
      async wait(session: string) {
        if (session === "ses-1") return {
          context: [{ type: "idle", outcome: "failed", error: down }],
        }
        return new Promise(() => {})
      },
      async interrupt() {},
    },
  })
  await runner.trigger()
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(tried, ["implicit", "openai/gpt-6.2-sol"])
  t.board.close()
})

test("make default expires a live override after the role already resumed", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const agentPath = join(opened.dir, ".opencode/agents/builder.md")
  writeFileSync(agentPath, "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  board.note("runner_suspended", { role: "builder", failures: 1, until: UNTIL, level: 1, cause: { kind: "quota", message: "quota" } })
  deposit(join(opened.dir, ".board"), "runner_resume", { role: "builder", model: "openai/gpt-5-codex" })
  await drainInbox(board, join(opened.dir, ".board"))
  assert.equal(board.runner.overrides?.builder?.model, "openai/gpt-5-codex")
  assert.equal(board.runner.suspended.builder, undefined)
  writeFileSync(agentPath, "---\ndescription: builder\nmodel: google/gemini-2.5-pro\n---\n")
  deposit(join(opened.dir, ".board"), "runner_resume", { role: "builder", model: "google/gemini-2.5-pro" })
  await drainInbox(board, join(opened.dir, ".board"))
  assert.equal(board.runner.suspended.builder, undefined)
  assert.deepEqual(overrideRows(board.runner, now.getTime()), [])
  assert.equal(existsSync(join(opened.dir, ".board/inbox/rejected")), false)
  board.close()
})

test("a refused model switch leaves runner.stop in place", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const boardDir = join(opened.dir, ".board")
  writeFileSync(join(boardDir, "runner.stop"), "")
  const board = Board.open(opened.log, loadConfig(boardDir), () => now)
  board.note("runner_suspended", { role: "reviewer", failures: 1, until: UNTIL, level: 1, cause: { kind: "quota", message: "quota" } })
  deposit(boardDir, "runner_resume", { role: "reviewer", model: "openai/gpt-5" })
  await drainInbox(board, boardDir)
  assert.equal(existsSync(join(boardDir, "runner.stop")), true)
  assert.equal(board.runner.suspended.reviewer?.until, UNTIL)
  board.close()
})

test("resetting a domain role's only local providers field drops the empty role", () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const configPath = join(opened.dir, ".board/config.yaml")
  const text = readFileSync(configPath, "utf8").replace(/^roles:[\s\S]*?(?=^families:)/m, "roles:\n  reviewer:\n    providers: [openai/gpt-5]\n")
  writeFileSync(configPath, text)
  const version = hash(text)
  writeSettings(opened.dir, {
    files: { ".board/config.yaml": version },
    changes: [{ key: "roles.reviewer.providers", value: null }],
  })
  const next = readFileSync(configPath, "utf8")
  assert.equal(next.includes("reviewer:"), false)
  assert.equal(loadConfig(join(opened.dir, ".board")).roles.reviewer?.class, "validator")
  assert.equal(readSettings(opened.dir).values["roles.reviewer.providers"], undefined)
  assert.equal(applyOf("roles.reviewer.providers") !== undefined, true)
})

test("POST /api/action rejects a reviewer resume model before deposit", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: opened.dir, host: "127.0.0.1", port: 0, write: true })
  const origin = `http://127.0.0.1:${web.port}`
  const inbox = join(opened.dir, ".board/inbox")
  const deposited = () => existsSync(inbox) ? readdirSync(inbox).filter((name) => name.endsWith(".json")) : []
  const post = (model: string) => fetch(`${origin}/api/action`, {
    method: "POST",
    headers: { authorization: `Bearer ${web.token}`, origin, "content-type": "application/json" },
    body: JSON.stringify({ action: "runner_resume", role: "reviewer", model }),
  })
  try {
    const same = await post("openai/gpt-5-codex")
    assert.equal(same.status, 409)
    assert.equal((await same.json()).error, "independence")
    assert.deepEqual(deposited(), [])
    const bad = await post("gpt-5")
    assert.equal(bad.status, 400)
    assert.equal((await bad.json()).error, "schema_invalid")
    assert.deepEqual(deposited(), [])
  } finally {
    await web.close()
  }
})

test("an auth suspension pauses that provider when no provider pause was journaled", () => {
  const at = now.getTime()
  const events: { type: string; ts: string; data: Record<string, unknown> }[] = []
  const suspended = {
    builder: {
      until: UNTIL,
      cause: { kind: "auth", provider: "openai" },
    },
  }
  assert.deepEqual(pausedProviders(events, at, suspended).map((row) => [row.provider, row.cause]), [["openai", "auth"]])
  assert.deepEqual(pausedProviders(events, at), [])
})

test("resetting a role chain keeps Instructions inside another role's multiline description", () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const configPath = join(opened.dir, ".board/config.yaml")
  const text = readFileSync(configPath, "utf8").replace(
    /^roles:[\s\S]*?(?=^families:)/m,
    [
      "roles:",
      "  builder:",
      "    providers:",
      "      - openai/gpt-5",
      "  reviewer:",
      "    class: validator",
      "    description: |",
      "      Instructions:",
      "      stay in the multiline string",
      "",
    ].join("\n"),
  )
  writeFileSync(configPath, text)
  writeSettings(opened.dir, {
    files: { ".board/config.yaml": hash(text) },
    changes: [{ key: "roles.builder.providers", reset: true }],
  })
  const next = readFileSync(configPath, "utf8")
  assert.equal(next.includes("builder:"), false)
  assert.match(next, /Instructions:/)
  assert.match(next, /stay in the multiline string/)
  assert.equal(readSettings(opened.dir).values["roles.builder.providers"], undefined)
  assert.equal(loadConfig(join(opened.dir, ".board")).roles.reviewer?.description?.includes("Instructions:"), true)
})

test("an override reserves the intended card, not an earlier card from the same family", async () => {
  let clock = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => clock)
  const first = readyTask(t, "earlier")
  t.board.claim("builder", { session: "s-g", model: "google/gemini-2.5-pro", agent: "builder" }, first)
  t.board.submit("s-g", first, { evidence: PASS })
  const second = readyTask(t, "later")
  t.board.claim("builder", { session: "s-o", model: "openai/gpt-5", agent: "builder" }, second)
  t.board.submit("s-o", second, { evidence: PASS })
  t.board.note("runner_model_override", { role: "reviewer", model: "google/gemini-2.5-pro", until: "2026-12-09T18:00:00.000Z" })
  const runner = new Runner({
    board: t.board,
    boardDir: join(t.dir, "b"),
    now: () => clock,
    sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" },
    config: () => t.board.config.runner,
    client: {
      async create() { return "ses-review" },
      async prompt() {},
      wait: () => new Promise(() => {}),
      async interrupt() {},
    },
  })
  const started = await runner.startBody("reviewer", undefined, undefined, undefined, undefined, undefined, second)
  assert.equal(started, "ses-review")
  assert.deepEqual([...runner.reserved.values()], [second])
  assert.equal(runner.reserved.has("ses-review") && [...runner.reserved.values()].includes(first), false)
  t.board.close()
})

test("an expired override follows the board clock, not the last journal timestamp", () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  let clock = new Date("2026-12-09T10:00:00.000Z")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => clock)
  board.note("runner_model_override", { role: "builder", model: "google/gemini-2.5-pro", until: "2026-12-09T12:00:00.000Z" })
  assert.ok(Date.parse(board.events.at(-1)!.ts) < Date.parse("2026-12-09T12:00:00.000Z"))
  clock = new Date("2026-12-09T13:00:00.000Z")
  assert.doesNotThrow(() => assertResumeModel(board, "reviewer", "google/gemini-2.5-pro"))
  board.close()
})

test("runner_resume applies a model override when the role is unsuspended and the breaker has a tally", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const boardDir = join(opened.dir, ".board")
  const board = Board.open(opened.log, loadConfig(boardDir), () => now)
  board.note("runner_stopped", {
    role: "builder", session: null, reason: "start_failed", outcome: "failed",
    cause: { kind: "start_failed", message: "down" },
  })
  assert.equal(board.runner.suspended.builder, undefined)
  assert.equal(board.runner.breaker.starts > 0, true)
  deposit(boardDir, "runner_resume", { role: "builder", model: "google/gemini-2.5-pro", until: UNTIL })
  await drainInbox(board, boardDir)
  assert.equal(board.runner.overrides?.builder?.model, "google/gemini-2.5-pro")
  assert.equal(board.runner.overrides?.builder?.until, UNTIL)
  assert.equal(existsSync(join(boardDir, "inbox/rejected")), false)
  board.close()
})

test("a reviewer retry stays on the intended card and skips that card's author family", async () => {
  let clock = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => clock)
  const first = readyTask(t, "earlier")
  t.board.claim("builder", { session: "s-g", model: "google/gemini-2.5-pro", agent: "builder" }, first)
  t.board.submit("s-g", first, { evidence: PASS })
  const second = readyTask(t, "later")
  t.board.claim("builder", { session: "s-o", model: "openai/gpt-5", agent: "builder" }, second)
  t.board.submit("s-o", second, { evidence: PASS })
  t.board.config.roles.reviewer!.providers = ["openai/gpt-5", "google/gemini-2.5-pro"]
  const created: string[] = []
  let n = 0
  const runner = new Runner({
    board: t.board,
    boardDir: join(t.dir, "b"),
    now: () => clock,
    sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" },
    modelOf: async () => "anthropic/claude-sonnet-4-5",
    config: () => t.board.config.runner,
    client: {
      async create(_agent: string, _title: string, _directory?: string, model?: { providerID: string; id: string }) {
        n++
        if (n === 1) {
          const error = new Error("down")
          error.name = "APIError"
          throw error
        }
        created.push(model ? `${model.providerID}/${model.id}` : "implicit")
        return "ses-review"
      },
      async prompt() {},
      wait: () => new Promise(() => {}),
      async interrupt() {},
    },
  })
  const started = await runner.startBody("reviewer", undefined, undefined, undefined, undefined, undefined, second)
  assert.equal(started, "ses-review")
  assert.deepEqual(created, ["google/gemini-2.5-pro"])
  assert.deepEqual([...runner.reserved.values()], [second])
  assert.equal([...runner.reserved.values()].includes(first), false)
  t.board.close()
})

test("resetting providers on an inline role mapping keeps the other fields", () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const configPath = join(opened.dir, ".board/config.yaml")
  const text = readFileSync(configPath, "utf8").replace(
    /^roles:[\s\S]*?(?=^families:)/m,
    "roles: { builder: { class: executor, providers: [openai/gpt-5], description: hi } }\n",
  )
  writeFileSync(configPath, text)
  writeSettings(opened.dir, {
    files: { ".board/config.yaml": hash(text) },
    changes: [{ key: "roles.builder.providers", reset: true }],
  })
  const next = readFileSync(configPath, "utf8")
  const parsed = loadConfig(join(opened.dir, ".board"))
  assert.equal(parsed.runner.error, undefined)
  assert.equal(parsed.roles.builder?.class, "executor")
  assert.match(parsed.roles.builder?.description ?? "", /hi/)
  assert.equal(parsed.roles.builder?.providers, undefined)
  assert.equal(next.includes("providers"), false)
  assert.match(next, /description/)
})

test("a quota failure does not pause the provider for six hours, and a quota suspension synthesizes the pause", async () => {
  let clock = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => clock)
  readyTask(t)
  t.board.config.roles.builder!.providers = ["openai/gpt-5-codex"]
  let n = 0
  const runner = new Runner({
    board: t.board,
    boardDir: join(t.dir, "b"),
    now: () => clock,
    sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" },
    modelOf: async () => "anthropic/claude-sonnet-4-5",
    config: () => t.board.config.runner,
    client: {
      async create() {
        n++
        if (n === 1) {
          const error = new Error("quota")
          error.name = "QuotaError"
          throw error
        }
        return "ses-2"
      },
      async prompt() {},
      wait: () => new Promise(() => {}),
      async interrupt() {},
    },
  })
  await runner.startBody("builder")
  assert.equal(t.board.events.some((event) => event.type === "runner_provider_paused"), false)
  const until = "2099-01-01T00:00:00.000Z"
  const rows = pausedProviders([], clock.getTime(), {
    builder: { ts: clock.toISOString(), failures: 1, until, level: 1, cause: { kind: "quota", message: "quota", provider: "openai" } },
  })
  assert.deepEqual(rows, [{ provider: "openai", until, cause: "quota" }])
  t.board.close()
})
