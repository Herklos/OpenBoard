import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createHash } from "node:crypto"
import { build } from "esbuild"
import { suspensionFacts } from "../../src/fallback/bits.ts"
import { deposit, drainInbox } from "../../src/inbox.ts"
import { loadConfig } from "../../src/config.ts"
import { readSettings, writeSettings } from "../../src/settings.ts"
import { Board } from "../../src/store.ts"
import { bannerLine2, buildSwitchList, focusChainControl, resumeKeepsSettings, switchGroups } from "../../src/web/app/fallback/model.ts"
import { tmpProject } from "../helpers.ts"

const bundled = join(mkdtempSync(join(tmpdir(), "ob-review-21-")), "api.mjs")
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
const { resumeRole } = await import(bundled) as { resumeRole: (role: string, model?: string) => Promise<{ ok: boolean; code?: string }> }

function immediateTimers(): () => void {
  const real = globalThis.setTimeout
  globalThis.setTimeout = ((fn: TimerHandler) => {
    if (typeof fn === "function") queueMicrotask(() => fn())
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  return () => { globalThis.setTimeout = real }
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const now = new Date("2026-12-09T12:00:00.000Z")
const UNTIL = "2026-12-09T18:00:00.000Z"

test("a retried temporary switch keeps the suspension deadline", async () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  writeFileSync(join(opened.dir, ".opencode/agents/builder.md"), "---\ndescription: builder\nmodel: openai/gpt-5\n---\n")
  const boardDir = join(opened.dir, ".board")
  const board = Board.open(opened.log, loadConfig(boardDir), () => now)
  board.note("runner_suspended", { role: "builder", failures: 1, until: UNTIL, level: 1, cause: { kind: "quota", message: "quota" } })
  deposit(boardDir, "runner_resume", { role: "builder", model: "google/gemini-2.5-pro" })
  await drainInbox(board, boardDir)
  assert.equal(board.runner.suspended.builder, undefined)
  assert.equal(board.runner.overrides?.builder?.until, UNTIL)
  deposit(boardDir, "runner_resume", { role: "builder", model: "google/gemini-2.5-pro" })
  await drainInbox(board, boardDir)
  assert.equal(board.runner.overrides?.builder?.model, "google/gemini-2.5-pro")
  assert.equal(board.runner.overrides?.builder?.until, UNTIL)
  board.close()
})

test("resume polling timeout is not a confirmed rejection", async () => {
  assert.equal(resumeKeepsSettings("timeout"), true)
  assert.equal(resumeKeepsSettings("independence"), false)
  assert.equal(resumeKeepsSettings(undefined), false)
  const restore = immediateTimers()
  const previous = globalThis.fetch
  globalThis.fetch = (async (input: string | URL) => {
    const path = String(input)
    if (path === "/api/action") return new Response(JSON.stringify({ requestId: "req-1" }), { status: 202, headers: { "content-type": "application/json" } })
    if (path === "/api/inbox") return new Response(JSON.stringify({ items: [{ requestId: "req-1", state: "queued" }] }), { status: 200, headers: { "content-type": "application/json" } })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  try {
    const result = await resumeRole("builder", "openai/gpt-5")
    assert.equal(result.ok, false)
    assert.equal(result.code, "timeout")
  } finally {
    restore()
    globalThis.fetch = previous
  }
})

test("an inbox refusal is not a resume timeout", async () => {
  const restore = immediateTimers()
  const previous = globalThis.fetch
  globalThis.fetch = (async (input: string | URL) => {
    const path = String(input)
    if (path === "/api/action") return new Response(JSON.stringify({ requestId: "req-2" }), { status: 202, headers: { "content-type": "application/json" } })
    if (path === "/api/inbox") return new Response(JSON.stringify({ items: [{ requestId: "req-2", state: "refused", code: "independence", message: "different family" }] }), { status: 200, headers: { "content-type": "application/json" } })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  try {
    const result = await resumeRole("reviewer", "openai/gpt-5")
    assert.equal(result.ok, false)
    assert.equal(result.code, "independence")
    assert.equal(resumeKeepsSettings(result.code), false)
  } finally {
    restore()
    globalThis.fetch = previous
  }
})

test("flow role mappings and comma model ids round-trip", () => {
  const opened = tmpProject()
  assert.equal(opened.cli(["init"]).code, 0)
  const configPath = join(opened.dir, ".board/config.yaml")
  const text = readFileSync(configPath, "utf8").replace(/^roles:[\s\S]*?(?=^families:)/m, "roles:\n  builder: { class: executor }\n")
  writeFileSync(configPath, text)
  const comma = "openai/foo,google/bar"
  writeSettings(opened.dir, {
    files: { ".board/config.yaml": hash(text) },
    changes: [
      { key: "roles.builder.providers", value: ["openai/gpt-5"] },
      { key: "providers", value: [comma] },
    ],
  })
  const next = readFileSync(configPath, "utf8")
  const parsed = loadConfig(join(opened.dir, ".board"))
  assert.equal(parsed.runner.error, undefined)
  assert.equal(parsed.roles.builder?.class, "executor")
  assert.deepEqual(parsed.roles.builder?.providers, ["openai/gpt-5"])
  assert.deepEqual(parsed.providers, [comma])
  assert.deepEqual(readSettings(opened.dir).values.providers, [comma])
  assert.match(next, /"openai\/foo,google\/bar"/)
})

test("unavailable models render below every usable model", () => {
  const listed = buildSwitchList({
    role: "builder",
    current: "anthropic/claude-sonnet-4-5",
    fallbacks: ["paused/fallback", "openai/gpt-5"],
    catalog: ["google/gemini-2.5-pro", "paused/other"],
    paused: [{ provider: "paused", until: "17:02", cause: "quota" }],
  })
  const grouped = switchGroups(listed.rows, false, false)
  assert.deepEqual(grouped.fallbacks.map((row) => row.model), ["openai/gpt-5"])
  assert.deepEqual(grouped.others.map((row) => row.model), ["google/gemini-2.5-pro"])
  assert.deepEqual(grouped.blocked.map((row) => row.model), ["paused/fallback", "paused/other"])
  assert.equal(grouped.fallbacks.some((row) => row.disabled), false)
  assert.equal(grouped.others.some((row) => row.disabled), false)
})

test("chain focus restoration queries the role chain, not the document", () => {
  const css = globalThis.CSS
  Object.assign(globalThis, { CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`) } })
  const seen: string[] = []
  const role = {
    querySelector(query: string) {
      seen.push(`role:${query}`)
      return { id: "role-chain" }
    },
  }
  const defaults = {
    querySelector(query: string) {
      seen.push(`default:${query}`)
      return { id: "default-chain" }
    },
  }
  const name = "Move openai/gpt-5 up"
  assert.equal((focusChainControl(role as unknown as ParentNode, name) as { id?: string } | null)?.id, "role-chain")
  assert.equal((focusChainControl(defaults as unknown as ParentNode, name) as { id?: string } | null)?.id, "default-chain")
  assert.match(seen.find((query) => query.startsWith("role:")) ?? "", /aria-label=.*gpt-5/)
  assert.match(seen.find((query) => query.startsWith("default:")) ?? "", /aria-label=.*gpt-5/)
  assert.equal(seen.filter((query) => query.startsWith("role:")).length, 1)
  if (css) globalThis.CSS = css
})

test("snapshot fallback count is configured, and the banner waits for recorded attempts", () => {
  const events = [1, 2, 3].map((n) => ({
    type: "runner_fallback",
    ts: `2026-12-09T11:0${n}:00.000Z`,
    data: { role: "builder", model: `openai/try-${n}` },
  }))
  const facts = suspensionFacts(events, "builder", "quota", 1)
  assert.equal(facts.fallbackCount, 1)
  assert.equal(facts.triedFallbacks?.length, 3)
  const configured = bannerLine2({ cause: "quota", role: "builder", provider: "anthropic", fallbackCount: 2, triedCount: 0 })
  assert.match(configured?.text ?? "", /builder has 2 fallbacks/)
  assert.equal(/every fallback failed/.test(configured?.text ?? ""), false)
  const failed = bannerLine2({ cause: "quota", role: "builder", provider: "anthropic", fallbackCount: 2, triedCount: 3 })
  assert.match(failed?.text ?? "", /every fallback failed too/)
  const none = bannerLine2({ cause: "quota", role: "builder", provider: "anthropic", fallbackCount: 0, triedCount: 0 })
  assert.match(none?.text ?? "", /builder has no fallback models/)
})
