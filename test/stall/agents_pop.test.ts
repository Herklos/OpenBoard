import assert from "node:assert/strict"
import { test } from "node:test"
import { agentsPopover } from "../../src/web/app/states.ts"
import { popBlock } from "../../src/web/app/stall/copy.ts"
import type { StallBlocker } from "../../src/web/app/stall/types.ts"

const rows = [{ role: "builder", card: "T-5", title: "Static guards", elapsed: "35 s" }]
const now = new Date("2026-12-09T10:00:00")

test("agents popover title mirrors the pill and the budget exposes numbers for the meter", () => {
  const running = agentsPopover({ running: rows, sessions: 7, limit: 20, pill: { kind: "running", label: "1 running" } })
  assert.equal(running.title, "1 running")
  assert.equal(running.used, 7)
  assert.equal(running.limit, 20)
  assert.equal(running.paused, false)
  assert.equal(running.pause, "Pause all")

  const idle = agentsPopover({ running: [], sessions: 4, limit: 20, pill: { kind: "idle", label: "Idle" } })
  assert.equal(idle.title, "Idle")

  const paused = agentsPopover({ running: [], pill: { kind: "paused", label: "Paused" } })
  assert.equal(paused.title, "Paused")
  assert.equal(paused.paused, true)
  assert.equal(paused.pause, "Resume all")
  assert.equal(paused.limit, 0)

  const suspended = agentsPopover({ running: [], pill: { kind: "suspended", label: "builder suspended · 14:30" } })
  assert.equal(suspended.title, "builder suspended")

  const daily = agentsPopover({ running: [], pill: { kind: "limit", label: "Daily limit · 00:00" } })
  assert.equal(daily.title, "Daily limit reached")

  const degraded = agentsPopover({ running: rows, pill: { kind: "running", label: "1 running · builder suspended" } })
  assert.equal(degraded.title, "1 running")
})

test("popover blocker callout splits lead and rest, offers Inspect, and drops the paused block", () => {
  const suspended: StallBlocker = { reason: "suspended", roles: ["builder"], readyBlockedCount: 1, resetsAt: "2026-12-09T14:30:00", triggerCard: { id: "T-5", title: "x", error: "", parked: true }, actions: [] }
  const block = popBlock(suspended, now)
  assert.match(block.lead, /^builder suspended/)
  assert.equal(`${block.lead} ${block.rest}`.trim(), block.text)
  assert.equal(block.primary?.label, "Resume builder")
  assert.equal(block.secondary?.label, "Inspect T-5")

  const daily: StallBlocker = { reason: "daily_limit", roles: "all", readyBlockedCount: 2, dailySessions: { used: 20, limit: 20 }, triggerCard: { id: "T-9", title: "x", error: "", starts: 6, parked: false }, actions: [] }
  const limit = popBlock(daily, now)
  assert.equal(limit.lead, "Daily limit reached.")
  assert.match(limit.rest, /T-9 used 6\./)
  assert.equal(limit.primary?.label, "Raise limit")
  assert.equal(limit.secondary?.id, "inspect_card")

  const paused: StallBlocker = { reason: "paused", roles: "all", readyBlockedCount: 1, actions: [] }
  assert.equal(popBlock(paused, now).skip, true)
})
