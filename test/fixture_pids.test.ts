import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { test } from "node:test"
import { fixturePids, killFixtureChildren } from "./helpers.ts"

test("fixturePids finds a live child and killFixtureChildren clears it", async () => {
  const token = `obfix-${process.pid}-${Date.now()}`
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)", token], { stdio: "ignore" })
  assert.ok(child.pid)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(fixturePids(token).includes(child.pid))
  await killFixtureChildren(token)
  assert.deepEqual(fixturePids(token), [])
})
