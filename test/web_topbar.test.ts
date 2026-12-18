import assert from "node:assert/strict"
import { test } from "node:test"
import { agentPill, agentsPopover, limitBack } from "../src/web/app/states.ts"
import { formatReset } from "../src/web/app/stall/time.ts"

const live = { connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0 }

test("agent pill states come from the status inputs", () => {
  const running = agentPill({ ...live, running: 2 })
  assert.equal(running.kind, "running")
  assert.equal(running.label, "2 running")
  assert.equal(running.count, "2")
  assert.equal(running.mark, "dot")
  assert.notEqual(running.label, running.tone)

  const idle = agentPill(live)
  assert.equal(idle.kind, "idle")
  assert.equal(idle.label, "Idle")
  assert.equal(idle.mark, "ring")

  const paused = agentPill({ ...live, runnerOn: false })
  assert.equal(paused.kind, "paused")
  assert.equal(paused.label, "Paused")
  assert.equal(paused.mark, "pause")
  assert.equal(paused.tone, "muted")

  const limit = agentPill({ ...live, runnerOn: false, usage: true, back: "14:00" })
  assert.equal(limit.kind, "stopped")
  assert.equal(limit.label, "Usage limit · 14:00")
  assert.equal(limit.tone, "warn")
  assert.equal(limit.mark, "octagon")

  const quota = agentPill({ ...live, quota: "openai", back: "14:00" })
  assert.equal(quota.kind, "suspended")
  assert.match(quota.label, /openai quota · 14:00/)

  const failed = agentPill({ ...live, failures: 1 })
  assert.equal(failed.kind, "failed")
  assert.equal(failed.label, "1 failed today")
  assert.equal(failed.count, "1")
  assert.equal(failed.tone, "danger")
  assert.equal(failed.mark, "fail")

  const still = agentPill({ ...live, running: 2, failures: 1 })
  assert.equal(still.kind, "running")
  assert.match(agentPill({ ...live, journalLive: false }).label, /No board server/)
})

test("limit time is taken from the pause sentence, else midnight for a usage stop", () => {
  assert.equal(limitBack("Paused: openai quota reached. Wait until 14:00, or switch.", false), "14:00")
  assert.equal(limitBack(undefined, true), formatReset(undefined))
  assert.equal(limitBack(undefined, false), undefined)
})

test("agents popover lists live sessions, All agents and Pause all", () => {
  const pop = agentsPopover({
    running: [
      { role: "builder", card: "K-3", title: "pnpm overrides", elapsed: "12 min" },
      { role: "reviewer", card: "T-12", title: "Retry handoffs", elapsed: "3 min" },
    ],
    sessions: 6,
    limit: 20,
  })
  assert.equal(pop.title, "2 running")
  assert.equal(pop.detail, "6 of 20 sessions today")
  assert.equal(pop.rows.length, 2)
  assert.equal(pop.rows[0]!.role, "builder")
  assert.equal(pop.rows[0]!.card, "K-3")
  assert.equal(pop.all, "All agents")
  assert.equal(pop.pause, "Pause all")
  const empty = agentsPopover({ running: [] })
  assert.equal(empty.detail, "")
  assert.deepEqual(empty.rows, [])
})
