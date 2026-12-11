import { test } from "node:test"
import assert from "node:assert/strict"
import { statusText, type StatusData } from "../src/status.ts"

function text(command: string | undefined): string {
  const data: StatusData = {
    server: {
      mode: "reader",
      holder: { pid: 4321, since: "Thu Dec 10 12:00:00 2026", ...(command ? { command } : {}) },
    },
    runner: { state: "on", why: "config" },
    roles: [],
    errors: [],
    attention: [],
  }
  return statusText(data)
}

test("status tells you to check a live opencode lock holder, not to stop it", () => {
  const held = text("/usr/local/bin/opencode serve --port 49152")
  assert.match(held, /Check that pid/)
  assert.match(held, /openboard (file|approve)/)
  assert.doesNotMatch(held, /Stop that process/)
  assert.match(text("node scripts/other.js"), /Stop that process/)
})
