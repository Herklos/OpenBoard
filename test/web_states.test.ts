import assert from "node:assert/strict"
import { test } from "node:test"
import { STATE_TEXT } from "../src/web/text.ts"
import {
  actionCopy,
  actionState,
  emptyState,
  expiredLink,
  offlineBanner,
  restartStrip,
  showSkeleton,
  statusPill,
  usageBanner,
  viewError,
  SKELETON_AFTER_MS,
} from "../src/web/app/states.ts"

test("a skeleton waits 300 ms and stays hidden once data is ready", () => {
  assert.equal(SKELETON_AFTER_MS, 300)
  assert.equal(showSkeleton(299, false), false)
  assert.equal(showSkeleton(300, false), true)
  assert.equal(showSkeleton(5000, true), false)
})

test("empty Needs me, Board and Activity use the states sheet copy", () => {
  assert.deepEqual(emptyState("needs"), {
    title: "Nothing needs you",
    body: "Agents will ask here when they need a decision.",
  })
  assert.equal(emptyState("board").title, "No cards yet")
  assert.equal(emptyState("board").action, "New spec")
  assert.equal(emptyState("activity").title, "No sessions yet")
  assert.match(emptyState("activity").body, /openboard up/)
})

test("view errors, offline banners, and usage stops stay actionable", () => {
  const error = viewError(500, "/api/views/board")
  assert.equal(error.title, "Could not load the board")
  assert.match(error.body, /500/)
  assert.match(error.body, /\/api\/views\/board/)
  assert.equal(error.action, "Retry")
  assert.equal(offlineBanner(4).title, "Offline")
  assert.match(offlineBanner(4).body, /Reconnecting in 4 s/)
  assert.equal(offlineBanner(4).action, "Retry now")
  assert.match(restartStrip.body, /restarted/i)
  assert.match(expiredLink.title, /expired/i)
  assert.match(expiredLink.command, /openboard web/)
  const row = usageBanner({ key: "cost", used: 5.02, limit: 5 })
  assert.match(row.title, /usage limit/)
  assert.match(row.body, /5\.02/)
  assert.match(row.body, /\$5/)
  assert.match(row.action, /^Resume until /)
  assert.equal(row.action, `Resume until ${row.body.match(/Resumes at ([^.]+)/)?.[1] ?? ""}`)
  assert.match(usageBanner({ key: "tokens", used: undefined, limit: 1000 }).body, /n\/a/)
  assert.doesNotMatch(usageBanner({ key: "tokens" }).body, /\b0\b/)
})

test("queued actions stall when the writer is gone or the wait exceeds 30 s", () => {
  const fresh = { action: "approve", ageMs: 1000, writerAlive: true }
  assert.equal(actionState(fresh, 10_000, 9_000), "queued")
  assert.equal(actionCopy("approve", "queued").label, "Approve queued")
  assert.match(actionCopy("approve", "queued").detail, /board server/)
  assert.equal(actionState({ ...fresh, writerAlive: false }, 10_000, 9_000), "stalled")
  assert.equal(actionState(fresh, 50_000, 0), "stalled")
  assert.equal(actionCopy("approve", "stalled").label, "Stalled")
  assert.match(actionCopy("approve", "stalled").detail, /No board server/)
})

test("every top-bar status is a word, not colour alone", () => {
  const base = { connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0 }
  const running = statusPill({ ...base, running: 2 })
  assert.match(running.text, /Running/)
  assert.match(running.text, /2/)
  assert.equal(running.short, "Running · 2")
  const idle = statusPill(base)
  assert.match(idle.text, /Idle/)
  assert.equal(idle.short, "Idle")
  const waiting = statusPill({ ...base, blocked: 1 })
  assert.equal(waiting.text, "Waiting · 1 blocked")
  assert.equal(waiting.kind, "waiting")
  assert.equal(waiting.short, "1 blocked")
  const stillRunning = statusPill({ ...base, running: 2, blocked: 1 })
  assert.match(stillRunning.text, /Running/)
  const quota = statusPill({ ...base, quota: "openai" })
  assert.equal(quota.text, "Paused · openai quota")
  assert.equal(quota.kind, "waiting")
  const quotaRunning = statusPill({ ...base, running: 1, quota: "openai" })
  assert.match(quotaRunning.text, /Running/)
  const quotaRejected = statusPill({ ...base, rejected: 2, quota: "openai" })
  assert.match(quotaRejected.text, /rejected/)
  const paused = statusPill({ ...base, runnerOn: false })
  assert.match(paused.text, /paused/)
  assert.equal(paused.short, "Paused")
  const usage = statusPill({ ...base, runnerOn: false, usage: true, running: 1 })
  assert.match(usage.text, /usage limit/)
  assert.equal(usage.short, "Usage stop")
  const rejected = statusPill({ ...base, rejected: 2, running: 1 })
  assert.match(rejected.text, /2 rejected/)
  assert.equal(rejected.short, "2 rejected")
  const offline = statusPill({ connected: false, journalLive: false, runnerOn: false, usage: false, rejected: 0, running: 0 })
  assert.match(offline.text, /Offline/)
  assert.match(offline.text, /reconnecting/)
  assert.equal(offline.short, "Offline")
  const journal = statusPill({ ...base, journalLive: false, runnerOn: false })
  assert.equal(journal.text, "No board server")
  assert.equal(journal.kind, "stopped")
  assert.equal(journal.short, "No board server")
  assert.doesNotMatch(journal.text, /Offline/)
  assert.doesNotMatch(journal.text, /Journal stopped/)
  const banner = STATE_TEXT["journal stopped"]
  assert.match(banner.text, /queue/i)
  assert.match(`${banner.text} ${banner.command}`, /openboard up/)
  assert.doesNotMatch(`${banner.text} ${banner.command}`, /Journal stopped/)
  assert.doesNotMatch(banner.command, /openboard status/)
})
