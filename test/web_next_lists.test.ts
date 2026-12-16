import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { viewsFromBoard } from "../src/views.ts"
import { findChrome, readyTask, tmpBoard, tmpProject } from "./helpers.ts"
import { homePill } from "../src/web/app/model.ts"
import { epicGroups, eventLabel, hourBars, kindChips, metaLine, moveRow, pillKind, placeColumn, problemsLabel, progressBar, recordsQuery, reviewRows, shownStat, timeEmpty, usageName, windowRange } from "../src/web/app/present.ts"

test("board columns map engine columns and hide zero kind chips", () => {
  assert.equal(placeColumn({ column: "queued", status: "open" }), "draft")
  assert.equal(placeColumn({ column: "queued", status: "open", waitingReason: { kind: "guard", text: "T-1 can't start" } }), "needs_you")
  assert.equal(placeColumn({ column: "queued", status: "approved" }), "ready")
  assert.equal(placeColumn({ column: "in_progress" }), "running")
  assert.equal(placeColumn({ column: "in_review" }), "running")
  assert.equal(placeColumn({ column: "needs_you" }), "needs_you")
  assert.equal(placeColumn({ column: "held" }), "needs_you")
  assert.equal(placeColumn({ column: "failed" }), "needs_you")
  assert.equal(placeColumn({ column: "done" }), "done")
  assert.deepEqual(kindChips([]), [])
  const chips = kindChips([{ kind: "task" }, { kind: "task" }, { kind: "spec_row" }])
  assert.equal(chips[0]?.id, "all")
  assert.equal(chips.find((chip) => chip.id === "task")?.count, 2)
  assert.equal(chips.find((chip) => chip.id === "spec_row")?.count, 1)
  assert.equal(chips.some((chip) => chip.count === 0), false)
})

test("reviews are in-review rows oldest first and lists group by epic", () => {
  const rows = [
    { id: "T-1", column: "in_review", ageSeconds: 10, epic: "E-1", status: "open" },
    { id: "T-2", column: "queued", ageSeconds: 90, epic: "E-1", status: "approved" },
    { id: "S-1", column: "in_review", ageSeconds: 40, epic: "E-1", status: "open" },
    { id: "S-9", column: "done", ageSeconds: 3, status: "done" },
  ]
  assert.deepEqual(reviewRows(rows).map((row) => row.id), ["S-1", "T-1"])
  const groups = epicGroups(rows, new Map([["E-1", "Board filtering"]]))
  assert.equal(groups[0]?.id, "E-1")
  assert.equal(groups[0]?.title, "Board filtering")
  assert.equal(groups[0]?.done, 0)
  assert.equal(groups[0]?.total, 3)
  assert.equal(groups[1]?.id, "")
  assert.equal(groups[1]?.title, "No epic")
  assert.equal(groups[1]?.done, 1)
})

test("n/a stays n/a and zero stays zero", () => {
  assert.deepEqual(shownStat("n/a (no pricing for gpt-4.1)"), { text: "n/a", reason: "no pricing for gpt-4.1" })
  assert.deepEqual(shownStat(0), { text: "0" })
  assert.deepEqual(shownStat(undefined), { text: "n/a" })
  assert.equal(shownStat("n/a (no leases)").text, "n/a")
})

test("a list progress mark is a progressbar with a value", () => {
  const bar = progressBar(1, 4)
  assert.equal(bar.role, "progressbar")
  assert.equal(bar["aria-valuemin"], 0)
  assert.equal(bar["aria-valuemax"], 4)
  assert.equal(bar["aria-valuenow"], 1)
  assert.equal(bar["aria-label"], "1 of 4")
})

test("Problems shows no count until the page is known", () => {
  assert.equal(problemsLabel(undefined), "Problems")
  assert.equal(problemsLabel(0), "Problems 0")
  assert.equal(problemsLabel(2), "Problems 2")
})

test("one activity event is singular", () => {
  assert.equal(eventLabel(1), "1 event")
  assert.equal(eventLabel(0), "0 events")
  assert.equal(eventLabel(2), "2 events")
})

test("an hourly chart is hidden unless two buckets have events", () => {
  assert.equal(hourBars([]), null)
  assert.equal(hourBars([0, 0, 0]), null)
  assert.equal(hourBars([0, 2, 0]), null)
  assert.equal(hourBars([4]), null)
  const bars = hourBars([0, 2, 1, 0])
  assert.ok(bars)
  assert.deepEqual(bars.map((bar) => bar.count), [0, 2, 1, 0])
  assert.deepEqual(bars.map((bar) => bar.height), [0, 100, 50, 0])
})

test("a missing model is not reported", () => {
  assert.deepEqual(usageName("n/a (not reported)"), { model: "not reported", provider: "not reported" })
  assert.equal(usageName("a (not reported)").model, "not reported")
  assert.equal(usageName("n").provider, "not reported")
  assert.equal(timeEmpty([0, 0, 0, 0]), true)
  assert.equal(timeEmpty([5_000, 0, 0, 0]), false)
})

test("queued and blocked cards show the engine waiting sentence", () => {
  const waiting = { id: "T-1", column: "queued", owner_role: "builder", ageSeconds: 120, waitingReason: { text: "No runner is on." } }
  assert.equal(metaLine(waiting), "No runner is on.")
  assert.equal(metaLine({ id: "T-2", column: "held", owner_role: "builder", ageSeconds: 90, waitingReason: { text: "Held until the dependency finishes." } }), "Held until the dependency finishes.")
  assert.equal(metaLine({ id: "T-3", column: "queued", owner_role: "builder", ageSeconds: 120 }), "builder · 2 min")
  assert.equal(metaLine({ id: "T-4", column: "in_progress", owner_role: "builder", ageSeconds: 120, waitingReason: { text: "No runner is on." } }), "builder · 2 min")
})

test("a domain list asks records for the screen statuses", () => {
  assert.equal(recordsQuery(["task", "spec_row"], ["open"]), "/api/view/records?kind=task%2Cspec_row&status=open")
  assert.equal(recordsQuery(["task"]), "/api/view/records?kind=task")
})

test("the window renders the visible rows plus ten", () => {
  const range = windowRange(200, 440, 200, 44)
  assert.equal(range.start, 10)
  assert.equal(range.end, 10 + Math.ceil(200 / 44) + 10)
  assert.equal(moveRow(0, 4, "j"), 1)
  assert.equal(moveRow(3, 4, "j"), 3)
  assert.equal(moveRow(2, 4, "k"), 1)
  assert.equal(moveRow(0, 4, "k"), 0)
})

test("needs-you board cards use the same pill as home", () => {
  const t = tmpBoard()
  const parked = t.board.file({ kind: "spec_row", title: "Approve the release copy" }, "planner")
  t.board.claim("planner", { session: "s-gate-plan", model: "anthropic/claude", agent: "planner" }, parked.id)
  t.board.submit("s-gate-plan", parked.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-gate-review", model: "openai/gpt", agent: "reviewer" }, parked.id)
  t.board.verify("s-gate-review", parked.id, { verdict: "accept" })
  const taskId = readyTask(t, "Decide the empty copy")
  t.board.claim("builder", { session: "s-need", model: "openai/gpt", agent: "builder" }, taskId)
  t.board.requestApproval("s-need", taskId, "The empty board needs a sentence.")
  const items = (viewsFromBoard(t.board, { now: new Date(), view: "records" }).records as { items: { id: string; column?: string; kind?: string; gate?: boolean; requeueable?: boolean; seen?: { phase?: string } }[] }).items
  const question = items.find((row) => row.id === taskId)!
  const approval = items.find((row) => row.id === parked.id)!
  assert.equal(question.column, "needs_you")
  assert.equal(approval.column, "needs_you")
  assert.equal(pillKind(question), homePill(question))
  assert.equal(pillKind(question), "waiting")
  assert.equal(pillKind(approval), homePill(approval))
  assert.equal(pillKind(approval), "approval")
})

test("a record names its epic when it is part of one", () => {
  const t = tmpBoard()
  const epic = t.board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  const spec = t.board.file({ kind: "spec_row", title: "Add shout", links: [{ type: "part_of", target: epic.id }] }, "owner")
  const rows = viewsFromBoard(t.board, { now: new Date(), view: "records" }).records as { items: { id: string; epic?: string }[] }
  assert.equal(rows.items.find((row) => row.id === spec.id)?.epic, epic.id)
  assert.equal(rows.items.find((row) => row.id === epic.id)?.epic, undefined)
})

function chromeBrowserSkip(): string | false {
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) return "sandbox not usable"
  if (!findChrome()) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-activity-bars-"))
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    chrome.kill("SIGTERM")
    await new Promise((resolve) => setTimeout(resolve, 200))
    try { rmSync(profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
  }
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < 30_000) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { await close(); assert.fail(debug) }
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl?: string }[]
  const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  if (!target?.webSocketDebuggerUrl) { await close(); assert.fail("no page target") }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) })
  let seq = 0
  const pending = new Map<number, (message: { result?: { result?: { value?: unknown } } }) => void>()
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id: number; result?: { result?: { value?: unknown } } }
    const done = pending.get(message.id)
    if (done) { pending.delete(message.id); done(message) }
  })
  const send = (method: string, params?: object) => new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send("Runtime.enable")
  await send("Page.enable")
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  return { send, read, close: async () => { ws.close(); await close() } }
}

test("activity hides the hour chart until two buckets have events", { skip: chromeBrowserSkip(), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  let clock = Date.now()
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")), () => new Date(clock))
  board.file({ kind: "task", title: "One hour" }, "owner")
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  const probe = `(() => {
    const summary = document.querySelector(".summary")
    const cards = [...summary.querySelectorAll(":scope > p")]
    const bars = document.querySelector(".bars")
    const box = summary.getBoundingClientRect()
    const last = cards[cards.length - 1].getBoundingClientRect()
    const sessions = cards[0].getBoundingClientRect()
    const role = cards[2].getBoundingClientRect()
    const heights = bars ? [...bars.querySelectorAll("span")].map((node) => Math.round(node.getBoundingClientRect().height)) : []
    return {
      cards: cards.length,
      bars: Boolean(bars),
      gap: Math.round(box.right - last.right),
      tops: Math.round(sessions.top) === Math.round(role.top),
      empty: heights.filter((height) => height <= 2).length,
      tall: heights.some((height) => height > 2),
      minEmpty: heights.length ? Math.min(...heights) : 0,
    }
  })()`
  const open = async (nonce: string) => {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/?v=${nonce}#t=${web.token}&screen=activity` })
    const until = Date.now() + 15_000
    while (Date.now() < until) {
      const text = String(await page.read(`document.querySelector(".summary")?.innerText || ""`) ?? "")
      if (text.includes("Most active role") && text.includes("Sessions")) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.fail("activity header did not load")
  }
  try {
    await open("one")
    const alone = await page.read(probe) as { cards: number; bars: boolean; gap: number; tops: boolean }
    assert.equal(alone.bars, false)
    assert.equal(alone.cards, 3)
    assert.equal(alone.tops, true)
    assert.ok(alone.gap <= 2, `empty column gap ${alone.gap}`)
    clock -= 2 * 60 * 60 * 1000
    board.file({ kind: "task", title: "Earlier hour" }, "owner")
    await open("two")
    const shown = await page.read(probe) as { bars: boolean; empty: number; tall: boolean; minEmpty: number }
    assert.equal(shown.bars, true)
    assert.equal(shown.tall, true)
    assert.ok(shown.empty > 0)
    assert.equal(shown.minEmpty, 2)
  } finally {
    await page.close()
    await web.close()
  }
})
