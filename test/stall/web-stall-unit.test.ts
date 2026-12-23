import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { needSection } from "../../src/web/app/model.ts"
import { agentPill } from "../../src/web/app/states.ts"
import { rankBlockers, resumeRoleBodies, stallFallbackNote, stallStrip } from "../../src/web/app/stall/copy.ts"
import { readyMark } from "../../src/web/app/stall/ready.ts"
import { stuckFace, stuckPill } from "../../src/web/app/stall/face.ts"
import { stuckOrder } from "../../src/web/app/stall/order.ts"
import { runnerNeedItems } from "../../src/stall/needs.ts"
import { runnerStall } from "../../src/stall/status.ts"
import { readyTask, tmpBoard } from "../helpers.ts"
import { formatReset } from "../../src/web/app/stall/time.ts"
import type { StallBlocker } from "../../src/web/app/stall/types.ts"

const live = { connected: true, journalLive: true, runnerOn: true, usage: false, rejected: 0, running: 0 }

test("agentPill precedence is runner health and never the rejected inbox", () => {
  assert.equal(agentPill({ ...live, connected: false }).kind, "offline")
  assert.equal(agentPill({ ...live, journalLive: false }).kind, "no-server")
  assert.match(agentPill({ ...live, journalLive: false }).label, /No board server/)

  const stopped = agentPill({ ...live, runnerOn: false, usage: true, running: 0, back: "01:00" })
  assert.equal(stopped.kind, "stopped")
  assert.equal(stopped.label, "Usage limit · 01:00")
  assert.match(stopped.aria, /^Usage limit · 01:00\./)
  assert.equal(stopped.tone, "warn")

  const limit = agentPill({
    ...live,
    running: 0,
    blockers: [{ reason: "daily_limit", roles: "all", readyBlockedCount: 11, resetsAt: "2026-12-10T00:00:00.000Z", dailySessions: { used: 20, limit: 20 }, actions: ["raise_limit"] }],
  })
  assert.equal(limit.kind, "limit")
  assert.match(limit.label, /^Daily limit · /)
  assert.match(limit.aria, /20 of 20 sessions used/)
  assert.doesNotMatch(limit.label, /rejected/)

  const suspended = agentPill({
    ...live,
    running: 0,
    readyBlocked: 11,
    blockers: [{ reason: "suspended", roles: ["builder"], readyBlockedCount: 11, resetsAt: "2026-12-09T18:00:00.000Z", actions: ["resume_role"] }],
  })
  assert.equal(suspended.kind, "suspended")
  assert.match(suspended.label, /^builder suspended · /)
  assert.match(suspended.aria, /11 Ready cards can't start/)

  const roleOverQuota = agentPill({
    ...live,
    quota: "openai",
    back: "14:00",
    blockers: [{ reason: "suspended", roles: ["builder"], readyBlockedCount: 2, actions: ["resume_role"] }],
  })
  assert.match(roleOverQuota.label, /^builder suspended/)
  assert.doesNotMatch(roleOverQuota.label, /quota/)

  const paused = agentPill({ ...live, runnerOn: false, readyBlocked: 11 })
  assert.equal(paused.kind, "paused")
  assert.equal(paused.label, "Paused")
  assert.equal(paused.tone, "warn")
  assert.match(paused.aria, /11 Ready cards are waiting/)
  assert.equal(agentPill({ ...live, runnerOn: false, readyBlocked: 0 }).tone, "muted")

  const degraded = agentPill({
    ...live,
    running: 2,
    blockers: [{ reason: "suspended", roles: ["builder"], readyBlockedCount: 3, actions: ["resume_role"] }],
  })
  assert.equal(degraded.kind, "running")
  assert.equal(degraded.degraded, true)
  assert.equal(degraded.tone, "warn")
  assert.match(degraded.label, /2 running · builder suspended/)

  const degradedUsage = agentPill({
    ...live,
    running: 2,
    blockers: [{ reason: "usage_stopped", roles: "all", readyBlockedCount: 4, actions: ["resume_usage"] }],
  })
  assert.equal(degradedUsage.kind, "running")
  assert.equal(degradedUsage.degraded, true)
  assert.equal(degradedUsage.tone, "warn")
  assert.match(degradedUsage.label, /2 running · usage limit/)

  const running = agentPill({ ...live, running: 2, rejected: 4 })
  assert.equal(running.kind, "running")
  assert.equal(running.label, "2 running")
  assert.equal(running.degraded, undefined)
  assert.doesNotMatch(`${running.label} ${running.aria}`, /rejected/)

  const failed = agentPill({ ...live, failures: 3, rejected: 2 })
  assert.equal(failed.kind, "failed")
  assert.equal(failed.label, "3 failed today")
  assert.equal(agentPill(live).kind, "idle")
  assert.equal(agentPill({ ...live, rejected: 9 }).kind, "idle")
})

test("reset times are local and never a hardcoded midnight", () => {
  const src = readFileSync(new URL("../../src/web/app/states.ts", import.meta.url), "utf8")
  assert.doesNotMatch(src, /00:00/)
  const iso = "2026-12-09T18:00:00.000Z"
  const now = new Date("2026-12-09T14:00:00.000Z")
  const at = new Date(iso)
  const hm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`
  assert.equal(formatReset(iso, now), hm)
  const later = new Date("2026-12-08T12:00:00.000Z")
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
  assert.equal(formatReset(iso, later), `${days[at.getDay()]} ${hm}`)
  const midnight = formatReset(undefined, now)
  assert.match(midnight, /^\d{2}:\d{2}$/)
  assert.equal(midnight, formatReset(undefined, now))
})

test("needSection files runner, daily limit and loop-guard rows under stuck", () => {
  assert.equal(needSection({ kind: "runner", id: "runner:builder" }), "stuck")
  assert.equal(needSection({ kind: "runner", id: "runner:daily_limit" }), "stuck")
  assert.equal(needSection({ id: "T-5", parked: { reason: "loop_guard", attempts: 3 } }), "stuck")
  assert.equal(needSection({ id: "T-1", gate: true, seen: { phase: "awaiting_approval" } }), "approval")
  assert.equal(needSection({ id: "T-2", requeueable: true, blocked: "waiting" }), "blocked")
})

test("stall strip leads with the outcome and picks Inspect when the trigger is not parked", () => {
  const now = new Date("2026-12-09T14:48:00.000Z")
  const open: StallBlocker = {
    reason: "suspended",
    roles: ["builder"],
    readyBlockedCount: 11,
    resetsAt: "2026-12-09T18:00:00.000Z",
    triggerCard: { id: "T-5", title: "Push", error: "git push", errorCode: "permission_denied", starts: 3, parked: false },
    actions: ["resume_role", "inspect_card"],
  }
  const strip = stallStrip([open], now)
  assert.ok(strip)
  assert.equal(strip.lead, "11 Ready cards can't start.")
  assert.match(strip.cause, /builder is suspended until /)
  assert.match(strip.cause, /T-5/)
  assert.doesNotMatch(strip.cause, /00:00/)
  assert.equal(strip.primary?.label, "Inspect T-5")
  assert.equal(strip.secondary?.label, "Resume builder")
  assert.match(strip.note ?? "", /Resuming now would run T-5 again/)

  const parked = stallStrip([{ ...open, triggerCard: { ...open.triggerCard!, parked: true } }], now)
  assert.equal(parked?.primary?.label, "Resume builder")
  assert.equal(parked?.secondary?.label, "Inspect T-5")
  assert.match(parked?.note ?? "", /parked in Needs me/)
  assert.equal(stallFallbackNote({ ...open, causeKind: "idle", lastModel: "anthropic/claude-sonnet-4-5", triggerCard: { ...open.triggerCard!, parked: true } }), null)
  const retry = stallFallbackNote({ ...open, causeKind: "idle", lastModel: "anthropic/claude-sonnet-4-5" })
  assert.match(retry?.text ?? "", /Resuming now would run T-5 again/)

  const daily = stallStrip([{
    reason: "daily_limit",
    roles: "all",
    readyBlockedCount: 1,
    resetsAt: "2026-12-10T00:00:00.000Z",
    dailySessions: { used: 20, limit: 20 },
    triggerCard: { id: "T-5", title: "Push", error: "", starts: 12, parked: false },
    actions: ["raise_limit", "inspect_card"],
  }], now)
  assert.equal(daily?.lead, "1 Ready card can't start.")
  assert.match(daily?.cause ?? "", /today's 20 sessions/)
  assert.match(daily?.cause ?? "", /T-5 used 12/)
  assert.equal(daily?.primary?.label, "Raise limit")
  assert.equal(daily?.primary?.aria, "Raise limit in Settings")
  assert.equal(daily?.secondary?.label, "Inspect T-5")

  const many: StallBlocker = {
    reason: "suspended",
    roles: ["builder", "reviewer"],
    readyBlockedCount: 4,
    resetsAt: "2026-12-09T18:00:00.000Z",
    actions: ["resume_role"],
  }
  const both = stallStrip([many], now)
  assert.equal(both?.primary?.label, "Resume all")
  assert.deepEqual(resumeRoleBodies(many.roles), [
    { action: "runner_resume", role: "builder" },
    { action: "runner_resume", role: "reviewer" },
  ])
  assert.equal(resumeRoleBodies(["", "builder"]).some((body) => body.role === ""), false)
  assert.equal(resumeRoleBodies("all").length, 0)

  const ranked = rankBlockers([
    { reason: "paused", roles: "all", readyBlockedCount: 9, actions: [] },
    { reason: "usage_stopped", roles: "all", readyBlockedCount: 9, resetsAt: "2026-12-10T00:00:00.000Z", actions: [] },
    { reason: "daily_limit", roles: "all", readyBlockedCount: 9, actions: [] },
    { reason: "suspended", roles: ["builder"], readyBlockedCount: 2, actions: [] },
  ])
  assert.deepEqual(ranked.map((row) => row.reason), ["usage_stopped", "daily_limit", "paused", "suspended"])
  assert.equal(stallStrip(ranked, now)?.more, 2)
})

test("suspended blocker features the role that holds the trigger card", () => {
  const now = new Date("2026-12-09T12:00:00.000Z")
  const t = tmpBoard(() => now)
  const card = readyTask(t, "review me")
  const until = "2026-12-09T18:00:00.000Z"
  t.board.note("runner_stopped", {
    role: "reviewer", session: "ses-r", outcome: "failed", reason: "quota", record: card, model: "google/gemini-2.5-pro",
    cause: { kind: "quota", message: "quota" },
  })
  t.board.note("runner_suspended", {
    role: "builder", failures: 1, until, level: 1, reason: "idle",
    cause: { kind: "idle", message: "idle" },
  })
  t.board.note("runner_suspended", {
    role: "reviewer", failures: 1, until, level: 1, reason: "quota",
    cause: { kind: "quota", message: "quota" },
  })
  const held = runnerStall(t.board, { now }).blockers.find((row) => row.reason === "suspended")
  assert.ok(held)
  assert.deepEqual(held.roles, ["builder", "reviewer"])
  assert.equal(held.role, "reviewer")
  assert.equal(held.causeKind, "quota")
  assert.equal(held.lastModel, "google/gemini-2.5-pro")
  assert.equal(held.triggerCard?.id, card)
  const note = stallFallbackNote(held)
  assert.match(note?.text ?? "", /reviewer has no fallback/)
  assert.doesNotMatch(note?.text ?? "", /builder has no fallback/)
  t.board.close()
})

test("usage_stopped blocker carries the same UTC resetsAt as the daily limit", () => {
  const now = new Date("2026-12-09T12:00:00.000Z")
  const t = tmpBoard(() => now)
  readyTask(t, "waiting")
  t.board.config.usage = { warn: {}, stop: { cost: 5 } }
  t.board.note("runner_usage_stopped", { key: "cost", limit: 5, used: 5.02, ts: now.toISOString() })
  const stall = runnerStall(t.board, { now })
  const stopped = stall.blockers.find((row) => row.reason === "usage_stopped")
  assert.equal(stopped?.resetsAt, stall.dailyLimit.resetsAt)
  assert.equal(stopped?.resetsAt, "2026-12-10T00:00:00.000Z")
  t.board.close()
})

test("Paused by you uses the info pill, other stuck rows stay warn", () => {
  const paused = stuckFace(
    { id: "runner:paused", kind: "runner" },
    [{ reason: "paused", roles: "all", readyBlockedCount: 2, actions: ["resume_runner"] }],
  )
  assert.ok(paused)
  assert.equal(paused.pill, "Paused by you")
  assert.equal(paused.tone, "info")
  assert.equal(stuckPill(paused), "pill pill-info")
  const daily = stuckFace(
    { id: "runner:daily_limit", kind: "runner" },
    [{ reason: "daily_limit", roles: "all", readyBlockedCount: 2, actions: ["raise_limit"], dailySessions: { used: 20, limit: 20 } }],
  )
  assert.equal(daily?.tone, "warn")
  assert.equal(stuckPill(daily!), "pill pill-warn")
})

test("runner:{role} is emitted only when that role holds a Ready card, except Needs you", () => {
  const now = new Date("2026-12-09T12:00:00.000Z")
  const t = tmpBoard(() => now)
  const held = { ts: now.toISOString(), failures: 2, until: "2026-12-09T18:00:00.000Z", level: 1, reason: "quota" }
  t.board.runner.suspended.builder = held
  assert.equal(runnerNeedItems(t.board, now, {}).some((item) => item.id === "runner:builder"), false)
  t.board.runner.suspended.builder = { ...held, reason: "Needs you: pick a model" }
  assert.ok(runnerNeedItems(t.board, now, {}).some((item) => item.id === "runner:builder" && item.title.startsWith("Needs you:")))
  t.board.runner.suspended.builder = held
  readyTask(t, "waiting")
  assert.ok(runnerNeedItems(t.board, now, {}).some((item) => item.id === "runner:builder"))
  t.board.close()
})

test("runner:daily_limit is emitted only when a Ready card is waiting", () => {
  const now = new Date("2026-12-09T12:00:00.000Z")
  const t = tmpBoard(() => now)
  t.board.runner.days["2026-12-09"] = t.board.config.runner.max_sessions_per_day
  const idle = runnerNeedItems(t.board, now, {})
  assert.equal(idle.some((item) => item.id === "runner:daily_limit"), false)
  readyTask(t, "waiting")
  const blocked = runnerNeedItems(t.board, now, {})
  assert.ok(blocked.some((item) => item.id === "runner:daily_limit"))
  t.board.close()
})

test("runner:usage and runner:paused emit only while Ready work is waiting", () => {
  const now = new Date("2026-12-09T12:00:00.000Z")
  const t = tmpBoard(() => now)
  t.board.config.usage = { warn: {}, stop: { cost: 5 } }
  t.board.note("runner_usage_stopped", { key: "cost", limit: 5, used: 5.02, ts: now.toISOString() })
  t.board.config.runner.enabled = false
  const idle = runnerNeedItems(t.board, now, {}, undefined, true)
  assert.equal(idle.some((item) => item.id === "runner:usage" || item.id === "runner:paused"), false)
  readyTask(t, "waiting")
  const stopped = runnerNeedItems(t.board, now, {}, undefined, true)
  const usage = stopped.find((item) => item.id === "runner:usage")
  const paused = stopped.find((item) => item.id === "runner:paused")
  assert.equal(usage?.kind, "runner")
  assert.equal(usage?.decision, "openboard runner resume usage")
  assert.equal(paused?.kind, "runner")
  assert.equal(paused?.decision, "remove .board/runner.stop")
  t.board.config.runner.enabled = true
  const fileOnly = runnerNeedItems(t.board, now, {}, undefined, true).find((item) => item.id === "runner:paused")
  assert.equal(fileOnly?.decision, "remove .board/runner.stop")
  const disabled = runnerNeedItems(t.board, now, {}).find((item) => item.id === "runner:paused")
  assert.equal(disabled, undefined)
  t.board.config.runner.enabled = false
  const off = runnerNeedItems(t.board, now, {}).find((item) => item.id === "runner:paused")
  assert.equal(off?.kind, "runner")
  assert.equal(off?.decision, "set runner.enabled: true in .board/config.yaml")
  t.board.close()
})

test("a partial Ready mark names the lead blocker", () => {
  const base = { runningCount: 1, readyBlockedCount: 4, stalled: false }
  const daily = readyMark({
    ...base,
    blockers: [
      { reason: "suspended", roles: ["builder"], readyBlockedCount: 1 },
      { reason: "daily_limit", roles: "all", readyBlockedCount: 4 },
    ],
  })
  assert.equal(daily?.partial, true)
  assert.match(daily?.aria ?? "", /daily limit reached/)
  const usage = readyMark({ ...base, blockers: [{ reason: "usage_stopped", roles: "all", readyBlockedCount: 4 }] })
  assert.match(usage?.aria ?? "", /usage limit reached/)
  const paused = readyMark({ ...base, blockers: [{ reason: "paused", roles: "all", readyBlockedCount: 4 }] })
  assert.match(paused?.aria ?? "", /runner paused/)
  const role = readyMark({ ...base, blockers: [{ reason: "suspended", roles: ["reviewer"], readyBlockedCount: 4 }] })
  assert.match(role?.aria ?? "", /reviewer suspended/)
})

test("stuckOrder ranks blockers before placing rows", () => {
  const items = [
    { id: "runner:paused", kind: "runner", sinceUtc: "2026-12-09T01:00:00.000Z" },
    { id: "runner:daily_limit", kind: "runner", sinceUtc: "2026-12-09T02:00:00.000Z" },
  ]
  const rows = stuckOrder(items, [
    { reason: "paused", roles: "all", readyBlockedCount: 1, actions: [] },
    { reason: "daily_limit", roles: "all", readyBlockedCount: 9, actions: [] },
  ])
  assert.deepEqual(rows.map((row) => row.item.id), ["runner:daily_limit", "runner:paused"])
  const multi = stuckOrder(
    [{ id: "runner:reviewer", kind: "runner" }, { id: "runner:builder", kind: "runner" }, { id: "T-9", parked: { reason: "loop_guard" } }],
    [{ reason: "suspended", roles: ["builder", "reviewer"], readyBlockedCount: 2, triggerCard: { id: "T-9", title: "Push", error: "git", parked: true }, actions: [] }],
  )
  assert.deepEqual(multi.map((row) => row.item.id), ["runner:builder", "runner:reviewer", "T-9"])
  const unparked = stuckOrder(
    [{ id: "runner:builder", kind: "runner" }],
    [{ reason: "suspended", roles: ["builder"], readyBlockedCount: 1, triggerCard: { id: "T-5", title: "Push", error: "git", parked: false }, actions: [] }],
  )
  assert.deepEqual(unparked.map((row) => row.item.id), ["runner:builder", "T-5"])
  assert.equal(unparked[1]?.causedBy, "suspended")
  assert.equal((unparked[1]?.item as { trigger?: { error?: string } }).trigger?.error, "git")
})

test("stall copy uses singular verbs and nouns for one card or one failure", () => {
  const now = new Date("2026-12-09T14:48:00.000Z")
  const paused = stallStrip([{ reason: "paused", roles: "all", readyBlockedCount: 1, actions: ["resume_runner"] }], now)!
  assert.equal(paused.lead, "1 Ready card is waiting.")
  const triggerCard = { id: "T-1", title: "t", error: "git push denied", starts: 1, parked: false }
  const one = stallStrip([{ reason: "suspended", roles: ["builder"], readyBlockedCount: 1, triggerCard, actions: ["resume_role"] }], now)!
  assert.match(one.cause ?? "", /after T-1 failed 1 time in a row/)
  const many = stallStrip([{ reason: "suspended", roles: ["builder"], readyBlockedCount: 1, triggerCard: { ...triggerCard, starts: 3 }, actions: ["resume_role"] }], now)!
  assert.match(many.cause ?? "", /after T-1 failed 3 times in a row/)
  const face = stuckFace({ id: "T-1", title: "t", reason: "suspended", trigger: true, starts: 1 } as never)
  assert.doesNotMatch(JSON.stringify(face), /1 times/)
})

test("stuckFace does not offer Resume for a role that is not suspended", () => {
  const face = stuckFace({ id: "runner:builder", kind: "runner", title: "builder" }, [])
  assert.equal(face, null)
})
