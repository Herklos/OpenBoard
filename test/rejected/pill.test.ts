import assert from "node:assert/strict"
import { test } from "node:test"
import { agentPill, statusPill } from "../../src/web/app/states.ts"

const live = { connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0 }

test("the rejected pill names the count once and points at Needs me", () => {
  const pill = agentPill({ ...live, rejected: 2 })
  assert.equal(pill.kind, "rejected")
  assert.equal(pill.label, "2 rejected inbox files, show in Needs me")
  assert.equal(pill.count, "")
  assert.equal(pill.label.includes("2 rejected inbox files 2"), false)
})

test("one rejected inbox file is singular", () => {
  const pill = agentPill({ ...live, rejected: 1 })
  assert.equal(pill.label, "1 rejected inbox file, show in Needs me")
  const status = statusPill({ ...live, rejected: 1 })
  assert.equal(status.text, "1 rejected inbox file")
  assert.equal(status.short, "1 rejected")
})
