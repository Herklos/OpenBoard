import { test } from "node:test"
import assert from "node:assert/strict"
import { formatProcessStart } from "../src/lock.ts"
import { statusText, type StatusData } from "../src/status.ts"

test("status advice names lock holders, none mode, and writer details", () => {
  const held: StatusData = {
    server: {
      mode: "reader",
      holder: { pid: 4321, since: "Thu Dec 10 12:00:00 2026", command: "/usr/local/bin/opencode serve --port 49152" },
    },
    runner: { state: "on", why: "config" },
    roles: [],
    errors: [],
    attention: [],
  }
  assert.match(statusText(held), /Check that pid/)
  assert.match(statusText(held), /openboard (file|approve)/)
  assert.doesNotMatch(statusText(held), /Stop that process/)
  assert.match(statusText({
    ...held,
    server: { mode: "reader", holder: { pid: 4321, since: "Thu Dec 10 12:00:00 2026", command: "node scripts/other.js" } },
  }), /Stop that process/)

  assert.match(statusText({
    server: { mode: "none" },
    runner: { state: "off", why: "disabled in config" },
    roles: [],
    errors: [],
    attention: [],
  }), /Server: none: no opencode server holds this board\. Start one here: openboard up \(or opencode --standalone\)/)

  const writer: StatusData = {
    server: { mode: "writer", pid: 99, since: "Thu Dec 10 12:00:00 2026", command: "opencode serve" },
    runner: { state: "on", why: "config" },
    roles: [],
    errors: [],
    attention: [],
  }
  assert.match(statusText(writer), /Server: writer pid 99 \(opencode serve\), started /)
  const zone = process.env.TZ
  process.env.TZ = "Europe/Paris"
  try {
    const started = formatProcessStart("54000", "btime 86400\n", 100)
    assert.match(statusText({ ...writer, server: { ...writer.server, since: "1970-01-02T00:09:00.000Z" } }), new RegExp(`Server: writer pid 99 \\(opencode serve\\), started ${started.replace(/[()]/g, "\\$&")}`))
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
  assert.match(statusText(writer), /^Runner: on \(config\)$/m)
  assert.doesNotMatch(statusText(writer), /OPENBOARD_RUNNER=1 is ignored/)
  assert.match(statusText({ ...writer, runnerIgnoreNote: true }), /OPENBOARD_RUNNER=1 is ignored/)
})
