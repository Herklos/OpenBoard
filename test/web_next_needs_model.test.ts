import assert from "node:assert/strict"
import { test } from "node:test"
import { childIconName } from "../src/web/app/activity-icon.ts"
import {
  acceptanceLine,
  blockCopy,
  blockerAge,
  cardActions,
  doneCopy,
  cardIdQuery,
  cardTitle,
  needSentences,
  commitChip,
  collapseRepeats,
  decidePayload,
  filePayload,
  groupApplies,
  groupTag,
  kindFilters,
  matchCardId,
  needSection,
  offsetLabel,
  decisionTag,
  drawerFace,
  drawerFooterActions,
  drawerMeta,
  runningCopy,
  eventLabel,
  groupEvents,
  reviewCopy,
  historyLayout,
  hitRecordId,
  readOnlyCommands,
  searchHits,
  sessionBlocks,
  whyText,
} from "../src/web/app/model.ts"
import { activityIconName } from "../src/web/app/activity-icon.ts"

const seen = { phase: "awaiting_approval", step: "human.approve", pendingHash: "ab" }

test("needs sections, filters, titles and search", () => {
  const now = Date.parse("2026-12-14T12:02:00Z")
  assert.deepEqual(
    [
      { kind: "conflict", since: "2026-12-14T12:00:00Z" },
      { kind: "question", since: "2026-12-14T10:02:00Z" },
    ].map((row) => blockerAge(row.since, 99999, now)),
    ["2 min ago", "2 h ago"],
  )
  const items = [
    { id: "T-1", gate: true, seen, decision: "approve or reject" },
    { id: "T-2", requeueable: true, decision: "held" },
    { id: "provider:openai", kind: "runner", title: "provider:openai", decision: "openai: add a key" },
  ]
  assert.equal(needSection(items[0]!), "approval")
  assert.equal(needSection(items[1]!), "blocked")
  assert.equal(needSection(items[2]!), "question")
  assert.deepEqual(kindFilters(items).map((row) => row.id), ["all", "approval", "blocked", "question"])
  assert.deepEqual(kindFilters(items.slice(0, 1)).map((row) => row.id), ["approval"])
  assert.equal(cardTitle(items[2]!), "OpenAI requests are failing")
  assert.equal(whyText(items[0]!), "approve or reject")
  assert.equal(whyText({ waitingReason: { text: "Waiting on T-9" }, decision: "other" }), "Waiting on T-9")
  const text = "openai: credentials present; last failure quota at 12:00 (roles reviewer); wait and retry"
  const lines = needSentences({ id: "provider:openai", kind: "runner", title: text, summary: text, decision: text })
  assert.equal(lines.filter((line) => line === text).length, 1)
  assert.equal(lines.length, 2)

  const cards = [{ id: "T-12", title: "Bound retries" }, { id: "S-2", title: "Spec" }]
  assert.equal(cardIdQuery("#12"), "12")
  assert.equal(matchCardId(cards, "12"), "T-12")
  assert.equal(searchHits("T-12", cards, [], []).hits[0]?.id, "T-12")
  assert.equal(searchHits("nope", cards, [{ id: "builder", title: "builder" }], [{ id: "e1", title: "left a handoff" }]).create, "Create task “nope”")
  assert.equal(hitRecordId({ group: "events", id: "e1", record: "T-4" }), "T-4")
  assert.equal(hitRecordId({ group: "agents", id: "builder" }), "")
})

test("card actions, drawer face, footer and write payloads", () => {
  const reason = { kind: "runner", text: "No runner is on." }
  assert.equal(drawerFace({ status: "ready", waitingReason: reason }).callout, "")
  assert.equal(drawerFace({ status: "open", column: "queued", waitingReason: reason }).callout, "")

  const actions = cardActions({
    id: "D-1",
    options: [
      { id: "a", label: "Ship" },
      { id: "b", label: "Wait", recommended: true },
      { id: "c", label: "Drop", needs_note: true },
      { id: "d", label: "Extra" },
    ],
  })
  assert.equal(actions.length, 3)
  assert.deepEqual(actions.map((row) => row.filled), [false, true, false])
  const gate = cardActions({ id: "T-1", gate: true, seen, requeueable: true })
  assert.deepEqual(gate.map((row) => [row.id, row.filled]), [["approve", true], ["reject", false], ["requeue", false]])
  assert.equal(groupTag({ id: "T-1", sameAs: ["T-2"] }), "same cause as T-1")
  assert.equal(groupApplies({ id: "T-1", sameAs: ["T-2"] }), "Applies to T-1 and T-2")

  const running = drawerFace({ phase: "leased", column: "in_progress", status: "open", step: "1/2" })
  assert.equal(running.stage, "Running")
  assert.equal(running.stepN, 2)
  assert.equal(running.stepTotal, 4)
  const blocked = drawerFace({
    phase: "queued", column: "queued", status: "open", step: "1/2",
    waitingReason: { kind: "guard", text: "needs an approved spec" },
  })
  assert.equal(blocked.stage, "Ready")
  assert.equal(blocked.stepN, 1)
  assert.equal(drawerFace({ phase: "awaiting_approval", column: "needs_you", status: "open", step: "3/8" }).stepN, 3)
  assert.equal(drawerFace({ phase: "done", status: "done", step: "done" }).stepN, 4)

  const coding = drawerFace({
    kind: "task", workflow: "coding-task", status: "running", phase: "leased", column: "in_progress", step: "1/2",
  })
  assert.equal(coding.stage, "Running")
  assert.equal(coding.stepN, 2)
  assert.equal(coding.stepTotal, 4)
  assert.equal(runningCopy({ step: "1/2", status: "running", phase: "leased" }, []).work, "Working: step 1 of 2")
  assert.equal(drawerFace({
    kind: "task", workflow: "coding-task", status: "open", column: "queued", step: "1/2",
    waitingReason: { kind: "guard", text: "needs an approved spec" },
  }).badge, "Blocked")

  const footer = drawerFooterActions({
    phase: "awaiting_approval", column: "needs_you", gate: true,
    options: [
      { id: "approve", label: "Approve S-3 as drafted", recommended: true },
      { id: "reject", label: "Reject the row", needs_note: true },
      { id: "revise", label: "Send back to planner with a note", needs_note: true },
    ],
  })
  assert.deepEqual(footer.map((row) => [row.id, row.label, row.filled, row.detail]), [
    ["approve", "Approve", true, "Approve S-3 as drafted"],
    ["reject", "Reject", false, "Reject the row"],
    ["revise", "Send back", false, "Send back to planner with a note"],
  ])
  assert.deepEqual(drawerFooterActions({ gate: true, seen, requeueable: true }).map((row) => [row.id, row.filled]), [["approve", true], ["reject", false]])
  assert.deepEqual(drawerFooterActions({ requeueable: true, phase: "held", status: "open", column: "held" }).map((row) => [row.id, row.filled]), [["requeue", false]])
  assert.deepEqual(drawerFooterActions({ phase: "leased", column: "in_progress", status: "open", requeueable: true }), [])
  assert.deepEqual(drawerFooterActions({ phase: "done", status: "done", requeueable: true }).map((row) => row.id), ["requeue"])

  assert.deepEqual(decidePayload("approve", "T-1", seen), { action: "approve", id: "T-1", seen })
  assert.deepEqual(decidePayload("reject", "T-1", seen, "fix it"), { action: "reject", id: "T-1", seen, note: "fix it" })
  assert.deepEqual(filePayload({ kind: "task", title: "Bound", body: "why", domain: "engineering", parent: "S-1" }), {
    action: "file", kind: "task", title: "Bound", body: "why", domain: "engineering", parent: "S-1",
  })
  assert.deepEqual(readOnlyCommands({ commands: ["/approve T-1", "openboard approve T-1"] }), ["/approve T-1", "openboard approve T-1"])
  assert.deepEqual(readOnlyCommands({ id: "T-1" }), [])
  assert.equal(decisionTag({ kind: "decision", domainTag: "engineering", domain: "product" }), "engineering")
  assert.equal(decisionTag({ kind: "task", domainTag: "engineering", domain: "product" }), "")
  assert.equal(drawerMeta([
    { value: undefined, label: "criteria" },
    { value: 2, label: "files" },
    { value: "", label: "cost" },
    { value: "board/t" },
  ]), "2 files · board/t")
})

test("timeline grouping, labels and session outcomes", () => {
  const rows = collapseRepeats([
    { seq: 1, t: "2026-01-01T00:00:00.000Z", session: "s", verb: "Read", target: "src/views.ts" },
    { seq: 2, t: "2026-01-01T00:00:01.000Z", session: "s", verb: "Read", target: "src/views.ts" },
    { seq: 3, t: "2026-01-01T00:00:02.000Z", session: "s", verb: "Read", target: "src/views.ts" },
    { seq: 4, t: "2026-01-01T00:00:03.000Z", session: "s", verb: "Edited", target: "src/views.ts" },
  ])
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.count, 3)
  const origin = "2026-01-01T00:00:00.000Z"
  assert.equal(offsetLabel(origin, "2026-01-01T00:00:41.000Z"), "+0:41")
  assert.equal(sessionBlocks([
    { seq: 1, t: "2026-01-01T00:00:00.000Z", session: "s", verb: "Claimed", kind: "status" },
    { seq: 2, t: "2026-01-01T00:00:04.000Z", session: "s", verb: "Read", target: "a.ts", kind: "tool", durationMs: 400 },
    { seq: 3, t: "2026-01-01T00:01:00.000Z", session: "s", verb: "Held", kind: "status" },
  ])[0]!.open, true)

  const layout = historyLayout([
    { ts: "2026-01-01T00:00:00.000Z", milestone: "Claimed", event: "claimed" },
    { ts: "2026-01-01T00:10:00.000Z", milestone: "Held", event: "held", reason: "needs a person" },
  ], [
    { seq: 1, t: "2026-01-01T00:01:00.000Z", session: "s1", verb: "Read", target: "a.ts", kind: "tool" },
    { seq: 2, t: "2026-01-01T00:02:00.000Z", session: "s2", verb: "Edited", target: "b.ts", kind: "tool" },
    { seq: 3, t: "2026-01-01T00:09:00.000Z", session: "s1", verb: "Held", kind: "status" },
  ])
  assert.deepEqual(layout.map((row) => row.label), ["Held", "Claimed"])
  assert.equal(layout[1]!.sessions.length, 2)
  assert.equal(layout[1]!.sessions[1]!.open, true)

  assert.equal(eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Advanced" }), "Moved to the next step")
  assert.equal(eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Status: leased -> held" }), "Session ended, card held")
  assert.equal(eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Status: leased -> awaiting_approval" }), "Sent for your approval")
  assert.equal(eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Ran", kind: "tool", target: "npm test", durationMs: 14_200 }), "Ran npm test · 14 s")
  assert.equal(eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Read", kind: "tool", target: "**/*.{js,ts}" }), "Searched files")
  for (const label of [
    eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "held" }),
    eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Status: queued -> done" }),
    groupEvents([{ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "filed", kind: "history", role: "owner", via: "cli" }])[0]!.label,
  ]) {
    assert.equal(label.includes("->"), false, label)
    assert.equal(label.includes("_"), false, label)
  }

  const groups = groupEvents([
    { seq: 1, t: "2026-01-01T00:51:00.000Z", verb: "blocked", kind: "history", reason: "no approved spec" },
    { seq: 2, t: "2026-01-01T11:52:00.000Z", verb: "filed", kind: "history", role: "owner" },
    { seq: 3, t: "2026-01-01T13:10:00.000Z", verb: "Stopped", kind: "runner", session: "s2", role: "builder", reason: "step limit" },
    { seq: 4, t: "2026-01-01T13:11:00.000Z", verb: "Read", kind: "tool", session: "s2", role: "builder", target: "src/views.ts" },
    { seq: 5, t: "2026-01-01T13:12:00.000Z", verb: "Read", kind: "tool", session: "s2", role: "builder", target: "src/views.ts" },
    { seq: 6, t: "2026-01-01T13:13:00.000Z", verb: "Read", kind: "tool", session: "s2", role: "builder", target: "src/views.ts" },
    { seq: 7, t: "2026-01-01T13:41:00.000Z", verb: "Advanced", kind: "handoff", target: "s2" },
    { seq: 8, t: "2026-01-01T14:02:00.000Z", verb: "Ran", kind: "tool", session: "s3", role: "builder", target: "npm test", durationMs: 14_200 },
  ])
  assert.deepEqual(groups.map((group) => group.label), [
    "builder · session 2",
    "Handoff from session 1",
    "builder · session 1",
    "Filed by You",
    "Guard check: no approved spec",
  ])
  assert.equal(groups[0]!.outcome, "ended")
  assert.equal(groups[2]!.outcome, "failed")
  assert.equal(groups[2]!.open, true)
  assert.equal(eventLabel(groups[2]!.events[0]!), "Read src/views.ts ×3")

  const accept = groupEvents([
    { seq: 1, t: "2026-01-01T17:23:00.000Z", verb: "accepted", kind: "status", session: "s2", role: "reviewer" },
    { seq: 2, t: "2026-01-01T17:24:00.000Z", verb: "Stopped", kind: "runner", session: "s2", role: "reviewer", outcome: "advanced" },
  ])
  assert.equal(accept.find((group) => group.key === "session:s2")?.outcome, "ended")
  assert.equal(accept.find((group) => group.key === "session:s2")?.open, false)
  assert.equal(childIconName(accept[0]!.events.find((event) => event.verb === "Stopped")!), "stop")

  const failed = groupEvents([
    { seq: 1, t: "2026-01-01T17:24:00.000Z", verb: "Stopped", kind: "runner", session: "s1", role: "reviewer", outcome: "failed" },
    { seq: 2, t: "2026-01-01T17:25:00.000Z", verb: "Stopped", kind: "runner", session: "s2", role: "builder", reason: "lease_expired", outcome: "neutral" },
  ])
  assert.equal(failed.find((group) => group.key === "session:s1")?.outcome, "failed")
  assert.equal(failed.find((group) => group.key === "session:s2")?.outcome, "failed")

  const now = Date.parse("2026-01-01T12:00:00.000Z")
  const done = groupEvents([
    { seq: 1, t: "2026-01-01T10:00:00.000Z", verb: "Read", kind: "tool", session: "s1", role: "builder", target: "a.ts" },
  ], null, Date.parse("2026-01-02T00:00:00.000Z"))
  assert.equal(done.some((group) => group.outcome === "running"), false)
  const running = groupEvents([
    { seq: 1, t: "2026-01-01T10:00:00.000Z", verb: "Read", kind: "tool", session: "s1", role: "builder", target: "a.ts" },
    { seq: 2, t: "2026-01-01T11:00:00.000Z", verb: "Ran", kind: "tool", session: "s2", role: "builder", target: "npm test" },
  ], { role: "builder", session: "s1", expiresAt: "2026-01-01T13:00:00.000Z" }, now)
  assert.equal(running.find((group) => group.key === "session:s1")?.outcome, "running")
  assert.equal(running.find((group) => group.key === "session:s2")?.outcome, "ended")
  const expired = groupEvents([
    { seq: 1, t: "2026-01-01T10:00:00.000Z", verb: "Read", kind: "tool", session: "s1", role: "builder", target: "a.ts" },
  ], { role: "builder", session: "s1", expiresAt: "2026-01-01T09:00:00.000Z" }, now)
  assert.equal(expired[0]!.outcome, "ended")

  assert.equal(activityIconName("failed"), "alert")
  assert.equal(activityIconName("approved"), "check")
})

test("review, done, block and commit copy", () => {
  assert.deepEqual(commitChip(undefined, true), { tone: "info", text: "Committing…" })
  assert.equal(commitChip(undefined, false), null)
  const ok = commitChip({ state: "committed", commit: "abcdef123456", path: "decisions/D-1-ship.md" }, false)
  assert.equal(ok?.tone, "ok")
  assert.match(ok?.text ?? "", /Committed · abcdef1 · decisions\/D-1-ship\.md/)
  assert.equal(commitChip({ state: "failed", reason: "merge in progress" }, false)?.text, "Commit failed · merge in progress")

  const flow = [
    { step: "planner.draft_spec" },
    { step: "reviewer.critique" },
    { gate: "human.approve" },
    { step: "planner.split_tasks" },
  ]
  const approved = reviewCopy({ lastVerdict: { verdict: "accept", role: "reviewer" }, step: "3/4", flow })
  assert.equal(approved.title, "Your approval is needed")
  assert.equal(approved.sentence, "Reviewer approved. Approve to split it into tasks.")
  assert.equal(reviewCopy({ step: "3/4", flow }).sentence, "Waiting for your approval.")

  assert.equal(blockCopy({
    id: "T-1",
    waitingReason: { kind: "guard", text: "T-1 can't start: needs an approved spec (cite S-1, or file it as a spec)" },
  }).detail, "Cite S-1, or file it as a spec")
  assert.equal(acceptanceLine([{ state: "todo" }, { state: "pending" }]), "")
  assert.equal(acceptanceLine([{ state: "pass" }, { state: "todo" }, { state: "todo" }, { state: "todo" }]), "1 of 4 met")
  assert.equal(acceptanceLine([{ state: "fail" }, { state: "todo" }]), "0 of 2 met")

  const merged = doneCopy({
    branch: { name: "board/T-3", base: "main", merged: true, head: "a1b2c3d4" },
    evidence: { tests: { passed: 4, total: 4 } },
    last: { commit: "e0f1344abc" },
  })
  assert.equal(merged.title, "Merged into main")
  assert.equal(merged.line, "Branch board/T-3 merged · 4/4 tests passed · e0f1344")
})
