import assert from "node:assert/strict"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createHash } from "node:crypto"
import { credentialFingerprint, missingCredentials, parseAuthList, readCredentialIndex, resolveAuthProviders } from "../src/credentials.ts"
import { Runner } from "../src/runner.ts"
import { Board } from "../src/store.ts"
import { tmpProject } from "./helpers.ts"

const fp = (ids: string[]) => createHash("sha256").update([...ids].sort().join("\n")).digest("hex").slice(0, 16)

test("parseAuthList fingerprints sorted connection ids and names providers with none", () => {
  const secret = "conn-secret-do-not-keep"
  const parsed = parseAuthList(JSON.stringify([
    { id: "xAI", connections: [{ id: "b" }, { id: "a" }, { id: secret }] },
    { id: "anthropic", connections: [] },
    { provider: "openai", connections: [{ type: "api" }] },
  ]))
  assert.ok(parsed)
  assert.equal(parsed.fingerprints.xai, fp(["a", "b", secret]))
  assert.equal(parsed.empty.has("anthropic"), true)
  assert.equal(parsed.present.has("openai"), true)
  assert.equal(parsed.present.has("xai"), true)
  assert.equal(JSON.stringify(parsed).includes(secret), false)
  assert.equal(parseAuthList("not json"), undefined)
  assert.equal(parseAuthList("[]")?.present.size, 0)
})

test("resolveAuthProviders uses OPENBOARD_OPENCODE_BIN or PATH opencode with a stripped environment", () => {
  const dir = mkdtempSync(join(tmpdir(), "oc-resolve-"))
  const pathBin = join(dir, "path")
  const configured = join(dir, "configured")
  const data = join(dir, "data")
  const write = (folder: string, id: string) => {
    writeFileSync(join(folder, "opencode"), `#!/bin/sh
if [ -n "$ANTHROPIC_API_KEY" ]; then exit 1; fi
case "$*" in
  'auth list --format json') printf '%s\\n' '[{"id":"${id}","connections":[{"id":"kept"}]}]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  }
  mkdirSync(pathBin)
  mkdirSync(configured)
  mkdirSync(data)
  write(pathBin, "openai")
  writeFileSync(join(configured, "oc"), `#!/bin/sh
if [ -n "$ANTHROPIC_API_KEY" ]; then exit 1; fi
case "$*" in
  'auth list --format json') printf '%s\\n' '[{"id":"xai","connections":[{"id":"kept"}]}]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  const env = {
    ...process.env,
    PATH: pathBin,
    OPENBOARD_OPENCODE_BIN: join(configured, "oc"),
    XDG_DATA_HOME: data,
    ANTHROPIC_API_KEY: "sentinel",
  }
  assert.equal(resolveAuthProviders(env).names?.has("xai"), true)
  assert.equal(resolveAuthProviders(env).names?.has("openai"), false)
  const { OPENBOARD_OPENCODE_BIN: _bin, ...without } = env
  const fromPath = resolveAuthProviders(without)
  assert.equal(fromPath.names?.has("openai"), true)
  assert.equal(fromPath.tried, true)
  rmSync(dir, { recursive: true, force: true })
})

test("readCredentialIndex uses OPENBOARD_OPENCODE_BIN and ignores a failed catalog", () => {
  const dir = mkdtempSync(join(tmpdir(), "oc-auth-"))
  const bin = join(dir, "opencode")
  const secret = "id-secret-99"
  writeFileSync(bin, `#!/bin/sh
if [ "$1" = "auth" ] && [ "$2" = "list" ]; then
  printf '%s\\n' '[{"id":"xai","connections":[{"id":"${secret}"}]}]'
  exit 0
fi
exit 1
`)
  chmodSync(bin, 0o755)
  const found = readCredentialIndex(bin, process.env)
  assert.equal(found?.fingerprints.xai, credentialFingerprint([secret]))
  assert.equal(JSON.stringify(found).includes(secret), false)
  writeFileSync(bin, "#!/bin/sh\nexit 1\n")
  assert.equal(readCredentialIndex(bin, process.env), undefined)
  rmSync(dir, { recursive: true, force: true })
})

test("a changed credential fingerprint resumes auth-paused roles", async () => {
  const { tmpBoard } = await import("./helpers.ts")
  const t = tmpBoard(() => new Date("2026-12-09T10:00:00Z"))
  const until = "2026-12-09T16:00:00.000Z"
  let current = credentialFingerprint(["old"])
  t.board.note("runner_suspended", {
    role: "builder", failures: 0, until, level: 5,
    cause: { kind: "auth", message: "xai", provider: "xai" },
    fingerprint: { config: "c", model: "m", credentials: current },
  })
  t.board.note("runner_suspended", {
    role: "planner", failures: 0, until, level: 5,
    cause: { kind: "auth", message: "xai", provider: "xai" },
    fingerprint: { config: "c", model: "m", credentials: current },
  })
  assert.equal(t.board.runner.suspended.builder?.fingerprint?.credentials, credentialFingerprint(["old"]))
  const replayed = Board.openReadOnly(t.logPath, t.board.config)
  assert.equal(replayed.runner.suspended.planner?.fingerprint?.credentials, credentialFingerprint(["old"]))
  replayed.close()
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => new Date("2026-12-09T10:05:00Z"),
    sandbox: "on", env: {}, familyOfAgent: async () => "x",
    client: { create: async () => "s", prompt: async () => {}, wait: async () => ({}), interrupt: async () => {} },
    credentialFingerprint: async () => current,
  })
  await runner.sweep()
  assert.deepEqual(Object.keys(t.board.runner.suspended).sort(), ["builder", "planner"])
  current = credentialFingerprint(["new"])
  await runner.sweep()
  assert.deepEqual(Object.keys(t.board.runner.suspended), [])
  const resumed = t.board.events.filter((event) => event.type === "runner_resumed")
  assert.deepEqual(resumed.map((event) => event.data.via), ["credentials_changed", "credentials_changed"])
  const reopened = Board.openReadOnly(t.logPath, t.board.config)
  assert.equal(reopened.runner.suspended.builder, undefined)
  t.board.close()
})

test("doctor and the credential warning name one login per provider and stay quiet when the catalog or the switch says so", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const planner = join(p.dir, ".opencode/agents/planner.md")
  writeFileSync(planner, readFileSync(planner, "utf8").replace(/^model:.*$/m, "model: xai/grok-4"))
  const bin = join(p.dir, "opencode")
  writeFileSync(bin, `#!/bin/sh
case "$*" in
  --version) echo 2.5.1 ;;
  models) printf 'xai/grok-4\\nopenai/gpt-6.2-sol\\n' ;;
  'auth list --format json') printf '%s\\n' '[{"id":"openai","connections":[{"id":"kept"}]}]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  const env = { ...process.env, PATH: p.dir, OPENBOARD_OPENCODE_BIN: bin, XDG_DATA_HOME: join(p.dir, "data"), ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", XAI_API_KEY: "" }
  const warned = p.cli(["doctor"], env).out
  const hits = warned.split("\n").filter((line) => /no stored credential/.test(line))
  assert.equal(hits.length, 1)
  assert.match(hits[0]!, /warn\s+credentials: xai has no stored credential; run `openboard login xai`/)
  assert.equal(warned.includes("kept"), false)
  const models = { builder: "xai/grok-4", planner: "xai/grok-4", reviewer: "openai/gpt" }
  assert.deepEqual(missingCredentials(p.dir, models, bin, env), ["xai has no stored credential; run `openboard login xai`"])
  writeFileSync(bin, "#!/bin/sh\nexit 1\n")
  assert.deepEqual(missingCredentials(p.dir, models, bin, env), [])
  const config = join(p.dir, ".board/config.yaml")
  writeFileSync(config, readFileSync(config, "utf8").replace(/require_configured_model:\s*\S+/, "require_configured_model: false"))
  writeFileSync(bin, `#!/bin/sh
case "$*" in
  --version) echo 2.5.1 ;;
  'auth list --format json') printf '%s\\n' '[]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  assert.doesNotMatch(p.cli(["doctor"], env).out, /no stored credential/)
  rmSync(p.dir, { recursive: true, force: true })
})
