import assert from "node:assert/strict"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { run } from "../src/cli.ts"
import { tmpProject } from "./helpers.ts"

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
  assert.equal(JSON.parse(readFileSync(r.marker, "utf8")).provider, "xai")
  assert.match(r.text, /login saved for xai/)
})

test("a login that fails records nothing, and a missing provider is a usage error", async () => {
  const failed = await login(1)
  assert.equal(failed.c, 1)
  assert.equal(existsSync(failed.marker), false)
  const usage = await login(0, [])
  assert.equal(usage.c, 1)
  assert.match(usage.text, /openboard login <provider>/)
})
