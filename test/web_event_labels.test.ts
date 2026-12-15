import assert from "node:assert/strict"
import { test } from "node:test"
import { activityLines, eventSentence, foldSentences } from "../src/web/event-label.ts"
import { metaLine, pillKind, placeColumn } from "../src/web/app/present.ts"

test("event types and reasons become plain sentences", () => {
  assert.equal(eventSentence({ verb: "runner_tool" }), "Agent used a tool")
  assert.equal(eventSentence({ sentence: "Runner done · claim_none" }), "Session ended: nothing to claim")
  assert.equal(eventSentence({ verb: "runner_stopped", reason: "idle" }), "Session ended: went idle")
  assert.equal(eventSentence({ verb: "runner_stopped", reason: "step_limit" }), "Session ended: hit its step limit")
  assert.equal(eventSentence({ verb: "runner_stopped", reason: "lease_expired" }), "Session ended: lease expired")
  assert.equal(eventSentence({ verb: "lease_expired" }), "lease expired")
  assert.equal(eventSentence({ verb: "domain_installed" }), "Domain installed")
  assert.equal(eventSentence({ verb: "inbox_applied", record: "T-3" }), "Filed T-3 from the inbox")
  assert.equal(eventSentence({ sentence: "inbox_applied T-3" }), "Filed T-3 from the inbox")
  assert.equal(eventSentence({ sentence: "server ready · runner on" }), "Board server ready, runner on")
  assert.equal(eventSentence({ verb: "custom_type" }), "Custom type")
  assert.equal(eventSentence({ sentence: "filed T-1" }), "filed T-1")
  assert.doesNotMatch(eventSentence({ verb: "runner_tool" }), /_/)
})

test("consecutive identical sentences fold and the home timeline hides tool rows", () => {
  const folded = foldSentences(["Agent used a tool", "Agent used a tool", "Agent used a tool", "Domain installed", "Domain installed"])
  assert.deepEqual(folded, [
    { text: "Agent used a tool", count: 3 },
    { text: "Domain installed", count: 2 },
  ])
  const lines = activityLines([
    { verb: "runner_tool", sentence: "runner_tool" },
    { verb: "runner_tool", sentence: "runner_tool" },
    { verb: "runner_stopped", sentence: "Runner done · claim_none" },
    { verb: "domain_installed", sentence: "domain_installed" },
    { verb: "inbox_applied", sentence: "inbox_applied T-3", record: "T-3" },
  ], { hideTools: true })
  assert.deepEqual(lines, [
    "Filed T-3 from the inbox",
    "Domain installed",
    "Session ended: nothing to claim",
  ])
  const tools = activityLines([
    { verb: "runner_tool" },
    { verb: "runner_tool" },
    { verb: "runner_tool" },
    { verb: "runner_tool" },
    { verb: "runner_tool" },
    { verb: "runner_tool" },
    { verb: "runner_tool" },
  ])
  assert.deepEqual(tools, ["Agent used a tool ×7"])
})

test("a guard block on the board is Blocked in Needs you and a queued card stays Waiting", () => {
  const blocked = { id: "T-1", column: "queued", status: "approved", owner_role: "builder", ageSeconds: 30, waitingReason: { kind: "guard", text: "T-1 can't start: needs an approved spec" } }
  const queued = { id: "T-2", column: "queued", owner_role: "builder", ageSeconds: 30, waitingReason: { kind: "no_runner", text: "No runner is on." } }
  assert.equal(placeColumn(blocked), "needs_you")
  assert.equal(placeColumn(queued), "ready")
  assert.equal(pillKind(blocked), "blocked")
  assert.equal(pillKind(queued), "waiting")
  assert.equal(metaLine(blocked), "T-1 can't start: needs an approved spec")
  assert.equal(metaLine(queued), "No runner is on.")
})
