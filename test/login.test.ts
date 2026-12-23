import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { run } from "../src/cli.ts"
import { writeLoginMarker } from "../src/login.ts"
import { ROOT, tmpProject } from "./helpers.ts"

function login(exit: number, args = ["xai"]) {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const bin = join(p.dir, "fake-opencode")
  writeFileSync(bin, `#!/bin/sh\necho "$@" > "${join(p.dir, "args.txt")}"\nexit ${exit}\n`)
  chmodSync(bin, 0o755)
  const lines: string[] = []
  process.env.OPENBOARD_OPENCODE_BIN = bin
  const code = run(["login", ...args], p.dir, (s) => lines.push(s), (s) => lines.push(s))
  return code.then((c) => ({ c, text: lines.join("\n"), p, marker: join(p.dir, ".board/state/login-refreshed.json") }))
}

test("login runs opencode auth login for the provider and records the refresh", async () => {
  const r = await login(0)
  assert.equal(r.c, 0)
  assert.equal(readFileSync(join(r.p.dir, "args.txt"), "utf8").trim(), "auth login xai")
  assert.equal(JSON.parse(readFileSync(r.marker, "utf8")).refreshes[0].provider, "xai")
  assert.match(r.text, /login saved for xai/)
})

test("two provider logins both stay recorded", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  writeLoginMarker(board, "xai", new Date("2026-12-09T10:00:00Z"))
  writeLoginMarker(board, "anthropic", new Date("2026-12-09T10:05:00Z"))
  const raw = readFileSync(join(board, "state", "login-refreshed.json"), "utf8")
  assert.match(raw, /xai/)
  assert.match(raw, /anthropic/)
})

test("overlapping logins for different providers both stay recorded", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const providers = Array.from({ length: 8 }, (_, i) => `p${i}`)
  const src = `import { writeLoginMarker } from ${JSON.stringify(pathToFileURL(join(ROOT, "src/login.ts")).href)}; writeLoginMarker(process.argv[1], process.argv[2]);`
  await Promise.all(providers.map((provider) => new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "-e", src, board, provider], { stdio: ["ignore", "inherit", "inherit"] })
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${provider} exited ${code}`)))
  })))
  const raw = JSON.parse(readFileSync(join(board, "state", "login-refreshed.json"), "utf8"))
  assert.deepEqual(raw.refreshes.map((item: { provider: string }) => item.provider).sort(), providers)
})

test("a login that fails records nothing, and a missing provider is a usage error", async () => {
  const failed = await login(1)
  assert.equal(failed.c, 1)
  assert.equal(existsSync(failed.marker), false)
  const usage = await login(0, [])
  assert.equal(usage.c, 1)
  assert.match(usage.text, /openboard login <provider>/)
})
