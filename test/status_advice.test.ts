import { test } from "node:test"
import assert from "node:assert/strict"
import { formatProcessStart } from "../src/lock.ts"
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

test("status mode none points at openboard up", () => {
  const data: StatusData = {
    server: { mode: "none" },
    runner: { state: "off", why: "disabled in config" },
    roles: [],
    errors: [],
    attention: [],
  }
  assert.match(statusText(data), /Server: none: no opencode server holds this board\. Start one here: openboard up \(or opencode --standalone\)/)
})

test("status writer from a lock holder uses pid, command and started", () => {
  const data: StatusData = {
    server: { mode: "writer", pid: 99, since: "Thu Dec 10 12:00:00 2026", command: "opencode serve" },
    runner: { state: "on", why: "config" },
    roles: [],
    errors: [],
    attention: [],
  }
  assert.match(statusText(data), /Server: writer pid 99 \(opencode serve\), started /)
  const zone = process.env.TZ
  process.env.TZ = "Europe/Paris"
  try {
    const started = formatProcessStart("54000", "btime 86400\n", 100)
    assert.match(statusText({ ...data, server: { ...data.server, since: "1970-01-02T00:09:00.000Z" } }), new RegExp(`Server: writer pid 99 \\(opencode serve\\), started ${started.replace(/[()]/g, "\\$&")}`))
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
  assert.match(statusText(data), /^Runner: on \(config\)$/m)
  assert.doesNotMatch(statusText(data), /OPENBOARD_RUNNER=1 is ignored/)
  assert.match(statusText({ ...data, runnerIgnoreNote: true }), /OPENBOARD_RUNNER=1 is ignored/)
})
