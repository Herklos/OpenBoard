import assert from "node:assert/strict"
import http from "node:http"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { localTime } from "../src/clock.ts"
import { providerGuidance, type GuidanceEvent } from "../src/credentials.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { renderNeeds } from "../src/web/render.ts"
import { viewsFromBoard } from "../src/views.ts"
import { tmp, tmpProject } from "./helpers.ts"

const roles = [
  { role: "builder", model: "xai/grok-4" },
  { role: "planner", model: "openai/gpt" },
]
const names = new Set(["xai", "openai"])
const at = "2026-12-14T15:04:00.000Z"
const reset = "2026-12-14T16:30:00.000Z"

function line(events: GuidanceEvent[], known: Set<string> | undefined = names) {
  return providerGuidance(roles, events, known, {})
}

test("provider guidance names credentials, the last journal failure, and one next step", () => {
  const auth = line([{
    ts: at, type: "runner_stopped",
    data: { role: "builder", outcome: "failed", cause: { kind: "auth", status: 401, code: "invalid_grant", message: "no", provider: "xai" } },
  }])
  assert.equal(auth[0], `xai: credentials present; last failure auth at ${localTime(at)} (roles builder); run openboard login xai`)
  assert.match(auth[1]!, /^openai: credentials present; no provider failure; nothing to do$/)

  const limited = line([{
    ts: at, type: "runner_suspended",
    data: { role: "planner", cause: { kind: "quota", status: 429, message: "slow", provider: "openai", reset } },
  }])
  assert.equal(limited[1], `openai: credentials present; last failure quota at ${localTime(at)} (roles planner); wait until ${localTime(reset)} or switch the role's model`)

  const noReset = line([{
    ts: at, type: "runner_stopped",
    data: { role: "planner", outcome: "failed", cause: { kind: "provider_error", status: 429, message: "slow", provider: "openai" } },
  }])
  assert.match(noReset[1]!, /last failure quota at .+; wait and retry$/)

  const missing = line([{
    ts: at, type: "runner_stopped",
    data: { role: "planner", outcome: "failed", cause: { kind: "model_unavailable", message: "gone", provider: "openai" } },
  }])
  assert.match(missing[1]!, /last failure model_unavailable at .+; pick a model opencode lists for openai$/)

  const quiet = line([])
  assert.deepEqual(quiet, [
    "xai: credentials present; no provider failure; nothing to do",
    "openai: credentials present; no provider failure; nothing to do",
  ])
  assert.match(line([], new Set())[0]!, /^xai: credentials missing; no provider failure; run openboard login xai$/)
  assert.match(providerGuidance(roles, [], undefined, {})[0]!, /^xai: credentials unknown; no provider failure; nothing to do$/)
})

test("doctor and the needs page use the same provider guidance", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const planner = join(p.dir, ".opencode/agents/planner.md")
  writeFileSync(planner, readFileSync(planner, "utf8").replace(/^model:.*$/m, "model: openai/gpt"))
  const builder = join(p.dir, ".opencode/agents/builder.md")
  writeFileSync(builder, readFileSync(builder, "utf8").replace(/^model:.*$/m, "model: xai/grok-4"))
  const data = join(p.dir, "data")
  mkdirSync(join(data, "opencode"), { recursive: true })
  writeFileSync(join(data, "opencode", "auth.json"), JSON.stringify({ xai: { type: "api", key: "local" } }))
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.note("runner_suspended", {
    role: "builder", failures: 0, until: "2026-12-14T21:00:00.000Z", level: 5,
    cause: { kind: "auth", status: 401, code: "provider.auth", message: "no", provider: "xai" },
  })
  board.close()
  const env = { ...process.env, XDG_DATA_HOME: data, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_STATE_HOME: join(p.dir, "state"), ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", XAI_API_KEY: "" }
  const out = p.cli(["doctor"], env).out
  const guidance = out.split("\n").filter((row) => /^\s*(ok|warn)\s+guidance:/.test(row))
  assert.equal(guidance.length >= 2, true)
  const xai = guidance.find((row) => row.includes("xai:"))!
  assert.match(xai, /warn\s+guidance: xai: credentials present; last failure auth at .+ \(roles builder\); run openboard login xai/)
  assert.match(guidance.find((row) => row.includes("openai:"))!, /openai: credentials missing; no provider failure; run openboard login openai/)
  const opened = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
  const view = viewsFromBoard(opened, {
    now: new Date("2026-12-14T15:10:00Z"), view: "needs",
    models: { builder: "xai/grok-4", planner: "openai/gpt" },
    credentialNames: new Set(["xai"]),
  })
  opened.close()
  const items = (view.needs as { items: { id: string; title: string; summary: string | null }[] }).items
  const login = items.find((item) => item.id === "login:xai")
  assert.ok(login)
  assert.equal(login.summary, xai.replace(/^\s*warn\s+guidance:\s*/, ""))
  const html = renderNeeds(view.needs as { items: Record<string, unknown>[] })
  assert.match(html, /run openboard login xai/)
  rmSync(p.dir, { recursive: true, force: true })
})

test("needs you shows model_unavailable guidance when the suspension cause has no provider", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.note("runner_suspended", {
    role: "planner", failures: 0, until: "2026-12-14T21:00:00.000Z", level: 1,
    cause: { kind: "model_unavailable", message: "xai/grok-0-missing is not offered" },
  })
  board.close()
  const opened = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
  const view = viewsFromBoard(opened, {
    now: new Date(), view: "needs",
    models: { planner: "xai/grok-0-missing" },
    credentialNames: new Set(["xai"]),
  })
  opened.close()
  const items = (view.needs as { items: { id: string; title: string; summary: string | null }[] }).items
  const shown = items.filter((item) => item.id === "provider:xai" || (item.summary ?? "").includes("model_unavailable"))
  assert.equal(shown.length, 1)
  assert.match(shown[0]!.title, /^xai: credentials present; last failure model_unavailable at .+ \(roles planner\); pick a model opencode lists for xai$/)
  assert.equal(shown[0]!.summary, shown[0]!.title)
  rmSync(p.dir, { recursive: true, force: true })
})

function authListBin(dir: string, name: string, id: string) {
  const bin = join(dir, name)
  writeFileSync(bin, `#!/bin/sh
if [ -n "$ANTHROPIC_API_KEY" ]; then exit 1; fi
case "$*" in
  'auth list --format json') printf '%s\\n' '[{"id":"${id}","connections":[{"id":"kept"}]}]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  return bin
}

test("doctor guidance uses OPENBOARD_OPENCODE_BIN when auth.json is absent", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const pathBin = tmp()
  const configured = tmp()
  authListBin(pathBin, "opencode", "openai")
  const custom = authListBin(configured, "oc", "xai")
  const data = join(p.dir, "data")
  mkdirSync(data, { recursive: true })
  const env = {
    ...process.env,
    PATH: pathBin,
    OPENBOARD_OPENCODE_BIN: custom,
    XDG_DATA_HOME: data,
    XDG_CONFIG_HOME: join(p.dir, "config"),
    XDG_STATE_HOME: join(p.dir, "state"),
    ANTHROPIC_API_KEY: "sentinel",
    OPENAI_API_KEY: "",
    XAI_API_KEY: "",
  }
  const out = p.cli(["doctor"], env).out
  assert.match(out, /providers:.*builder xai present/)
  assert.match(out, /guidance: xai: credentials present/)
  assert.doesNotMatch(out, /credentials unknown/)
  assert.doesNotMatch(out, /credentials are not in auth.json/)
  rmSync(p.dir, { recursive: true, force: true })
})

test("web classifies credentials from PATH opencode when auth.json and OPENBOARD_OPENCODE_BIN are absent", async () => {
  const { startWeb } = await import("../src/web/server.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  board.note("runner_suspended", {
    role: "builder", failures: 0, until: "2026-12-14T21:00:00.000Z", level: 5,
    cause: { kind: "auth", status: 401, code: "provider.auth", message: "no", provider: "xai" },
  })
  board.close()
  const pathBin = tmp()
  authListBin(pathBin, "opencode", "xai")
  const data = join(p.dir, "data")
  mkdirSync(data, { recursive: true })
  const saved = {
    PATH: process.env.PATH,
    OPENBOARD_OPENCODE_BIN: process.env.OPENBOARD_OPENCODE_BIN,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    XAI_API_KEY: process.env.XAI_API_KEY,
  }
  process.env.PATH = pathBin
  delete process.env.OPENBOARD_OPENCODE_BIN
  process.env.XDG_DATA_HOME = data
  process.env.XDG_CONFIG_HOME = join(p.dir, "config")
  process.env.XDG_STATE_HOME = join(p.dir, "state")
  process.env.ANTHROPIC_API_KEY = "sentinel"
  process.env.OPENAI_API_KEY = ""
  process.env.XAI_API_KEY = ""
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const body = await new Promise<string>((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1", port: web.port, path: "/api/view/needs", method: "GET",
        headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}` },
      }, (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk) => chunks.push(chunk))
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
      })
      req.on("error", reject)
      req.end()
    })
    assert.match(body, /xai: credentials present/)
    assert.doesNotMatch(body, /credentials unknown/)
  } finally {
    await web.close()
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(p.dir, { recursive: true, force: true })
  }
})
