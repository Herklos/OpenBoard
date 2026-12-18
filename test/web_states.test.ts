import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { built } from "./helpers.ts"
import { test } from "node:test"
import { commitChip } from "../src/web/app/model.ts"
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

test("a view error names the status and path and offers retry", () => {
  const error = viewError(500, "/api/views/board")
  assert.equal(error.title, "Could not load the board")
  assert.match(error.body, /500/)
  assert.match(error.body, /\/api\/views\/board/)
  assert.equal(error.action, "Retry")
})

test("a failed chunk import reuses ViewError and its Retry copy", () => {
  const src = readFileSync(new URL("../src/web/app/states.tsx", import.meta.url), "utf8")
  assert.match(src, /ViewError/)
  assert.match(src, /onRetry/)
  assert.doesNotMatch(src, /The page script did not arrive/)
  assert.doesNotMatch(src, /["']Reload["']/)
})

test("offline, restart, and expired link copy", () => {
  assert.equal(offlineBanner(4).title, "Offline")
  assert.match(offlineBanner(4).body, /Reconnecting in 4 s/)
  assert.equal(offlineBanner(4).action, "Retry now")
  assert.match(restartStrip.body, /restarted/i)
  assert.match(expiredLink.title, /expired/i)
  assert.match(expiredLink.command, /openboard web/)
})

test("a hard usage stop shows the engine numbers and a resume action", () => {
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
  const running = statusPill({ connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 2 })
  assert.match(running.text, /Running/)
  assert.match(running.text, /2/)
  const idle = statusPill({ connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0 })
  assert.match(idle.text, /Idle/)
  const waiting = statusPill({ connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0, blocked: 1 })
  assert.equal(waiting.text, "Waiting · 1 blocked")
  assert.equal(waiting.kind, "waiting")
  const stillRunning = statusPill({ connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 2, blocked: 1 })
  assert.match(stillRunning.text, /Running/)
  const quota = statusPill({ connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0, quota: "openai" })
  assert.equal(quota.text, "Paused · openai quota")
  assert.equal(quota.kind, "waiting")
  const quotaRunning = statusPill({ connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 1, quota: "openai" })
  assert.match(quotaRunning.text, /Running/)
  const quotaRejected = statusPill({ connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 2, running: 0, quota: "openai" })
  assert.match(quotaRejected.text, /rejected/)
  const paused = statusPill({ connected: true, journalLive: true, runnerOn: false, usage: false, rejected: 0, running: 0 })
  assert.match(paused.text, /paused/)
  const usage = statusPill({ connected: true, journalLive: true, runnerOn: false, usage: true, rejected: 0, running: 1 })
  assert.match(usage.text, /usage limit/)
  const rejected = statusPill({ connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 2, running: 1 })
  assert.match(rejected.text, /2 rejected/)
  const offline = statusPill({ connected: false, journalLive: false, runnerOn: false, usage: false, rejected: 0, running: 0 })
  assert.match(offline.text, /Offline/)
  assert.match(offline.text, /reconnecting/)
  const journal = statusPill({ connected: true, journalLive: false, runnerOn: false, usage: false, rejected: 0, running: 0 })
  assert.equal(journal.text, "No board server")
  assert.equal(journal.kind, "stopped")
  assert.doesNotMatch(journal.text, /Offline/)
  assert.doesNotMatch(journal.text, /Journal stopped/)
  const banner = STATE_TEXT["journal stopped"]
  assert.match(banner.text, /queue/i)
  assert.match(`${banner.text} ${banner.command}`, /openboard up/)
  assert.doesNotMatch(`${banner.text} ${banner.command}`, /Journal stopped/)
  assert.doesNotMatch(banner.command, /openboard status/)
})

test("statusPill short forms stay one short line", () => {
  const base = { connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0 }
  assert.equal(statusPill({ ...base, running: 2 }).short, "Running · 2")
  assert.equal(statusPill({ ...base, blocked: 1 }).short, "1 blocked")
  assert.equal(statusPill({ ...base, running: 0 }).short, "Idle")
  assert.equal(statusPill({ ...base, runnerOn: false }).short, "Paused")
  assert.equal(statusPill({ ...base, runnerOn: false, usage: true, running: 1 }).short, "Usage stop")
  assert.equal(statusPill({ connected: false, journalLive: false, runnerOn: false, usage: false, rejected: 0, running: 0 }).short, "Offline")
  assert.equal(statusPill({ ...base, journalLive: false, runnerOn: false }).short, "No board server")
  assert.equal(statusPill({ ...base, rejected: 2, running: 1 }).short, "2 rejected")
})

test("commit chips stay committing, committed, or failed", () => {
  assert.equal(commitChip(undefined, true)?.text, "Committing…")
  assert.match(commitChip({ state: "committed", commit: "abcdef123456", path: "decisions/D-1.md" }, false)?.text ?? "", /Committed/)
  assert.match(commitChip({ state: "failed", reason: "merge in progress" }, false)?.text ?? "", /Commit failed/)
})

test("reduced motion removes transitions", () => {
  const css = readFileSync(new URL("../src/web/app/styles/base.css", import.meta.url), "utf8")
  assert.match(css, /prefers-reduced-motion:\s*reduce/)
  assert.match(css, /transition:\s*none/)
  assert.match(css, /animation:\s*none/)
})

test("built CSS includes action feedback", async () => {
  built()
  const { pageAssets } = await import("../src/web/generated.ts")
  const css = pageAssets["/app.css"]!.body
  for (const selector of [".act-spin", ".is-pressed", ".is-done", ".act-label"]) {
    assert.match(css, new RegExp(selector.replace(".", "\\.")))
  }
  assert.match(css, /\.bcard:has\(\[data-phase="?exit"?\]\),\s*\.need:has\(\[data-phase="?exit"?\]\)\s*\{\s*animation:\s*act-leave/)
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.need:has\(\[data-phase="?exit"?\]\)[^}]*animation:\s*none/)
})
