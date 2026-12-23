import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"
import { actionFrom } from "../../src/actions.ts"
import { pausedProviders } from "../../src/fallback/bits.ts"
import { deposit, drainInbox } from "../../src/inbox.ts"
import { loadConfig } from "../../src/config.ts"
import { Runner } from "../../src/runner.ts"
import { writeSettings } from "../../src/settings.ts"
import { Board } from "../../src/store.ts"
import { bannerLine2, fallbackCountsFromSources, focusCycleItem, switchNowLine, switchSheetStopsKey } from "../../src/web/app/fallback/model.ts"
import { tmpProject } from "../helpers.ts"

const bundled = join(mkdtempSync(join(tmpdir(), "ob-review-22-")), "api.mjs")
await build({
  entryPoints: [new URL("../../src/web/app/fallback/api.ts", import.meta.url).pathname],
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile: bundled,
  jsx: "automatic",
  jsxImportSource: "preact",
  define: { "process.env.NODE_ENV": "\"test\"" },
})
const api = await import(bundled) as {
  resumeRole: (role: string, model?: string, until?: string) => Promise<{ ok: boolean }>
  saveFallback: (snapshot: { version: string; path: string; versions: Record<string, string>; providers: string[]; roles: unknown[]; catalog: null; families: Record<string, string>; familyRules: unknown[]; paused: unknown[]; overrides: unknown[] }, changes: { key: string; value: unknown }[]) => Promise<{ version: string; versions: Record<string, string> }>
}
const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const now = new Date("2026-12-09T12:00:00.000Z")
const UNTIL = "2026-12-09T18:00:00.000Z"

test("a non-provider stop says it does not switch models by itself", () => {
  assert.equal(switchNowLine("idle"), "stopped on idle, which doesn't switch models by itself")
  assert.equal(switchNowLine("no_progress"), "stopped on no_progress, which doesn't switch models by itself")
  assert.equal(switchNowLine(undefined), "stopped on idle, which doesn't switch models by itself")
  assert.equal(switchNowLine("quota"), "stopped on quota")
  assert.equal(switchNowLine("auth"), "stopped on auth")
  assert.equal(switchNowLine("provider_error"), "stopped on provider_error")
  assert.equal(switchNowLine("model_unavailable"), "stopped on model_unavailable")
  const pop = readFileSync(new URL("../../src/web/app/fallback/switch-popover.tsx", import.meta.url), "utf8")
  assert.match(pop, /switchNowLine\(request\.cause\)/)
})

test("settings failure hides fallback counts and a models failure still counts settings chains", () => {
  const settings = {
    values: {
      providers: ["openai/gpt-5", "google/gemini-2.5-pro"],
      "roles.reviewer.providers": ["google/gemini-2.5-pro"],
    },
    models: { builder: { model: "anthropic/claude-sonnet-4-5" }, reviewer: {} },
  }
  assert.equal(fallbackCountsFromSources(null, { roles: { builder: { providers: ["openai/gpt-5", "google/gemini-2.5-pro"] } } }), null)
  assert.deepEqual(fallbackCountsFromSources(settings, null), { builder: 2, reviewer: 1 })
  assert.deepEqual(fallbackCountsFromSources(
    { values: { "roles.builder.model": "anthropic/claude-sonnet-4-5", providers: ["openai/gpt-5"] }, models: {} },
    null,
  ), { builder: 1 })
})

test("the switch focus cycle skips unchecked radios", () => {
  const radio = (checked: boolean, disabled = false) => ({
    hasAttribute: (name: string) => disabled && name === "disabled",
    getAttribute: (name: string) => name === "type" ? "radio" : null,
    checked,
  })
  const button = { hasAttribute: () => false, getAttribute: () => null }
  assert.equal(focusCycleItem(radio(false)), false)
  assert.equal(focusCycleItem(radio(true)), true)
  assert.equal(focusCycleItem(radio(true, true)), false)
  assert.equal(focusCycleItem(button), true)
  const pop = readFileSync(new URL("../../src/web/app/fallback/switch-popover.tsx", import.meta.url), "utf8")
  assert.match(pop, /focusCycleItem\(node\)/)
})

test("a temporary switch keeps its deadline after the role has already resumed", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const boardDir = join(opened.dir, ".board")
  const board = Board.open(opened.log, loadConfig(boardDir), () => now)
  deposit(boardDir, "runner_resume", { role: "builder", model: "google/gemini-2.5-pro", until: UNTIL })
  await drainInbox(board, boardDir)
  assert.equal(board.runner.overrides?.builder?.model, "google/gemini-2.5-pro")
  assert.equal(board.runner.overrides?.builder?.until, UNTIL)
  board.close()
  const bad = actionFrom({ action: "runner_resume", role: "builder", model: "openai/gpt-5", until: "tomorrow" })
  assert.equal("error" in bad ? bad.error : "", "schema_invalid")
  const posted: string[] = []
  const previous = globalThis.fetch
  globalThis.fetch = (async (_input: string | URL, init?: RequestInit) => {
    posted.push(String(init?.body ?? ""))
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  try {
    await api.resumeRole("builder", "google/gemini-2.5-pro", UNTIL)
  } finally {
    globalThis.fetch = previous
  }
  assert.match(posted.join("\n"), new RegExp(`"until":"${UNTIL}"`))
  const pop = readFileSync(new URL("../../src/web/app/fallback/switch-popover.tsx", import.meta.url), "utf8")
  assert.match(pop, /resumeRole\(request\.role, picked, request\.until\)/)
  assert.match(pop, /const result = await resumeRole\(request\.role, picked\)/)
})

test("the next session uses the agent file when opencode still has the old model", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: google/gemini-2.5-pro\n---\n")
  const board = Board.open(opened.log, loadConfig(join(opened.dir, ".board")), () => now)
  const created: { model?: { providerID: string; id: string } }[] = []
  const runner = new Runner({
    board, boardDir: join(opened.dir, ".board"), project: opened.dir, now: () => now, sandbox: "on",
    env: { OPENBOARD_RUNNER: "1" }, config: () => board.config.runner,
    modelOf: async () => "openai/gpt-5",
    client: {
      async create(_agent, _title, _directory, model) { created.push({ model }); return "ses-1" },
      async prompt() {},
      async wait() {},
      async interrupt() {},
    },
  })
  await runner.startBody("builder")
  assert.deepEqual(created[0]?.model, { providerID: "google", id: "gemini-2.5-pro" })
  assert.equal(board.runner.overrides?.builder, undefined)
  board.close()
})

test("rollback keeps the versions from the save response", async () => {
  const previous = globalThis.fetch
  const puts: { files?: Record<string, string> }[] = []
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input)
    if (path === "/api/settings" && init?.method === "PUT") {
      puts.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({ files: [
        { path: ".board/config.yaml", version: "put-config" },
        { path: ".opencode/agents/builder.md", version: "put-agent" },
      ] }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/settings") return new Response(JSON.stringify({
      version: "get-config", path: ".board/config.yaml",
      versions: { ".board/config.yaml": "get-config", ".opencode/agents/builder.md": "get-agent" },
      values: {}, models: {},
    }), { status: 200, headers: { "content-type": "application/json" } })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  try {
    const saved = await api.saveFallback({
      version: "old-config", path: ".board/config.yaml",
      versions: { ".board/config.yaml": "old-config", ".opencode/agents/builder.md": "old-agent" },
      providers: [], roles: [], catalog: null, families: {}, familyRules: [], paused: [], overrides: [],
    }, [{ key: "models.builder", value: "google/gemini-2.5-pro" }])
    assert.equal(saved.version, "put-config")
    assert.equal(saved.versions[".board/config.yaml"], "put-config")
    assert.equal(saved.versions[".opencode/agents/builder.md"], "put-agent")
    await api.saveFallback({ ...saved, providers: [], roles: [], catalog: null, families: {}, familyRules: [], paused: [], overrides: [] }, [{ key: "models.builder", value: "openai/gpt-5" }])
    assert.equal(puts[1]?.files?.[".board/config.yaml"], "put-config")
    assert.equal(puts[1]?.files?.[".opencode/agents/builder.md"], "put-agent")
  } finally {
    globalThis.fetch = previous
  }
})

test("a null roles mapping still receives a per-role chain", () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const configPath = join(opened.dir, ".board/config.yaml")
  const text = readFileSync(configPath, "utf8").replace(/^roles:[\s\S]*?(?=^families:)/m, "roles: null\n")
  writeFileSync(configPath, text)
  writeSettings(opened.dir, {
    files: { ".board/config.yaml": hash(text) },
    changes: [{ key: "roles.builder.providers", value: ["openai/gpt-5"] }],
  })
  const next = readFileSync(configPath, "utf8")
  const parsed = loadConfig(join(opened.dir, ".board"))
  assert.equal(parsed.runner.error, undefined)
  assert.deepEqual(parsed.roles.builder?.providers, ["openai/gpt-5"])
  assert.match(next, /roles:[\s\S]*\n {2}builder:[\s\S]*providers:/)
  assert.equal(/^builder:/m.test(next), false)
})

test("sheet arrow keys stay inside the switch dialog", () => {
  assert.equal(switchSheetStopsKey("ArrowDown"), true)
  assert.equal(switchSheetStopsKey("ArrowUp"), true)
  assert.equal(switchSheetStopsKey("Home"), true)
  assert.equal(switchSheetStopsKey("End"), true)
  assert.equal(switchSheetStopsKey("j"), false)
  const pop = readFileSync(new URL("../../src/web/app/fallback/switch-popover.tsx", import.meta.url), "utf8")
  assert.match(pop, /if \(switchSheetStopsKey\(event\.key\)\) event\.stopPropagation\(\)/)
})

test("a new quota suspension is visible after an expired or cleared provider pause", () => {
  const at = now.getTime()
  const suspended = {
    builder: { until: UNTIL, cause: { kind: "quota", provider: "openai" } },
    reviewer: { until: UNTIL, cause: { kind: "quota", provider: "Anthropic" } },
  }
  const events = [
    { type: "runner_provider_paused", ts: now.toISOString(), data: { provider: "openai", until: "2026-12-09T11:00:00.000Z", cause: "quota" } },
    { type: "runner_provider_resumed", ts: now.toISOString(), data: { provider: "Anthropic" } },
  ]
  const rows = pausedProviders(events, at, suspended as never)
  assert.deepEqual(rows.map((row) => row.provider).sort(), ["Anthropic", "openai"])
  const live = pausedProviders([
    { type: "runner_provider_paused", ts: now.toISOString(), data: { provider: "openai", until: "2099-01-01T00:00:00.000Z", cause: "auth" } },
  ], at, { builder: suspended.builder } as never)
  assert.equal(live[0]?.cause, "auth")
  assert.equal(live[0]?.until, "2099-01-01T00:00:00.000Z")
})

test("the banner names a partial fallback failure", () => {
  const partial = bannerLine2({ cause: "quota", role: "builder", provider: "anthropic", fallbackCount: 2, triedCount: 1 })
  assert.match(partial?.text ?? "", /1 of 2 fallbacks failed/)
  assert.equal(/every fallback failed/.test(partial?.text ?? ""), false)
  const done = bannerLine2({ cause: "quota", role: "builder", provider: "anthropic", fallbackCount: 2, triedCount: 2 })
  assert.match(done?.text ?? "", /every fallback failed too/)
})
