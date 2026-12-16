import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { waitFor, waitForInbox } from "./helpers.ts"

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
