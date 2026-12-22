import assert from "node:assert/strict"
import { test } from "node:test"
import { activityLines, eventSentence, foldSentences } from "../src/web/event-label.ts"
import { journalSentence, withJournalSentences } from "../src/web/feed.ts"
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

test("a quota suspension is a plain role and provider line", () => {
  const message = "ChatGPT usage limit reached. Check ChatGPT Settings -> Usage for details."
  const named = eventSentence({ verb: "runner_suspended", causeKind: "quota", role: "reviewer", provider: "openai", sentence: message })
  assert.equal(named, "Reviewer paused: openai quota")
  assert.doesNotMatch(named, /unknown|ChatGPT|usage limit/)
  const anon = eventSentence({ verb: "runner_suspended", causeKind: "quota", provider: "openai", sentence: `Runner suspended: unknown · ${message}` })
  assert.equal(anon, "Paused: openai quota")
  const fromModel = withJournalSentences(
    [{ ts: "2026-06-02T12:00:00.000Z", verb: "runner_suspended", actor: "Runner", detail: message }],
    [{ ts: "2026-06-02T12:00:00.000Z", type: "runner_suspended", data: { role: "reviewer", cause: { kind: "quota", message } } }],
    { reviewer: "openai/gpt-6.2-sol" },
  )
  assert.equal(fromModel[0]!.sentence, "Reviewer paused: openai quota")
  assert.deepEqual(activityLines(fromModel), ["Reviewer paused: openai quota"])
  const noRole = withJournalSentences(
    [{ ts: "2026-06-02T12:00:00.000Z", verb: "runner_suspended", actor: "Runner", detail: message }],
    [{ ts: "2026-06-02T12:00:00.000Z", type: "runner_suspended", data: { cause: { kind: "quota", message, provider: "openai" } } }],
    {},
  )
  assert.equal(noRole[0]!.sentence, "Paused: openai quota")
  assert.equal(journalSentence({ ts: "2026-06-02T12:00:00.000Z", verb: "runner_suspended", actor: "Runner" }), "Runner suspended: unknown")
  assert.equal(journalSentence({ ts: "2026-06-02T12:00:00.000Z", verb: "runner_suspended", actor: "Runner", detail: "Needs you: pick a model" }), "Needs you: pick a model")
  assert.match(journalSentence({ ts: "2026-06-02T12:00:00.000Z", verb: "runner_suspended", actor: "Runner", detail: "login expired" }), /Runner suspended: unknown · login expired/)
  assert.match(journalSentence({ ts: "2026-06-02T12:00:00.000Z", verb: "runner_usage_stopped", actor: "Runner", detail: "tokens reached 10" }), /usage/)
  assert.equal(eventSentence({ verb: "runner_suspended", causeKind: "auth", role: "reviewer", provider: "openai", reason: "Needs you: login", sentence: "Needs you: login" }), "Needs you: login")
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

test("inbox_refused maps known error codes instead of showing rejected: unknown", () => {
  const fromEvents = withJournalSentences(
    [{ ts: "2026-12-21T22:54:00.000Z", verb: "inbox_refused", actor: "System", detail: "The primary turn failed." }],
    [{ ts: "2026-12-21T22:54:00.000Z", type: "inbox_refused", data: { action: "chat", error: { code: "primary_failed", message: "The primary turn failed." } } }],
    {},
  )
  assert.doesNotMatch(fromEvents[0]!.sentence, /rejected:s*unknown/i)
  assert.match(fromEvents[0]!.sentence, /primary|failed/i)

  const direct = journalSentence({ ts: "2026-12-21T22:54:00.000Z", verb: "inbox_refused", actor: "System", code: "primary_failed", detail: "The primary turn failed." })
  assert.doesNotMatch(direct, /unknown/i)
  assert.match(direct, /primary|failed/i)
})
