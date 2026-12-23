import assert from "node:assert/strict"
import { test } from "node:test"
import { popBlock } from "../../src/web/app/stall/copy.ts"
import type { StallBlocker } from "../../src/web/app/stall/types.ts"

const now = new Date("2026-12-09T10:00:00")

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
