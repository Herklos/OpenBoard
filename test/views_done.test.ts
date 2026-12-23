import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { applyItem, parseItem } from "../src/inbox.ts"
import { boardLayout } from "../src/setup.ts"
import { changedFilters, doneSummary, viewGroups } from "../src/view-query.ts"
import { doneTask, readyTask, tmpBoard, tmpProject } from "./helpers.ts"
import { applyDeleteView, applySaveView, viewsRev } from "../src/saved-views.ts"

const ownerItem = (action: string, args: Record<string, unknown>, id = "a".repeat(16)) =>
  parseItem(JSON.stringify({ version: 1, id, created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action, args }), 400)

test("a view heading is present only when that group has a view", () => {
  assert.deepEqual(viewGroups(0, 0), { board: false, browser: false, hint: true })
  assert.deepEqual(viewGroups(1, 0), { board: true, browser: false, hint: false })
  assert.deepEqual(viewGroups(0, 2), { board: false, browser: true, hint: false })
})

test("changed filters count keys that differ from the saved view", () => {
  assert.equal(changedFilters("scope=bugs&agent=builder", "scope=bugs"), 1)
  assert.equal(changedFilters("scope=bugs&q=ship&done=24h", "scope=ops"), 3)
  assert.equal(changedFilters("scope=bugs&tab=board", "tab=board&scope=bugs"), 0)
})

test("done summary has the three lines and period counts come from the board query", () => {
  assert.deepEqual(doneSummary("7d", 13, 42), { line: "Last 7 days · 42 older hidden", action: "Show all" })
  assert.deepEqual(doneSummary("7d", 0, 42), { line: "Nothing done in the last 7 days.", action: "Show 42 older" })
  assert.deepEqual(doneSummary("all", 55, 0), { line: "All 55 done cards", action: "Last 7 days only" })
  assert.deepEqual(doneSummary("7d", 0, 0), { line: "No cards done yet.", action: "" })
  let t = Date.parse("2026-12-01T12:00:00.000Z")
  const fx = tmpBoard(() => new Date(t))
  doneTask({ board: fx.board } as never, "Old")
  t = Date.parse("2026-12-14T12:00:00.000Z")
  doneTask({ board: fx.board } as never, "Week")
  t = Date.parse("2026-12-16T10:00:00.000Z")
  doneTask({ board: fx.board } as never, "Today")
  readyTask({ board: fx.board } as never, "Open")
  const now = new Date("2026-12-16T12:00:00.000Z")
  return import("../src/board-stage.ts").then(({ boardTab }) => {
    const week = boardTab(fx.board, { now, done: "7d" })
    const day = boardTab(fx.board, { now, done: "24h" })
    const all = boardTab(fx.board, { now, done: "all" })
    const titles = (tab: typeof week) => tab.columns.find((column) => column.stage === "done")?.cards.map((card) => card.title) ?? []
    assert.equal(titles(week).includes("Old"), false)
    assert.equal(titles(week).includes("Today"), true)
    assert.equal(titles(day).includes("Week"), false)
    assert.equal(titles(day).includes("Today"), true)
    assert.equal(titles(all).includes("Old"), true)
    assert.deepEqual(week.done.counts, day.done.counts)
    assert.ok(week.done.counts["24h"] >= 1)
    assert.ok(week.done.counts["7d"] > week.done.counts["24h"])
    assert.ok(week.done.counts.all > week.done.counts["7d"])
    assert.equal(week.done.hidden, week.done.counts.all - week.done.counts["7d"])
    assert.equal(all.done.hidden, 0)
  })
})

test("a stale views base is refused and a matching base writes views.yaml", () => {
  const fx = tmpBoard()
  const dir = boardLayout(fx.board.logPath).boardDir
  writeFileSync(join(dir, "views.yaml"), "- name: Ops\n  query: scope=ops\n")
  const rev = viewsRev(dir)
  assert.throws(() => applySaveView(dir, { name: "Ops", query: "scope=bugs", base: "stale" }), /stale/)
  assert.throws(() => applyDeleteView(dir, { name: "Ops", base: "nope" }), /stale/)
  applySaveView(dir, { name: "Ops", query: "scope=bugs", base: rev })
  assert.match(readFileSync(join(dir, "views.yaml"), "utf8"), /scope=bugs/)
  const next = viewsRev(dir)
  applyItem(fx.board, ownerItem("delete_view", { name: "Ops", base: next }))
  assert.equal(readFileSync(join(dir, "views.yaml"), "utf8").includes("Ops"), false)
  fx.board.close()
})

test("read-only web refuses save_view", async () => {
  const held = tmpProject()
  assert.equal(held.cli(["init"]).code, 0)
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: held.dir, host: "127.0.0.1", port: 0, write: false })
  try {
    const res = await fetch(`http://127.0.0.1:${web.port}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${web.token}` },
      body: JSON.stringify({ action: "save_view", name: "Ops", query: "scope=ops" }),
    })
    assert.equal(res.status, 403)
  } finally {
    await web.close()
  }
})
