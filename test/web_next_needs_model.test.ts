import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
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
  metaValue,
  needSection,
  childTime,
  offsetLabel,
  decisionTag,
  drawerFace,
  drawerFooterActions,
  drawerMeta,
  runningCopy,
  elapsedClock,
  eventLabel,
  groupEvents,
  linkedRows,
  reviewCopy,
  humanDuration,
  historyLayout,
  hitRecordId,
  readOnlyCommands,
  searchHits,
  sessionBlocks,
  whyText,
} from "../src/web/app/model.ts"
import { activityIconName } from "../src/web/app/activity-icon.ts"

const seen = { phase: "awaiting_approval", step: "human.approve", pendingHash: "ab" }

test("two blockers keep their own since", () => {
  const now = Date.parse("2026-12-14T12:02:00Z")
  const rows = [
    { kind: "conflict", cause: "Waiting for merge", since: "2026-12-14T12:00:00Z" },
    { kind: "question", cause: "Which port", since: "2026-12-14T10:02:00Z" },
  ]
  const ages = rows.map((row) => blockerAge(row.since, 99999, now))
  assert.deepEqual(ages, ["2 min ago", "2 h ago"])
  assert.notEqual(ages[0], ages[1])
})

test("needs filters keep only kinds that have cards", () => {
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
  const provider = { id: "provider:openai", kind: "runner", title: text, summary: text, decision: text }
  const lines = needSentences(provider)
  assert.equal(lines.filter((line) => line === text).length, 1)
  assert.equal(lines.length, 2)
})

test("draft and ready wait only for a guard", () => {
  const reason = { kind: "runner", text: "No runner is on." }
  assert.equal(drawerFace({ status: "ready", waitingReason: reason }).callout, "")
  assert.equal(drawerFace({ status: "open", column: "queued", waitingReason: reason }).callout, "")
})

test("a card has at most three actions and one filled button", () => {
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
  assert.equal(actions.some((row) => row.id === "d"), false)
  const gate = cardActions({ id: "T-1", gate: true, seen, requeueable: true })
  assert.deepEqual(gate.map((row) => [row.id, row.filled]), [["approve", true], ["reject", false], ["requeue", false]])
  assert.equal(groupTag({ id: "T-1", sameAs: ["T-2"] }), "same cause as T-1")
  assert.equal(groupApplies({ id: "T-1", sameAs: ["T-2"] }), "Applies to T-1 and T-2")
})

test("timeline merges repeats and offsets events", () => {
  const rows = collapseRepeats([
    { seq: 1, t: "2026-01-01T00:00:00.000Z", session: "s", verb: "Read", target: "src/views.ts" },
    { seq: 2, t: "2026-01-01T00:00:01.000Z", session: "s", verb: "Read", target: "src/views.ts" },
    { seq: 3, t: "2026-01-01T00:00:02.000Z", session: "s", verb: "Read", target: "src/views.ts" },
    { seq: 4, t: "2026-01-01T00:00:03.000Z", session: "s", verb: "Edited", target: "src/views.ts" },
  ])
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.count, 3)
  const origin = "2026-01-01T00:00:00.000Z"
  assert.equal(offsetLabel(origin, origin), "+0:00")
  assert.equal(offsetLabel(origin, "2026-01-01T00:00:41.000Z"), "+0:41")
  assert.equal(offsetLabel(origin, "2026-01-01T00:12:01.000Z"), "+12:01")
  assert.equal(childTime("", "2026-01-01T14:02:00.000Z"), "14:02")
  assert.equal(childTime(origin, "2026-01-01T00:00:41.000Z"), "+0:41")
  const blocks = sessionBlocks([
    { seq: 1, t: "2026-01-01T00:00:00.000Z", session: "s", verb: "Claimed", kind: "status" },
    { seq: 2, t: "2026-01-01T00:00:04.000Z", session: "s", verb: "Read", target: "a.ts", kind: "tool", durationMs: 400 },
    { seq: 3, t: "2026-01-01T00:01:00.000Z", session: "s", verb: "Held", kind: "status" },
  ])
  assert.equal(blocks[0]!.open, true)
  assert.equal(blocks[0]!.events.length, 3)
})

test("decision commit chip uses recorded file data", () => {
  assert.deepEqual(commitChip(undefined, true), { tone: "info", text: "Committing…" })
  assert.equal(commitChip(undefined, false), null)
  const ok = commitChip({ state: "committed", commit: "abcdef123456", path: "decisions/D-1-ship.md" }, false)
  assert.equal(ok?.tone, "ok")
  assert.match(ok?.text ?? "", /Committed · abcdef1 · decisions\/D-1-ship\.md/)
  assert.equal(ok?.copy, "decisions/D-1-ship.md")
  assert.equal(commitChip({ state: "failed", reason: "merge in progress" }, false)?.text, "Commit failed · merge in progress")
})

test("missing measures stay n/a and zero stays zero", () => {
  assert.equal(metaValue(undefined), "n/a")
  assert.equal(metaValue(null), "n/a")
  assert.equal(metaValue(0), "0")
  assert.equal(metaValue(3), "3")
})

test("search opens an id and offers to file when nothing matches", () => {
  const cards = [{ id: "T-12", title: "Bound retries" }, { id: "S-2", title: "Spec" }]
  assert.equal(cardIdQuery("#12"), "12")
  assert.equal(cardIdQuery("T-12"), "T-12")
  assert.equal(matchCardId(cards, "12"), "T-12")
  const hit = searchHits("T-12", cards, [], [])
  assert.equal(hit.hits[0]?.id, "T-12")
  assert.equal(hit.create, undefined)
  const miss = searchHits("nope", cards, [{ id: "builder", title: "builder" }], [{ id: "e1", title: "left a handoff" }])
  assert.equal(miss.hits.length, 0)
  assert.equal(miss.create, "Create task “nope”")
  const found = searchHits("handoff", cards, [], [{ id: "e1", title: "left a handoff", group: "events", record: "T-4" }])
  assert.equal(found.hits[0]?.group, "events")
  assert.equal(found.hits[0]?.record, "T-4")
  assert.equal(hitRecordId({ group: "cards", id: "T-12" }), "T-12")
  assert.equal(hitRecordId({ group: "agents", id: "builder", record: "T-9" }), "T-9")
  assert.equal(hitRecordId({ group: "events", id: "e1", record: "T-4" }), "T-4")
  assert.equal(hitRecordId({ group: "agents", id: "builder" }), "")
})

test("history lists milestones newest first with each session nested", () => {
  const layout = historyLayout([
    { ts: "2026-01-01T00:00:00.000Z", milestone: "Claimed", event: "claimed" },
    { ts: "2026-01-01T00:10:00.000Z", milestone: "Held", event: "held", reason: "needs a person" },
  ], [
    { seq: 1, t: "2026-01-01T00:01:00.000Z", session: "s1", verb: "Read", target: "a.ts", kind: "tool" },
    { seq: 2, t: "2026-01-01T00:02:00.000Z", session: "s2", verb: "Edited", target: "b.ts", kind: "tool" },
    { seq: 3, t: "2026-01-01T00:09:00.000Z", session: "s1", verb: "Held", kind: "status" },
  ])
  assert.deepEqual(layout.map((row) => row.label), ["Held", "Claimed"])
  assert.equal(layout[0]!.sessions.length, 0)
  assert.equal(layout[1]!.sessions.length, 2)
  assert.equal(layout[1]!.sessions[0]!.session, "s2")
  assert.deepEqual(layout[1]!.sessions[0]!.events.map((event) => event.verb), ["Edited"])
  assert.equal(layout[1]!.sessions[0]!.open, false)
  assert.equal(layout[1]!.sessions[1]!.session, "s1")
  assert.deepEqual(layout[1]!.sessions[1]!.events.map((event) => event.verb), ["Read", "Held"])
  assert.equal(layout[1]!.sessions[1]!.open, true)
})

test("the stepper counts the stage, not the workflow step", () => {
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
  assert.equal(blocked.stepTotal, 4)
  assert.equal(drawerFace({ phase: "awaiting_approval", column: "needs_you", status: "open", step: "3/8" }).stepN, 3)
  assert.equal(drawerFace({ phase: "done", status: "done", step: "done" }).stepN, 4)
  assert.equal(drawerFace({ phase: "queued", column: "queued", status: "open", step: "1/1" }).stepN, 0)
})

test("timeline labels stay plain for every server status and verb", () => {
  const phases = ["queued", "leased", "awaiting_approval", "done", "held", "failed", "cancelled"]
  const verbs = ["Advanced", "Claimed", "Submitted", "Verified", "Started", "Stopped", "filed", "claimed", "released", "lease_expired", "lease_released", "submitted", "advanced", "held", "approved", "requeued", "cancelled", "rejected", "decided", "failed", "approval_requested", "accepted"]
  const labels = [
    eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Advanced" }),
    eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Status: leased -> held" }),
    eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Status: leased -> awaiting_approval" }),
    eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "held" }),
  ]
  assert.equal(labels[0], "Moved to the next step")
  assert.equal(labels[1], "Session ended, card held")
  assert.equal(labels[2], "Sent for your approval")
  assert.equal(labels[3], "Moved to Needs you")
  for (const from of phases) {
    for (const to of phases) {
      if (from === to) continue
      labels.push(eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: `Status: ${from} -> ${to}` }))
    }
  }
  for (const verb of verbs) labels.push(eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb }))
  const filed = groupEvents([{ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "filed", kind: "history", role: "owner", via: "cli" }])
  labels.push(filed[0]!.label)
  assert.equal(filed[0]!.label, "Filed by You (cli)")
  for (const label of labels) {
    assert.equal(label.includes("->"), false, label)
    assert.equal(label.includes("_"), false, label)
    assert.equal(/^[a-z][a-z0-9]*$/.test(label), false, label)
  }
})

test("linked rows carry relation, title and state when the record is known", () => {
  const rows = linkedRows({
    kind: "task",
    cites: ["S-1"],
    links: [{ type: "blocks", target: "T-5" }],
    neighbors: [
      { id: "S-1", title: "Add shout", status: "approved", phase: "done", column: "done" },
      { id: "T-5", title: "Filter chips", status: "open", phase: "queued", column: "queued" },
    ],
  })
  assert.deepEqual(rows.map((row) => row.relation), ["Spec", "Blocks"])
  assert.equal(rows[0]!.title, "Add shout")
  assert.equal(rows[0]!.state, "Done")
  assert.equal(rows[1]!.title, "Filter chips")
  assert.equal(rows[1]!.state, "Draft")
  const bare = linkedRows({ cites: ["S-9"] })
  assert.equal(bare[0]!.title, undefined)
  assert.equal(bare[0]!.state, undefined)
})

test("linked rows drop the open card, including a spec that cites itself", () => {
  const spec = linkedRows({
    id: "S-2",
    kind: "spec",
    links: [{ type: "part_of", target: "E-4" }, { type: "related_to", target: "S-2" }],
    neighbors: [{ id: "E-4", title: "Board filtering", status: "open", phase: "queued", column: "queued" }],
  })
  assert.deepEqual(spec.map((row) => row.id), ["E-4"])
  const task = linkedRows({ id: "T-1", kind: "task", cites: ["T-1", "S-1"] })
  assert.deepEqual(task.map((row) => row.id), ["S-1"])
  assert.equal(task[0]!.relation, "Spec")
})

test("review callout is a title and one sentence", () => {
  const flow = [
    { step: "planner.draft_spec" },
    { step: "reviewer.critique" },
    { gate: "human.approve" },
    { step: "planner.split_tasks" },
  ]
  const approved = reviewCopy({ lastVerdict: { verdict: "accept", role: "reviewer" }, step: "3/4", flow })
  assert.equal(approved.title, "Your approval is needed")
  assert.equal(approved.sentence, "Reviewer approved. Approve to split it into tasks.")
  const minor = reviewCopy({
    lastVerdict: { verdict: "accept", role: "reviewer", reason: "rename the test file" },
    evidence: { verdict: { result: "approved", minors: 1 } },
    step: "3/4",
    flow,
  })
  assert.equal(minor.title, "Your approval is needed")
  assert.equal(minor.sentence, "Reviewer approved with 1 minor: rename the test file. Approve to split it into tasks.")
  const waiting = reviewCopy({ step: "3/4", flow })
  assert.equal(waiting.title, "Your approval is needed")
  assert.equal(waiting.sentence, "Waiting for your approval.")
})

test("timeline groups are newest first by time then sequence", () => {
  const at = "2026-01-01T12:00:00.000Z"
  const session = (n: number, seq: number, t: string) => ({
    seq, t, verb: "Read", kind: "tool", session: `s${n}`, role: "builder", target: "src/views.ts",
  })
  const ordered = groupEvents([1, 2, 3, 4, 5, 6].map((n) => session(n, n, `2026-01-01T1${n}:00:00.000Z`)))
  assert.deepEqual(ordered.map((group) => group.label), [
    "builder · session 6",
    "builder · session 5",
    "builder · session 4",
    "builder · session 3",
    "builder · session 2",
    "builder · session 1",
  ])
  const tied = groupEvents([
    session(9, 1, at),
    session(10, 2, at),
    { seq: 4, t: at, verb: "filed", kind: "history", role: "owner" },
    { seq: 3, t: at, verb: "blocked", kind: "history", reason: "no approved spec" },
  ])
  assert.deepEqual(tied.map((group) => group.label), [
    "Filed by You",
    "Guard check: no approved spec",
    "builder · session 2",
    "builder · session 1",
  ])
})

test("drawer footer uses short review labels and keeps the long text", () => {
  const actions = drawerFooterActions({
    phase: "awaiting_approval",
    column: "needs_you",
    gate: true,
    options: [
      { id: "approve", label: "Approve S-3 as drafted", recommended: true },
      { id: "reject", label: "Reject the row", needs_note: true },
      { id: "revise", label: "Send back to planner with a note", needs_note: true },
    ],
  })
  assert.deepEqual(actions.map((row) => [row.id, row.label, row.filled, row.detail]), [
    ["approve", "Approve", true, "Approve S-3 as drafted"],
    ["reject", "Reject", false, "Reject the row"],
    ["revise", "Send back", false, "Send back to planner with a note"],
  ])
  assert.equal(actions.length, 3)
  const two = drawerFooterActions({
    gate: true,
    options: [
      { id: "approve", label: "Approve S-3 as drafted", recommended: true },
      { id: "reject", label: "Reject the row", needs_note: true },
    ],
  })
  assert.deepEqual(two.map((row) => row.label), ["Approve", "Reject"])
})

test("tool rows name a missing command and a glob read", () => {
  assert.equal(eventLabel({ seq: 1, t: "2026-01-01T00:00:00.000Z", verb: "Ran", kind: "tool" }), "Ran a command")
  assert.equal(eventLabel({ seq: 2, t: "2026-01-01T00:00:00.000Z", verb: "Ran", kind: "tool", count: 2 }), "Ran a command ×2")
  assert.equal(eventLabel({ seq: 3, t: "2026-01-01T00:00:00.000Z", verb: "Read", kind: "tool", target: "**/*.{js,ts,mjs,cjs,json,md}" }), "Searched files")
  assert.equal(eventLabel({ seq: 4, t: "2026-01-01T00:00:00.000Z", verb: "Read", kind: "tool", target: "**/*.ts", count: 2 }), "Searched files ×2")
  assert.equal(eventLabel({ seq: 5, t: "2026-01-01T00:00:00.000Z", verb: "Ran", kind: "tool", target: "npm test", durationMs: 14_200 }), "Ran npm test · 14 s")
})

test("a blocked cause starts with a capital", () => {
  const copy = blockCopy({
    id: "T-1",
    waitingReason: { kind: "guard", text: "T-1 can't start: needs an approved spec (cite S-1, or file it as a spec)" },
  })
  assert.equal(copy.detail, "Cite S-1, or file it as a spec")
})

test("acceptance count is omitted until an item is met or failed", () => {
  assert.equal(acceptanceLine([{ state: "todo" }, { state: "pending" }, {}, { state: "todo" }]), "")
  assert.equal(acceptanceLine([{ state: "pass" }, { state: "todo" }, { state: "todo" }, { state: "todo" }]), "1 of 4 met")
  assert.equal(acceptanceLine([{ state: "fail" }, { state: "todo" }]), "0 of 2 met")
})

test("a done callout titles a merge and keeps tests and the commit on the next line", () => {
  const merged = doneCopy({
    branch: { name: "board/T-3", base: "main", merged: true, head: "a1b2c3d4" },
    evidence: { tests: { passed: 4, total: 4 } },
    last: { commit: "e0f1344abc" },
  })
  assert.equal(merged.title, "Merged into main")
  assert.equal(merged.line, "Branch board/T-3 merged · 4/4 tests passed · e0f1344")
  const plain = doneCopy({ evidence: { tests: { passed: 4, total: 4 } }, last: { commit: "e0f1344" } })
  assert.equal(plain.title, "Done")
  assert.equal(plain.line, "4/4 tests passed · e0f1344")
})

test("the drawer footer stays one row and a blocked action is a 36 px button", () => {
  const css = readFileSync(new URL("../src/web/app/styles/work.css", import.meta.url), "utf8")
  assert.match(css, /\.drawer-foot \.actions \{[^}]*flex-wrap:\s*nowrap/)
  assert.match(css, /\.callout \.btn \{[^}]*min-height:\s*36px/)
  assert.match(css, /\.callout \.btn-ghost \{[^}]*border-color:\s*var\(--border-strong\)/)
})

test("drawer footer buttons follow the card state", () => {
  const seen = { phase: "awaiting_approval", step: "review", pendingHash: "h" }
  assert.deepEqual(drawerFooterActions({ gate: true, seen, requeueable: true }).map((row) => [row.id, row.filled]), [["approve", true], ["reject", false]])
  assert.deepEqual(drawerFooterActions({ requeueable: true, phase: "held", status: "open", column: "held" }).map((row) => [row.id, row.filled]), [["requeue", false]])
  assert.deepEqual(drawerFooterActions({ phase: "leased", column: "in_progress", status: "open", requeueable: true }), [])
  assert.deepEqual(drawerFooterActions({ phase: "done", status: "done", requeueable: true }).map((row) => row.id), ["requeue"])
  assert.equal(drawerFooterActions({ phase: "done", status: "done" }).length, 0)
})

test("eventLabel and groupEvents name sessions, guards, verdicts and handoffs", () => {
  const rows: [Parameters<typeof eventLabel>[0], string][] = [
    [{ seq: 1, t: "2026-01-01T14:02:00.000Z", verb: "Ran", target: "npm test", durationMs: 14_200, kind: "tool" }, "Ran npm test · 14 s"],
    [{ seq: 2, t: "2026-01-01T14:00:00.000Z", verb: "Edited", target: "src/views.ts", kind: "tool" }, "Edited src/views.ts"],
    [{ seq: 3, t: "2026-01-01T13:00:00.000Z", verb: "Read", target: "src/views.ts", count: 3, kind: "tool" }, "Read src/views.ts ×3"],
    [{ seq: 4, t: "2026-01-01T12:00:00.000Z", verb: "Verified", target: "S-1", kind: "status", ok: true }, "Guard check passed: cites S-1"],
  ]
  for (const [event, label] of rows) assert.equal(eventLabel(event), label)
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
  assert.equal(groups[0]!.open, false)
  assert.equal(groups[0]!.outcome, "ended")
  assert.equal(groups[0]!.time, "14:02")
  assert.equal(groups[0]!.steps, "1 step")
  assert.equal(groups[1]!.open, false)
  assert.equal(groups[1]!.single, false)
  assert.equal(groups[2]!.open, true)
  assert.equal(groups[2]!.outcome, "failed")
  assert.equal(eventLabel(groups[2]!.events[0]!), "Read src/views.ts ×3")
  assert.equal(groups[3]!.single, true)
  assert.equal(groups[4]!.open, true)
  assert.equal(groups[4]!.outcome, "blocked")
})

test("a normal stop after an accept ends the session collapsed", () => {
  const groups = groupEvents([
    { seq: 1, t: "2026-01-01T17:23:00.000Z", verb: "accepted", kind: "status", session: "s2", role: "reviewer" },
    { seq: 2, t: "2026-01-01T17:24:00.000Z", verb: "Stopped", kind: "runner", session: "s2", role: "reviewer", outcome: "advanced" },
    { seq: 3, t: "2026-01-01T17:24:01.000Z", verb: "Stopped", kind: "runner", session: "s3", role: "reviewer", outcome: "neutral" },
  ])
  const accepted = groups.find((group) => group.key === "session:s2")
  const neutral = groups.find((group) => group.key === "session:s3")
  assert.equal(accepted?.outcome, "ended")
  assert.equal(accepted?.open, false)
  assert.equal(eventLabel(accepted!.events.find((event) => event.verb === "Stopped")!), "Stopped")
  assert.equal(childIconName(accepted!.events.find((event) => event.verb === "Stopped")!), "stop")
  assert.equal(neutral?.outcome, "ended")
  assert.equal(neutral?.open, false)
})

test("a failed runner stop and a lease expiry mark the session failed", () => {
  const groups = groupEvents([
    { seq: 1, t: "2026-01-01T17:24:00.000Z", verb: "Stopped", kind: "runner", session: "s1", role: "reviewer", outcome: "failed" },
    { seq: 2, t: "2026-01-01T17:25:00.000Z", verb: "Stopped", kind: "runner", session: "s2", role: "builder", reason: "lease_expired", outcome: "neutral" },
    { seq: 3, t: "2026-01-01T17:26:00.000Z", verb: "failed", kind: "history", session: "s3", role: "builder" },
  ])
  assert.equal(groups.find((group) => group.key === "session:s1")?.outcome, "failed")
  assert.equal(groups.find((group) => group.key === "session:s1")?.open, true)
  assert.equal(groups.find((group) => group.key === "session:s2")?.outcome, "failed")
  assert.equal(groups.find((group) => group.key === "session:s2")?.open, true)
  assert.equal(groups.find((group) => group.key === "session:s3")?.outcome, "failed")
})

test("a done card with no lease opens no session and marks none running", () => {
  const groups = groupEvents([
    { seq: 1, t: "2026-01-01T10:00:00.000Z", verb: "Read", kind: "tool", session: "s1", role: "builder", target: "a.ts" },
    { seq: 2, t: "2026-01-01T11:00:00.000Z", verb: "Ran", kind: "tool", session: "s2", role: "builder", target: "npm test" },
  ], null, Date.parse("2026-01-02T00:00:00.000Z"))
  assert.equal(groups.some((group) => group.outcome === "running"), false)
  assert.equal(groups.some((group) => group.open), false)
  assert.deepEqual(groups.map((group) => group.outcome), ["ended", "ended"])
})

test("a running card opens only the leased session as running", () => {
  const now = Date.parse("2026-01-01T12:00:00.000Z")
  const groups = groupEvents([
    { seq: 1, t: "2026-01-01T10:00:00.000Z", verb: "Read", kind: "tool", session: "s1", role: "builder", target: "a.ts" },
    { seq: 2, t: "2026-01-01T11:00:00.000Z", verb: "Ran", kind: "tool", session: "s2", role: "builder", target: "npm test" },
  ], { role: "builder", session: "s1", expiresAt: "2026-01-01T13:00:00.000Z" }, now)
  const leased = groups.find((group) => group.key === "session:s1")
  const other = groups.find((group) => group.key === "session:s2")
  assert.equal(leased?.open, true)
  assert.equal(leased?.outcome, "running")
  assert.equal(other?.open, false)
  assert.equal(other?.outcome, "ended")
  const expired = groupEvents([
    { seq: 1, t: "2026-01-01T10:00:00.000Z", verb: "Read", kind: "tool", session: "s1", role: "builder", target: "a.ts" },
  ], { role: "builder", session: "s1", expiresAt: "2026-01-01T09:00:00.000Z" }, now)
  assert.equal(expired[0]!.outcome, "ended")
  assert.equal(expired[0]!.open, false)
})

test("history event icons follow the activity verb map", () => {
  assert.equal(activityIconName("Read"), "activity")
  assert.equal(activityIconName("failed"), "alert")
  assert.equal(activityIconName("hold"), "stop")
  assert.equal(activityIconName("approved"), "check")
  assert.equal(activityIconName("merge"), "branch")
  assert.equal(activityIconName("Started"), "play")
})

test("humanDuration is one short unit", () => {
  assert.equal(humanDuration(45_000), "45 s")
  assert.equal(humanDuration(48_708_000), "13 h")
  assert.equal(humanDuration(720_000), "12 min")
  assert.equal(humanDuration(172_800_000), "2 days")
  assert.equal(humanDuration(86_400_000), "1 day")
  assert.equal(humanDuration(Number.NaN), "")
})

test("elapsed time is a short human span", () => {
  const cases: [unknown, string][] = [
    [12, "12 s"],
    [45 * 60, "45 min"],
    [60 * 60 + 20 * 60, "1 h 20 min"],
    [10 * 60 * 60, "10 h"],
    [10 * 60 * 60 + 20 * 60, "10 h 20 min"],
    [13 * 60 * 60 + 31 * 60, "13 h"],
    [2 * 24 * 60 * 60 + 3 * 60 * 60, "2 d 3 h"],
    [2 * 24 * 60 * 60, "2 d"],
    [undefined, ""],
  ]
  for (const [seconds, label] of cases) assert.equal(elapsedClock(seconds), label, String(seconds))
  assert.equal(elapsedClock(811 * 60 + 48).includes("m"), false)
})

test("drawer meta drops missing values and the empty line", () => {
  assert.equal(drawerMeta([
    { value: undefined, label: "criteria" },
    { value: 2, label: "files" },
    { value: undefined, label: "tokens" },
    { value: "", label: "cost" },
    { value: "board/t" },
  ]), "2 files · board/t")
  assert.equal(drawerMeta([{ value: undefined, label: "criteria" }, { value: null, label: "tokens" }]), "")
  assert.equal(drawerMeta([{ value: 0, label: "criteria" }, { value: 0, label: "files" }, { value: "board/t" }]), "board/t")
})

test("a coding-task header counts the lifecycle stage, not the workflow fraction", () => {
  const running = drawerFace({
    kind: "task",
    workflow: "coding-task",
    status: "running",
    phase: "leased",
    column: "in_progress",
    step: "1/2",
  })
  assert.equal(running.stage, "Running")
  assert.equal(running.stepN, 2)
  assert.equal(running.stepTotal, 4)
  assert.equal(`Step ${running.stepN} of ${running.stepTotal}: ${running.stage}`, "Step 2 of 4: Running")
  assert.equal(runningCopy({ step: "1/2", status: "running", phase: "leased" }, []).work, "Working: step 1 of 2")
  const blocked = drawerFace({
    kind: "task",
    workflow: "coding-task",
    status: "open",
    column: "queued",
    step: "1/2",
    waitingReason: { kind: "guard", text: "needs an approved spec" },
  })
  assert.equal(blocked.badge, "Blocked")
  assert.equal(blocked.stage, "Ready")
  assert.equal(blocked.stepN, 1)
  assert.equal(blocked.stepTotal, 4)
  const waiting = drawerFace({
    status: "ready",
    step: "1/2",
    waitingReason: { kind: "guard", text: "waiting" },
  })
  assert.equal(waiting.stage, "Ready")
  assert.equal(waiting.stepN, 1)
  assert.equal(waiting.stepTotal, 4)
})

test("a read-only card shows the CLI command instead of a live write", () => {
  assert.deepEqual(readOnlyCommands({ commands: ["/approve T-1", "openboard approve T-1"] }), ["/approve T-1", "openboard approve T-1"])
  assert.deepEqual(readOnlyCommands({ reply: "openboard reject T-1 --note \"…\"" }), ["openboard reject T-1 --note \"…\""])
  assert.deepEqual(readOnlyCommands({ id: "T-1" }), [])
})

test("a decision card prefers domainTag and falls back to domain", () => {
  assert.equal(decisionTag({ kind: "decision", domainTag: "engineering", domain: "product" }), "engineering")
  assert.equal(decisionTag({ kind: "decision", domainTag: null, domain: "product" }), "product")
  assert.equal(decisionTag({ kind: "task", domainTag: "engineering", domain: "product" }), "")
})

test("write payloads match the inbox actions", () => {
  assert.deepEqual(decidePayload("approve", "T-1", seen), { action: "approve", id: "T-1", seen })
  assert.deepEqual(decidePayload("reject", "T-1", seen, "fix it"), { action: "reject", id: "T-1", seen, note: "fix it" })
  assert.deepEqual(filePayload({ kind: "task", title: "Bound", body: "why", domain: "engineering", parent: "S-1" }), {
    action: "file", kind: "task", title: "Bound", body: "why", domain: "engineering", parent: "S-1",
  })
})
