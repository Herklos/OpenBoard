import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import http from "node:http"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { overrideRows, pausedProviders } from "../../src/fallback/bits.ts"
import { applyOf, readSettings, writeSettings } from "../../src/settings.ts"
import { deposit, drainInbox } from "../../src/inbox.ts"
import { Runner } from "../../src/runner.ts"
import { CLASS_LIMITS, type RunnerConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { readyTask, tmp, tmpBoard, tmpProject } from "../helpers.ts"

const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const now = new Date("2026-12-09T12:00:00.000Z")
const UNTIL = "2026-12-09T18:00:00.000Z"
const CHAIN = ["openai/gpt-5-codex", "google/gemini-2.5-pro"]

const CONFIG = `roles:
  builder:
    class: executor
    writes: [task]
    description: Builds
  reviewer:
    class: validator
    writes: []
    independent_of: builder
    description: Checks
    providers:
      - google/gemini-2.5-pro
providers:
  - openai/gpt-5-codex
  - google/gemini-2.5-pro
`

function project() {
  const root = tmp()
  mkdirSync(join(root, ".board"), { recursive: true })
  mkdirSync(join(root, ".opencode/agents"), { recursive: true })
  writeFileSync(join(root, ".board/config.yaml"), CONFIG)
  writeFileSync(join(root, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  writeFileSync(join(root, ".opencode/agents/reviewer.md"), "---\ndescription: reviewer\nmodel: anthropic/claude-sonnet-4-5\n---\n")
  return root
}

const cfgPath = (root: string) => join(root, ".board/config.yaml")
const versionOf = (root: string) => hash(readFileSync(cfgPath(root), "utf8"))

test("providers and per-role providers apply on the next session", () => {
  assert.equal(applyOf("providers"), "next_session")
  assert.equal(applyOf("roles.builder.providers"), "next_session")
})

test("readSettings returns the default chain and a role chain", () => {
  const root = project()
  const read = readSettings(root)
  assert.deepEqual(read.values.providers, CHAIN)
  assert.deepEqual(read.values["roles.reviewer.providers"], ["google/gemini-2.5-pro"])
})

test("writeSettings dedupes a providers list and keeps the first occurrence", () => {
  const root = project()
  writeSettings(root, {
    files: { ".board/config.yaml": versionOf(root) },
    changes: [{ key: "providers", value: ["openai/gpt-5-codex", "google/gemini-2.5-pro", "openai/gpt-5-codex"] }],
  })
  const text = readFileSync(cfgPath(root), "utf8")
  assert.equal(text.split("openai/gpt-5-codex").length - 1, 1)
  assert.deepEqual(readSettings(root).values.providers, CHAIN)
})

test("writeSettings rejects a providers entry that is not provider/model", () => {
  const root = project()
  const before = readFileSync(cfgPath(root), "utf8")
  assert.throws(() => writeSettings(root, {
    files: { ".board/config.yaml": hash(before) },
    changes: [{ key: "providers", value: ["gpt-5-codex"] }],
  }), (error: unknown) => (error as { code?: string }).code === "settings_invalid")
  assert.equal(readFileSync(cfgPath(root), "utf8"), before)
})

test("null and reset drop a role chain so the role uses the default", () => {
  const root = project()
  writeSettings(root, {
    files: { ".board/config.yaml": versionOf(root) },
    changes: [{ key: "roles.reviewer.providers", value: null }],
  })
  assert.equal(readFileSync(cfgPath(root), "utf8").split("google/gemini-2.5-pro").length - 1, 1)
  assert.equal(readSettings(root).values["roles.reviewer.providers"], undefined)
  writeSettings(root, {
    files: { ".board/config.yaml": versionOf(root) },
    changes: [{ key: "roles.reviewer.providers", value: ["google/gemini-2.5-flash"] }],
  })
  writeSettings(root, {
    files: { ".board/config.yaml": versionOf(root) },
    changes: [{ key: "roles.reviewer.providers", reset: true }],
  })
  assert.equal(readSettings(root).values["roles.reviewer.providers"], undefined)
  assert.deepEqual(readSettings(root).values.providers, CHAIN)
})

function suspend(board: Board, role: string, kind = "quota") {
  board.note("runner_suspended", {
    role, failures: 1, until: UNTIL, level: 1, reason: kind,
    cause: { kind, message: kind },
  })
}

async function resume(dir: string, board: Board, role: string, model?: string) {
  const boardDir = join(dir, ".board")
  deposit(boardDir, "runner_resume", model ? { role, model } : { role })
  await drainInbox(board, boardDir)
}

function rejectedCode(dir: string): string | undefined {
  const rejected = join(dir, ".board/inbox/rejected")
  try {
    const name = readdirSync(rejected).find((entry) => entry.endsWith(".json"))
    if (!name) return
    return JSON.parse(readFileSync(join(rejected, name), "utf8")).error?.code
  } catch { return }
}

test("runner_resume with a model clears the suspension and records the override", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const board = Board.open(opened.log, (await import("../../src/config.ts")).loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "builder")
  await resume(opened.dir, board, "builder", "openai/gpt-5-codex")
  assert.equal(board.runner.suspended.builder, undefined)
  const noted = board.events.find((event) => event.type === "runner_model_override")
  assert.deepEqual(noted?.data, { role: "builder", model: "openai/gpt-5-codex", until: UNTIL })
  const overrides = (board.runner as { overrides?: Record<string, { model: string; until: string; setAt?: string }> }).overrides
  assert.equal(overrides?.builder?.model, "openai/gpt-5-codex")
  assert.equal(overrides?.builder?.until, UNTIL)
  assert.equal(overrides?.builder?.setAt, noted?.ts)
  board.close()
})

test("runner_resume rejects a model in the independent_of role's family", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "reviewer")
  await resume(opened.dir, board, "reviewer", "openai/gpt-5-codex")
  assert.equal(rejectedCode(opened.dir), "independence")
  assert.equal(board.runner.suspended.reviewer?.until, UNTIL)
  assert.equal(board.events.some((event) => event.type === "runner_resumed"), false)
  board.close()
})

test("runner_resume rejects a model that is not provider/model", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "builder")
  await resume(opened.dir, board, "builder", "gpt-5-codex")
  assert.equal(rejectedCode(opened.dir), "schema_invalid")
  assert.equal(board.runner.suspended.builder?.until, UNTIL)
  board.close()
})

test("make default seeds the role chain and resumes on the picked model over a live override", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "builder")
  await resume(opened.dir, board, "builder", "openai/gpt-5-codex")
  assert.equal(board.runner.overrides?.builder?.model, "openai/gpt-5-codex")
  board.close()
  const agentPath = ".opencode/agents/builder.md"
  writeSettings(opened.dir, {
    files: {
      ".board/config.yaml": versionOf(opened.dir),
      [agentPath]: hash(readFileSync(join(opened.dir, agentPath), "utf8")),
    },
    changes: [
      { key: "models.builder", value: "google/gemini-2.5-pro" },
      { key: "roles.builder.providers", value: ["openai/gpt-5", "anthropic/claude-sonnet-4-5"] },
    ],
  })
  assert.match(readFileSync(join(opened.dir, agentPath), "utf8"), /model: google\/gemini-2\.5-pro/)
  assert.deepEqual(readSettings(opened.dir).values["roles.builder.providers"], ["openai/gpt-5", "anthropic/claude-sonnet-4-5"])
  const next = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(next, "builder")
  deposit(join(opened.dir, ".board"), "runner_resume", { role: "builder", model: "google/gemini-2.5-pro" })
  await drainInbox(next, join(opened.dir, ".board"))
  const row = next.runner.overrides?.builder
  assert.equal(row?.model, "google/gemini-2.5-pro")
  assert.ok(row?.until && Date.parse(row.until) <= now.getTime())
  assert.deepEqual(overrideRows(next.runner, now.getTime()), [])
  next.close()
})

test("make default resume with the saved model leaves no active override", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "builder")
  await resume(opened.dir, board, "builder", "openai/gpt-5-codex")
  assert.equal(board.runner.overrides?.builder?.model, "openai/gpt-5-codex")
  board.close()
  const agentPath = ".opencode/agents/builder.md"
  writeSettings(opened.dir, {
    files: {
      ".board/config.yaml": versionOf(opened.dir),
      [agentPath]: hash(readFileSync(join(opened.dir, agentPath), "utf8")),
    },
    changes: [{ key: "models.builder", value: "google/gemini-2.5-pro" }],
  })
  assert.match(readFileSync(join(opened.dir, agentPath), "utf8"), /model: google\/gemini-2\.5-pro/)
  const next = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(next, "builder")
  await resume(opened.dir, next, "builder", "google/gemini-2.5-pro")
  assert.equal(next.runner.suspended.builder, undefined)
  assert.deepEqual(overrideRows(next.runner, now.getTime()), [])
  next.close()
})

test("until resume journals an active override when the model is not the configured one", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "builder")
  await resume(opened.dir, board, "builder", "google/gemini-2.5-pro")
  assert.deepEqual(overrideRows(board.runner, now.getTime()), [{ role: "builder", model: "google/gemini-2.5-pro", until: UNTIL }])
  board.close()
})

test("runner_resume independence uses a live override of the independent_of role", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: anthropic/claude-sonnet-4-5\n---\n")
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "builder")
  await resume(opened.dir, board, "builder", "openai/gpt-5")
  suspend(board, "reviewer")
  await resume(opened.dir, board, "reviewer", "openai/gpt-5-codex")
  assert.equal(rejectedCode(opened.dir), "independence")
  assert.equal(board.runner.suspended.reviewer?.until, UNTIL)
  board.close()
})

test("web runner_resume with the picked model replaces a different live override", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "builder")
  await resume(opened.dir, board, "builder", "openai/gpt-5-codex")
  assert.equal(board.runner.overrides?.builder?.model, "openai/gpt-5-codex")
  suspend(board, "builder")
  board.close()
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: opened.dir, host: "127.0.0.1", port: 0, write: true })
  const origin = `http://127.0.0.1:${web.port}`
  const body = JSON.stringify({ action: "runner_resume", role: "builder", model: "google/gemini-2.5-pro" })
  const posted = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
      headers: {
        host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}`, origin,
        "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
      },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
  try {
    assert.equal(posted.status, 202, posted.body)
    const name = (JSON.parse(posted.body) as { queued: string }).queued
    const item = JSON.parse(readFileSync(join(opened.dir, ".board/inbox", name), "utf8")) as { args: { model?: string; role?: string } }
    assert.equal(item.args.role, "builder")
    assert.equal(item.args.model, "google/gemini-2.5-pro")
    const next = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
    await drainInbox(next, join(opened.dir, ".board"))
    assert.equal(next.runner.overrides?.builder?.model, "google/gemini-2.5-pro")
    next.close()
  } finally {
    await web.close()
  }
})

test("runner_resume without a model keeps a live override", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  suspend(board, "builder")
  await resume(opened.dir, board, "builder", "openai/gpt-5-codex")
  await resume(opened.dir, board, "builder")
  assert.deepEqual(board.runner.overrides?.builder, { model: "openai/gpt-5-codex", until: UNTIL, setAt: now.toISOString() })
  board.close()
})

test("pausedProviders hides pauses whose until has passed", () => {
  const at = now.getTime()
  const events = [
    { type: "runner_provider_paused", ts: UNTIL, data: { provider: "anthropic", until: "2026-12-09T11:00:00.000Z", cause: { kind: "quota" } } },
    { type: "runner_provider_paused", ts: UNTIL, data: { provider: "openai", until: UNTIL, cause: "auth" } },
    { type: "runner_provider_paused", ts: UNTIL, data: { provider: "google", until: now.toISOString(), cause: "quota" } },
    { type: "runner_provider_paused", ts: UNTIL, data: { provider: "xai", until: "", cause: "quota" } },
  ]
  assert.deepEqual(pausedProviders(events, at).map((row) => row.provider), ["openai", "xai"])
})

test("overrideRows hides overrides whose until has passed", () => {
  const at = now.getTime()
  const rows = overrideRows({
    overrides: {
      builder: { model: "openai/gpt-5-codex", until: UNTIL },
      reviewer: { model: "google/gemini-2.5-pro", until: "2026-12-09T11:00:00.000Z" },
      owner: { model: "anthropic/claude-sonnet-4-5", until: "" },
    },
  } as never, at)
  assert.deepEqual(rows.map((row) => row.role), ["builder", "owner"])
})

test("startBody uses a live model override and ignores an expired one", async () => {
  const t = tmpBoard(() => now)
  readyTask(t)
  const created: { model?: { providerID: string; id: string } }[] = []
  const limits: RunnerConfig = {
    enabled: true, max_concurrent: 1, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 },
    max_steps_per_session: 30, idle_stop_seconds: 120, global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true,
  }
  const runner = new Runner({
    board: t.board, boardDir: join(t.dir, "b"), now: () => now, sandbox: "on", env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai", config: () => limits, modelOf: async () => "anthropic/claude-sonnet-4-5",
    client: {
      async create(_agent, _title, _directory, model) { created.push({ model }); return "ses-1" },
      async prompt() {},
      async wait() {},
      async interrupt() {},
    },
  })
  const state = t.board.runner as { overrides?: Record<string, { model: string; until: string }> }
  state.overrides = { builder: { model: "openai/gpt-5-codex", until: UNTIL } }
  await runner.startBody("builder")
  assert.deepEqual(created[0]?.model, { providerID: "openai", id: "gpt-5-codex" })
  created.length = 0
  state.overrides = { builder: { model: "openai/gpt-5-codex", until: "2026-12-09T11:00:00.000Z" } }
  await runner.startBody("builder")
  assert.equal(created[0]?.model, undefined)
  t.board.close()
})

function get(port: number, token: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, headers: { authorization: `Bearer ${token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("GET /api/models and /api/snapshot expose fallback status", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const bin = join(opened.dir, "models-bin")
  writeFileSync(bin, "#!/bin/sh\nprintf '%s\\n' openai/gpt-5-codex google/gemini-2.5-pro anthropic/claude-sonnet-4-5\n", { mode: 0o755 })
  const previous = process.env.OPENBOARD_OPENCODE_BIN
  process.env.OPENBOARD_OPENCODE_BIN = bin
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  const card = readyTask({ dir: opened.dir, logPath: opened.log, board, reopen: () => board })
  board.note("runner_stopped", {
    role: "builder", session: "ses-1", outcome: "failed", reason: "quota", record: card, model: "anthropic/claude-sonnet-4-5",
    cause: { kind: "quota", message: "quota" },
  })
  board.note("runner_fallback", { role: "builder", model: "openai/gpt-5-codex", message: "quota" })
  suspend(board, "builder")
  board.note("runner_provider_paused", { provider: "anthropic", until: "2099-01-01T00:00:00.000Z", cause: { kind: "quota" } })
  board.note("runner_provider_paused", { provider: "openai", until: "2020-01-01T00:00:00.000Z", cause: { kind: "quota" } })
  board.note("runner_model_override", { role: "builder", model: "google/gemini-2.5-pro", until: "2099-01-01T00:00:00.000Z" })
  board.note("runner_model_override", { role: "reviewer", model: "openai/gpt-5", until: "2020-01-01T00:00:00.000Z" })
  board.close()
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: opened.dir, host: "127.0.0.1", port: 0, write: true })
  try {
    const models = await get(web.port, web.token, "/api/models")
    assert.equal(models.status, 200)
    const catalog = JSON.parse(models.body) as {
      models: string[] | null
      families: Record<string, string>
      familyRules: { contains: string; family: string }[]
      checkedAt: string
      pausedProviders: { provider: string; until: string; cause: string }[]
      overrides: { role: string; model: string; until: string }[]
      roles: Record<string, unknown>
    }
    assert.deepEqual([...(catalog.models ?? [])].sort(), ["anthropic/claude-sonnet-4-5", "google/gemini-2.5-pro", "openai/gpt-5-codex"])
    assert.equal(typeof catalog.families["openai/gpt-5-codex"], "string")
    assert.equal(catalog.familyRules.some((rule) => rule.contains === "gpt" && rule.family === "openai"), true)
    assert.equal(Number.isNaN(Date.parse(catalog.checkedAt)), false)
    assert.equal(catalog.pausedProviders.some((row) => row.provider === "anthropic" && row.until === "2099-01-01T00:00:00.000Z" && row.cause === "quota"), true)
    assert.equal(catalog.pausedProviders.some((row) => row.provider === "openai"), false)
    assert.deepEqual(catalog.overrides, [{ role: "builder", model: "google/gemini-2.5-pro", until: "2099-01-01T00:00:00.000Z" }])
    assert.equal(typeof catalog.roles.builder, "object")
    const snap = JSON.parse((await get(web.port, web.token, "/api/snapshot")).body) as {
      shellStatus: {
        pausedProviders: { provider: string }[]
        overrides: { role: string; model: string }[]
        blockers: { reason: string; causeKind?: string; lastModel?: string; fallbackCount?: number; triedFallbacks?: { model: string }[] }[]
      }
    }
    assert.equal(snap.shellStatus.pausedProviders.some((row) => row.provider === "anthropic"), true)
    assert.deepEqual(snap.shellStatus.overrides, [{ role: "builder", model: "google/gemini-2.5-pro", until: "2099-01-01T00:00:00.000Z" }])
    const held = snap.shellStatus.blockers.find((row) => row.reason === "suspended")
    assert.equal(held?.causeKind, "quota")
    assert.equal(held?.lastModel, "anthropic/claude-sonnet-4-5")
    assert.equal(held?.fallbackCount, 0)
    assert.equal(held?.triedFallbacks?.length, 1)
  } finally {
    if (previous === undefined) delete process.env.OPENBOARD_OPENCODE_BIN
    else process.env.OPENBOARD_OPENCODE_BIN = previous
    await web.close()
  }
})

test("suspended blocker fallbackCount uses the configured fallback chain", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const configPath = join(opened.dir, ".board/config.yaml")
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace(
    "roles:\n",
    "providers:\n  - openai/gpt-5-codex\n  - google/gemini-2.5-pro\nroles:\n",
  ))
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  readyTask({ dir: opened.dir, logPath: opened.log, board, reopen: () => board })
  board.note("runner_stopped", {
    role: "builder", session: "ses-1", outcome: "failed", reason: "quota", model: "anthropic/claude-sonnet-4-5",
    cause: { kind: "quota", message: "quota" },
  })
  suspend(board, "builder")
  board.close()
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: opened.dir, host: "127.0.0.1", port: 0, write: true })
  try {
    const snap = JSON.parse((await get(web.port, web.token, "/api/snapshot")).body) as {
      shellStatus: { blockers: { reason: string; fallbackCount?: number }[] }
    }
    assert.equal(snap.shellStatus.blockers.find((row) => row.reason === "suspended")?.fallbackCount, 2)
  } finally {
    await web.close()
  }
})
