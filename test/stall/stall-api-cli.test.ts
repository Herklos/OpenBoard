import assert from "node:assert/strict"
import http from "node:http"
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { boardHealth } from "../../src/health.ts"
import { projectionFiles } from "../../src/projections.ts"
import { brokenSymlinks, doctorStall } from "../../src/stall/doctor.ts"
import { loopGuardInfo, runnerStall } from "../../src/stall/status.ts"
import { statusData, statusText, projectionFacts } from "../../src/status.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { boardTab } from "../../src/action/board-tab.ts"
import { readyTask, tmpBoard, tmpProject } from "../helpers.ts"

const now = new Date("2026-12-09T12:00:00.000Z")

function suspendedBoard() {
  const t = tmpBoard(() => now)
  const card = readyTask(t, "stuck")
  t.board.note("runner_stopped", {
    role: "builder", session: "ses-1", outcome: "failed", reason: "permission_denied", record: card,
    cause: { kind: "permission_denied", message: "git push", action: "shell", resource: "git push" },
  })
  t.board.note("runner_suspended", {
    role: "builder", failures: 3, until: "2026-12-09T18:00:00.000Z", level: 2,
    reason: "3 consecutive failures",
    cause: { kind: "permission_denied", message: "git push", action: "shell", resource: "git push" },
  })
  return { t, card }
}

test("runnerStall reports a suspended role, the daily cap, and a stop file", () => {
  const { t, card } = suspendedBoard()
  const stall = runnerStall(t.board, { now, stopFile: true })
  assert.equal(stall.stalled, true)
  assert.ok(stall.readyCount > 0)
  assert.equal(stall.runningCount, 0)
  assert.ok(stall.readyBlockedCount > 0)
  assert.equal(stall.paused, true)
  assert.equal(stall.stopFile, true)
  assert.equal(stall.suspended[0]?.role, "builder")
  assert.equal(stall.suspended[0]?.triggerCard, card)
  assert.equal(stall.suspended[0]?.causeKind, "permission_denied")
  assert.equal(stall.suspended[0]?.until, "2026-12-09T18:00:00.000Z")
  assert.equal(typeof stall.dailyLimit.limit, "number")
  assert.equal(stall.dailyLimit.resetsAt, "2026-12-10T00:00:00.000Z")
  assert.match(stall.summary, /builder/)
  t.board.runner.days["2026-12-09"] = t.board.config.runner.max_sessions_per_day
  const capped = runnerStall(t.board, { now })
  assert.equal(capped.dailyLimit.used, t.board.config.runner.max_sessions_per_day)
  assert.equal(capped.stalled, true)
  t.board.close()
})

test("board, needs and health expose stall and Needs me ranks runner stalls", () => {
  const { t, card } = suspendedBoard()
  t.board.runner.days["2026-12-09"] = t.board.config.runner.max_sessions_per_day
  const tab = boardTab(t.board, { now }) as { stall?: ReturnType<typeof runnerStall> }
  assert.equal(tab.stall?.suspended[0]?.triggerCard, card)
  const needs = viewsFromBoard(t.board, { now, view: "needs", stopFile: true }).needs as {
    stall: ReturnType<typeof runnerStall>
    items: { id: string; kind: string; commands: string[]; title: string }[]
  }
  assert.equal(needs.stall.suspended[0]?.triggerCard, card)
  assert.equal(needs.stall.paused, true)
  const ids = needs.items.map((item) => item.id)
  const runnerAt = ids.findIndex((id) => id.startsWith("runner:") || id.startsWith("login:"))
  const cardAt = ids.findIndex((id) => id === card || !id.includes(":"))
  assert.ok(runnerAt >= 0 && (cardAt < 0 || runnerAt < cardAt))
  assert.ok(needs.items.some((item) => item.id === "runner:builder" && item.commands.includes("openboard runner resume builder")))
  assert.ok(needs.items.some((item) => item.id === "runner:daily_limit" && /max_sessions_per_day/.test(item.title) && item.title.includes("2026-12-10")))
  const health = boardHealth(t.board, now) as { stall?: ReturnType<typeof runnerStall> }
  assert.equal(health.stall?.suspended[0]?.triggerCard, card)
  const md = projectionFiles(t.board)["BOARD.md"]!
  const section = md.slice(md.indexOf("## Needs you"), md.indexOf("## Leases"))
  assert.match(section, /daily_limit|max_sessions_per_day/)
  const dailyAt = section.search(/daily_limit|max_sessions_per_day/)
  const parkedAt = section.indexOf(card)
  if (parkedAt >= 0) assert.ok(dailyAt >= 0 && dailyAt < parkedAt)
  t.board.close()
})

test("openboard status prints the stall and doctor warns about blocked work and broken symlinks", async () => {
  const { t, card } = suspendedBoard()
  const facts = { ...projectionFacts(t.board), now, stopFile: false, pinnedClock: true }
  const text = statusText(statusData(t.board, facts))
  assert.match(text, /Runner stalled:/)
  assert.match(text, new RegExp(card))
  assert.match(text, /openboard runner resume builder/)
  assert.match(text, /18:00 UTC/)
  t.board.close()

  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const { Board } = await import("../../src/store.ts")
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => now)
  readyTask({ dir: p.dir, logPath: p.log, board, reopen: () => board })
  board.note("runner_suspended", {
    role: "builder", failures: 1, until: "2026-12-09T18:00:00.000Z", level: 1,
    cause: { kind: "permission_denied", message: "blocked" },
  })
  board.close()
  const doctor = p.cli(["doctor"])
  assert.match(doctor.out, /ready|stall|builder/i)
  assert.match(doctor.out, /openboard runner resume builder/)
  mkdirSync(join(p.dir, "pkg"))
  symlinkSync(join(p.dir, "missing-file"), join(p.dir, "pkg", "broken"))
  const links = p.cli(["doctor"])
  assert.match(links.out, /broken symlink/i)
  assert.match(links.out, /pkg\/broken|broken/)
})

test("GET /api/board, /api/view/needs, /api/health and /api/snapshot include stall", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const { Board } = await import("../../src/store.ts")
  const { loadConfig } = await import("../../src/config.ts")
  const { startWeb } = await import("../../src/web/server.ts")
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => now)
  const card = readyTask({ dir: p.dir, logPath: p.log, board, reopen: () => board })
  board.note("runner_suspended", {
    role: "builder", failures: 2, until: "2026-12-09T18:00:00.000Z", level: 1,
    cause: { kind: "no_progress", message: "stuck" },
  })
  board.note("runner_stopped", { role: "builder", session: "s", outcome: "failed", reason: "idle", record: card, cause: { kind: "no_progress", message: "stuck" } })
  board.close()
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  const get = (path: string) => new Promise<string>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path, headers: { authorization: `Bearer ${web.token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    const boardBody = JSON.parse(await get("/api/board"))
    const needsBody = JSON.parse(await get("/api/view/needs"))
    const healthBody = JSON.parse(await get("/api/health"))
    assert.equal(boardBody.stall.suspended[0].triggerCard, card)
    assert.equal(needsBody.stall.suspended[0].role, "builder")
    assert.equal(healthBody.stall.readyBlockedCount > 0, true)
    assert.equal(healthBody.stall.runningCount, 0)
    assert.deepEqual(boardBody.blockers, boardBody.stall.blockers)
    assert.deepEqual(needsBody.blockers, needsBody.stall.blockers)
    assert.deepEqual(healthBody.blockers, healthBody.stall.blockers)
    assert.equal(boardBody.stall.blockers[0].reason, "suspended")
    assert.equal(boardBody.stall.blockers[0].suspendedUntil, "2026-12-09T18:00:00.000Z")
    assert.equal(boardBody.stall.blockers[0].resetsAt, "2026-12-09T18:00:00.000Z")
    const snap = JSON.parse(await get("/api/snapshot")) as { views: { needs: { stall: { blockers: unknown[] }; blockers: unknown[] } } }
    assert.ok(snap.views.needs.stall)
    assert.ok(Array.isArray(snap.views.needs.blockers))
    assert.deepEqual(snap.views.needs.blockers, snap.views.needs.stall.blockers)
  } finally { await web.close() }
})

test("runner.enabled false stalls ready work without a stop file", async () => {
  const t = tmpBoard(() => now)
  readyTask(t, "idle")
  t.board.config.runner.enabled = false
  const stall = runnerStall(t.board, { now, stopFile: false })
  assert.equal(stall.stalled, true)
  assert.equal(stall.paused, true)
  assert.equal(stall.stopFile, false)
  assert.equal(stall.readyBlockedCount > 0, true)
  assert.ok(stall.blockers.some((row) => row.reason === "paused"))
  t.board.close()

  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const cfgPath = join(p.dir, ".board", "config.yaml")
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8").replace("\n  enabled: true\n", "\n  enabled: false\n"))
  const { Board } = await import("../../src/store.ts")
  const { loadConfig } = await import("../../src/config.ts")
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => now)
  readyTask({ dir: p.dir, logPath: p.log, board, reopen: () => board })
  board.close()
  const doctor = p.cli(["doctor"])
  assert.match(doctor.out, /blocked, 0 running/)
  assert.match(doctor.out, /set runner.enabled: true/)
})

test("brokenSymlinks counts every dangling link and keeps 8 samples", () => {
  const root = mkdtempSync(join(tmpdir(), "ob-links-"))
  for (let i = 0; i < 12; i++) symlinkSync(join(root, `missing-${i}`), join(root, `link-${String(i).padStart(2, "0")}`))
  const found = brokenSymlinks(root)
  assert.equal(found.total, 12)
  assert.equal(found.samples.length, 8)
  const row = doctorStall(root).find((item) => item.name === "symlinks")
  assert.match(row?.detail ?? "", /12 broken symlinks \(first 8:/)
  for (const sample of found.samples) assert.ok(row?.detail.includes(sample))
})

test("blockers sort by readyBlockedCount and carry ISO times plus the trigger card", () => {
  const { t, card } = suspendedBoard()
  t.board.runner.days["2026-12-09"] = t.board.config.runner.max_sessions_per_day
  const stall = runnerStall(t.board, { now, stopFile: true })
  assert.deepEqual(stall.blockers.map((row) => row.reason), ["daily_limit", "suspended", "paused"])
  const [daily, held, paused] = stall.blockers
  assert.equal(daily?.resetsAt, "2026-12-10T00:00:00.000Z")
  assert.equal(daily?.dailySessions?.limit, t.board.config.runner.max_sessions_per_day)
  assert.equal(held?.resetsAt, "2026-12-09T18:00:00.000Z")
  assert.equal(held?.suspendedUntil, "2026-12-09T18:00:00.000Z")
  assert.equal(paused?.resetsAt, undefined)
  assert.equal(held?.triggerCard?.id, card)
  assert.equal(held?.triggerCard?.title, "stuck")
  assert.equal(held?.triggerCard?.starts, 1)
  assert.equal(held?.triggerCard?.parked, false)
  assert.equal(held?.triggerCard?.errorCode, "permission_denied")
  assert.equal(held?.triggerCard?.error, "git push")
  assert.ok(held?.actions.includes("inspect_card"))
  assert.ok(paused?.actions.includes("resume_runner"))
  t.board.close()
})

test("loop-parked cards expose parked metadata on the board and in Needs me", () => {
  const { t, card } = suspendedBoard()
  t.board.note("runner_stopped", {
    role: "builder", session: "ses-park", outcome: "failed", reason: "permission_denied", record: card,
    cause: { kind: "permission_denied", code: "EPERM", message: "git push denied" },
  })
  readyTask(t, "still-ready")
  t.board.parkCardFailure(card, { kind: "permission_denied", count: 3, message: "git push denied" })
  const info = loopGuardInfo(t.board, card)
  assert.equal(info?.reason, "loop_guard")
  assert.equal(info?.attempts, 3)
  assert.equal(info?.error, "git push denied")
  assert.equal(info?.errorCode, "EPERM")
  assert.deepEqual(info?.sessions, ["ses-1", "ses-park"])
  const tab = boardTab(t.board, { now }) as { blockers: { reason: string }[]; columns: { cards: { id: string; parked?: { reason: string; attempts: number } }[] }[] }
  const shown = tab.columns.flatMap((column) => column.cards).find((row) => row.id === card)
  assert.equal(shown?.parked?.reason, "loop_guard")
  assert.equal(shown?.parked?.attempts, 3)
  const needs = viewsFromBoard(t.board, { now, view: "needs" }).needs as {
    blockers: { reason: string }[]
    stall: { blockers: { reason: string }[] }
    items: { id: string; parked?: { reason: string; errorCode?: string; sessions: string[] } }[]
  }
  assert.deepEqual(needs.blockers, needs.stall.blockers)
  const item = needs.items.find((row) => row.id === card)
  assert.equal(item?.parked?.reason, "loop_guard")
  assert.equal(item?.parked?.errorCode, "EPERM")
  assert.ok(item?.parked?.sessions.includes("ses-park"))
  assert.equal(tab.blockers.length > 0, true)
  t.board.close()
})

test("a loop-parked card is not reported as parked by owner", () => {
  const { t, card } = suspendedBoard()
  t.board.parkCardFailure(card, { kind: "permission_denied", count: 3, message: "git push denied" })
  const facts = projectionFacts(t.board)
  facts.now = now
  const text = statusText(statusData(t.board, facts))
  assert.match(text, new RegExp(`${card} since [^\\n]*repeated_failure, parked by the loop guard`))
  assert.doesNotMatch(text, /parked by owner/)
  t.board.close()
})
