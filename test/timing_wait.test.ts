import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { themePaintMatches, waitFor, waitForInbox } from "./helpers.ts"

test("waitFor keeps polling until the condition is true", async () => {
  const started = Date.now()
  let ready = false
  setTimeout(() => { ready = true }, 1100)
  const ok = await waitFor(() => ready, { timeout: 15_000, interval: 20 })
  assert.equal(ok, true)
  assert.ok(Date.now() - started >= 1000)
  assert.ok(Date.now() - started < 5_000)
})

test("waitForInbox outlasts a one-second cold start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-inbox-wait-"))
  mkdirSync(dir, { recursive: true })
  const started = Date.now()
  setTimeout(() => writeFileSync(join(dir, "item.json"), "{}\n"), 1100)
  const ok = await waitForInbox(dir, { timeout: 15_000 })
  assert.equal(ok, true)
  assert.ok(Date.now() - started >= 1000)
  assert.ok(Date.now() - started < 5_000)
})

test("waitForInbox fails when the child exits before an inbox file exists", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-inbox-exit-"))
  const child = spawn(process.execPath, ["-e", "process.stdout.write('no deposit\\n'); process.exit(1)"])
  await assert.rejects(() => waitForInbox(dir, { child, timeout: 5_000 }), (error: unknown) => {
    assert.match(error instanceof Error ? error.message : String(error), /no deposit/)
    return true
  })
})

test("theme paint matches only the scheme colours", () => {
  assert.equal(themePaintMatches("dark", { background: "rgba(0, 0, 0, 0)", color: "rgb(0, 0, 0)", colorScheme: "" }), false)
  assert.equal(themePaintMatches("dark", { background: "rgb(13, 17, 23)", color: "rgb(230, 237, 243)", colorScheme: "dark" }), true)
  assert.equal(themePaintMatches("light", { background: "rgb(13, 17, 23)", color: "rgb(230, 237, 243)", colorScheme: "dark" }), false)
  assert.equal(themePaintMatches("light", { background: "rgba(246, 247, 249, 1)", color: "rgb(20, 24, 31)", colorScheme: "light" }), true)
})


