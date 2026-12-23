import assert from "node:assert/strict"
import { test } from "node:test"
import { agentPill, statusPill } from "../../src/web/app/states.ts"

const live = { connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0 }

test("the agents pill ignores rejected inbox files", () => {
  const pill = agentPill({ ...live, rejected: 2 })
  assert.equal(pill.kind, "idle")
  assert.equal(pill.label, "Idle")
  assert.doesNotMatch(pill.aria, /rejected/)
})

test("one rejected inbox file is singular on the status line", () => {
  const status = statusPill({ ...live, rejected: 1 })
  assert.equal(status.text, "1 rejected inbox file")
  assert.equal(status.short, "1 rejected")
})
