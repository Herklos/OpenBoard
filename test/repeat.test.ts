import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import http from "node:http"
import { cpSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { actionFrom } from "../src/actions.ts"
import { run } from "../src/cli.ts"
import { loadConfig } from "../src/config.ts"
import { drainInbox } from "../src/inbox.ts"
import { Board, BoardError } from "../src/store.ts"
import { runTool, TOOLS } from "../src/tools.ts"
import { viewsFromBoard } from "../src/views.ts"
import { A, ROOT, tmp, tmpBoard } from "./helpers.ts"

const PLAN = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }

function rooted(now?: () => Date) {
  const t = tmpBoard(now)
  const root = tmp()
  const boardDir = join(root, ".board")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  cpSync(join(t.dir, "b"), boardDir, { recursive: true })
  const logPath = join(boardDir, "log", "events.ndjson")
  t.board.close()
  const board = Board.open(logPath, loadConfig(boardDir), now)
  return { root, board, boardDir, logPath }
}

function runsOf(board: Board, seriesId: string) {
  return board.records().filter((record) =>
    board.events.some((event) => event.type === "filed" && event.data.id === record.id && (event.data.repeat as { from?: string } | undefined)?.from === seriesId))
}

function approve(board: Board, id: string) {
  board.claim("planner", { ...PLAN, session: `plan-${id}` }, id)
  board.submit(`plan-${id}`, id, { summary: "draft" })
  board.claim("reviewer", { session: `rev-${id}`, model: A.model, agent: "reviewer" }, id)
  board.verify(`rev-${id}`, id, { verdict: "accept" })
  board.decide(id, "approve")
}

test("a series is never claimable, never in a work column, and cancel ends it", () => {
  const t = tmpBoard()
  const series = t.board.file({ kind: "task", title: "Keep dependencies up to date", workflow: "chore", body: "Bump them.", repeat: { every: "1d" } }, "owner")
  const claimed = t.board.claim("builder", A, series.id)
  assert.equal("none" in claimed, true)
  const other = t.board.claim("builder", { ...A, session: "s-other" })
  assert.equal("none" in other, true)
  const board = viewsFromBoard(t.board, { now: new Date(), view: "board", kind: "task" }).board as { columns: { cards: { id: string }[] }[]; ongoing: { id: string }[] }
  assert.equal(board.columns.every((column) => column.cards.every((card) => card.id !== series.id)), true)
  assert.ok(board.ongoing.some((row) => row.id === series.id))
  const run = t.board.runRepeat(series.id)
  t.board.cancel(series.id, "stop the chore")
  assert.equal(t.board.get(series.id).status, "cancelled")
  assert.equal(t.board.get(run.id).status, "open")
  assert.equal(t.board.get(run.id).run.phase, "queued")
  t.board.close()
})

test("sweep files one run when due and skips early, open, paused, ended and capped series", () => {
  let now = new Date("2026-06-01T00:00:00.000Z")
  const t = tmpBoard(() => now)
  const series = t.board.file({ kind: "task", title: "Keep dependencies up to date", workflow: "chore", repeat: { every: "1d", until: "2026-06-04", max_runs: 3 } }, "owner")
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 0)
  const early = t.board.runRepeat(series.id)
  assert.equal(runsOf(t.board, series.id).length, 1)
  now = new Date("2026-06-02T00:00:00.000Z")
  t.board.sweep()
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 1)
  t.board.cancel(early.id, "done enough")
  now = new Date("2026-06-02T00:00:00.000Z")
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 2)
  const open = runsOf(t.board, series.id).find((record) => record.status === "open")!
  now = new Date("2026-06-04T00:00:00.000Z")
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 2)
  t.board.cancel(open.id, "done enough")
  t.board.pauseRepeat(series.id)
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 2)
  t.board.resumeRepeat(series.id)
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 3)
  t.board.cancel(runsOf(t.board, series.id).at(-1)!.id, "done enough")
  now = new Date("2026-06-06T00:00:00.000Z")
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 3)
  const capped = t.board.file({ kind: "task", title: "Short", workflow: "chore", repeat: { every: "1h", max_runs: 1 } }, "owner")
  t.board.runRepeat(capped.id)
  now = new Date("2026-06-06T02:00:00.000Z")
  t.board.cancel(runsOf(t.board, capped.id)[0]!.id, "done enough")
  t.board.sweep()
  assert.equal(runsOf(t.board, capped.id).length, 1)
  const ended = t.board.file({ kind: "task", title: "Dated", workflow: "chore", repeat: { every: "1h", until: "2026-06-06" } }, "owner")
  now = new Date("2026-06-07T00:00:00.000Z")
  t.board.sweep()
  assert.equal(runsOf(t.board, ended.id).length, 0)
  assert.throws(() => t.board.runRepeat(ended.id), (error: BoardError) => error.code === "repeat_blocked")
  t.board.close()
})

test("a run is a dated child of the series and copies cites or the approved spec", () => {
  let now = new Date("2026-06-01T12:00:00.000Z")
  const t = tmpBoard(() => now)
  const spec = t.board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  approve(t.board, spec.id)
  const cited = t.board.file({ kind: "task", title: "Keep dependencies up to date", workflow: "chore", body: "Bump them.", cites: [spec.id], repeat: { every: "1d", run_workflow: "bug-fix" } }, "owner")
  now = new Date("2026-06-02T12:00:00.000Z")
  t.board.sweep()
  const run = runsOf(t.board, cited.id)[0]!
  assert.equal(run.kind, "task")
  assert.equal(run.title, "Keep dependencies up to date · 2026-06-02")
  assert.equal(run.body, "Bump them.")
  assert.deepEqual(run.cites, [spec.id])
  assert.deepEqual(run.links, [{ type: "part_of", target: cited.id }])
  assert.equal(run.workflow, "bug-fix")
  const filed = t.board.events.find((event) => event.type === "filed" && event.data.id === run.id)
  assert.deepEqual(filed?.data.repeat, { from: cited.id })
  assert.equal(filed?.data.by, undefined)
  t.board.setRepeat(spec.id, { every: "1d", run_workflow: "chore" })
  now = new Date("2026-06-03T00:00:00.000Z")
  t.board.sweep()
  const spawned = runsOf(t.board, spec.id)[0]!
  assert.deepEqual(spawned.cites, [spec.id])
  assert.equal(spawned.workflow, "chore")
  t.board.close()
})

test("a series whose run would lack an approved spec files nothing until the spec is approved", () => {
  let now = new Date("2026-06-01T00:00:00.000Z")
  const t = tmpBoard(() => now)
  const spec = t.board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  const series = t.board.file({ kind: "task", title: "Implement retries", cites: [spec.id], repeat: { every: "1h" } }, "owner")
  now = new Date("2026-06-01T02:00:00.000Z")
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 0)
  const view = viewsFromBoard(t.board, { now, view: "record", id: series.id }).record as { series: { reason: string } }
  assert.match(view.series.reason, /needs an approved spec/)
  approve(t.board, spec.id)
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 1)
  t.board.close()
})

test("a period budget blocks at the cap and never treats a missing cost as zero", () => {
  let now = new Date("2026-06-02T10:00:00.000Z")
  const t = tmpBoard(() => now)
  const series = t.board.file({ kind: "task", title: "Keep dependencies up to date", workflow: "chore", repeat: { every: "1h", budget: { cost: 2, per: "day" } } }, "owner")
  const first = t.board.runRepeat(series.id)
  t.board.note("runner_stopped", { role: "builder", session: "s1", outcome: "neutral", record: first.id, diag: { cost: 2, card: first.id } })
  t.board.cancel(first.id, "done enough")
  now = new Date("2026-06-02T12:00:00.000Z")
  t.board.sweep()
  assert.equal(runsOf(t.board, series.id).length, 1)
  const blocked = viewsFromBoard(t.board, { now, view: "record", id: series.id }).record as { series: { reason: string; spend_period: { cost_usd: number; missing_cost: number; budget: number; per: string } } }
  assert.match(blocked.series.reason, /cap/)
  assert.equal(blocked.series.spend_period.cost_usd, 2)
  assert.equal(blocked.series.spend_period.missing_cost, 0)
  assert.equal(blocked.series.spend_period.per, "day")

  const loose = t.board.file({ kind: "task", title: "Unknown spend", workflow: "chore", repeat: { every: "1h", budget: { cost: 2, per: "day" } } }, "owner")
  const quiet = t.board.runRepeat(loose.id)
  t.board.note("runner_stopped", { role: "builder", session: "s2", outcome: "neutral", record: quiet.id, diag: { card: quiet.id } })
  t.board.cancel(quiet.id, "done enough")
  now = new Date("2026-06-02T13:00:00.000Z")
  t.board.sweep()
  assert.equal(runsOf(t.board, loose.id).length, 2)
  const shown = viewsFromBoard(t.board, { now, view: "record", id: loose.id }).record as { series: { spend_period: { cost_usd: number | null; missing_cost: number } } }
  assert.equal(shown.series.spend_period.missing_cost, 1)
  assert.equal(shown.series.spend_period.cost_usd, null)
  t.board.close()
})

test("three failed runs auto-pause the series and resume clears it", () => {
  let now = new Date("2026-06-01T00:00:00.000Z")
  const t = tmpBoard(() => now)
  const series = t.board.file({ kind: "task", title: "Keep dependencies up to date", workflow: "chore", repeat: { every: "1h" } }, "owner")
  for (let i = 0; i < 3; i++) {
    now = new Date(Date.parse("2026-06-01T00:00:00.000Z") + (i + 1) * 3600_000)
    if (i === 0) t.board.runRepeat(series.id)
    else t.board.sweep()
    assert.equal(runsOf(t.board, series.id).at(-1)!.status, "open")
    t.board.cancel(runsOf(t.board, series.id).at(-1)!.id, "no good")
    t.board.sweep()
  }
  assert.equal(t.board.get(series.id).repeat?.paused?.reason, "paused after 3 failed runs")
  assert.equal(t.board.get(series.id).repeat?.paused?.auto, true)
  const needs = viewsFromBoard(t.board, { now, view: "needs" }).needs as { items: { id: string; summary: string; commands: string[] }[] }
  const item = needs.items.find((row) => row.id === series.id)
  assert.ok(item)
  assert.match(item!.summary, /paused after 3 failed runs/)
  assert.ok(item!.commands.some((command) => command.includes(`openboard repeat resume ${series.id}`)))
  t.board.resumeRepeat(series.id)
  assert.equal(t.board.get(series.id).repeat?.paused, undefined)
  const after = viewsFromBoard(t.board, { now, view: "needs" }).needs as { items: { id: string }[] }
  assert.equal(after.items.some((row) => row.id === series.id), false)
  t.board.sweep()
  assert.equal(t.board.get(series.id).repeat?.paused, undefined)
  t.board.close()
})

test("repeat is owner-only and replays, and a journal without it stays unchanged", () => {
  const t = tmpBoard()
  const tool = TOOLS.find((row) => row.name === "board_file")!
  const refused = runTool(tool, t.board, { session: "s", model: "openai/gpt", agent: "planner" }, { kind: "task", title: "Nope", workflow: "chore", repeat: { every: "1d" } })
  assert.equal(refused.ok, false)
  assert.match(refused.text, /repeat_owner_only/)
  const task = t.board.file({ kind: "task", title: "Once", workflow: "chore" }, "owner")
  t.board.claim("builder", A, task.id)
  assert.equal((() => { try { t.board.submit(A.session, task.id, { fields: { repeat: { every: "1d" } } }) } catch (error) { return (error as BoardError).code } return "no_error" })(), "schema_invalid")
  const series = t.board.file({ kind: "task", title: "Keep", workflow: "chore", repeat: { every: "2d" } }, "owner")
  t.board.pauseRepeat(series.id)
  const snapshot = JSON.parse(JSON.stringify(t.board.snapshotState().state))
  t.board.close()
  const again = t.reopen()
  assert.deepEqual(again.get(series.id).repeat, { every: "2d", paused: snapshot.records.find((row: { id: string }) => row.id === series.id).repeat.paused })
  again.close()

  const plain = tmpBoard()
  const once = plain.board.file({ kind: "task", title: "Plain", workflow: "chore" }, "owner")
  assert.equal(plain.board.events.some((event) => Object.hasOwn(event.data, "repeat")), false)
  const before = JSON.parse(JSON.stringify(plain.board.snapshotState().state))
  plain.board.close()
  const replayed = plain.reopen()
  assert.equal(replayed.get(once.id).repeat, undefined)
  assert.deepEqual(JSON.parse(JSON.stringify(replayed.snapshotState().state)), before)
  replayed.close()
})

test("file and repeat commands deposit inbox items and refuse bad values", async () => {
  const held = rooted()
  held.board.close()
  const lines: string[] = []
  const code = await run(["file", "--kind", "task", "--title", "Keep dependencies up to date", "--workflow", "chore", "--every", "2d", "--until", "2026-12-31", "--max-runs", "4", "--budget", "12.5/week", "--run-workflow", "bug-fix", "--wait", "0"], held.root, (line) => lines.push(line), (line) => lines.push(line))
  assert.equal(code, 2, lines.join("\n"))
  const names = readdirSync(join(held.boardDir, "inbox")).filter((name) => name.endsWith(".json"))
  const item = JSON.parse(readFileSync(join(held.boardDir, "inbox", names[0]!), "utf8")) as { action: string; args: { repeat: unknown } }
  assert.equal(item.action, "file")
  assert.deepEqual(item.args.repeat, { every: "2d", until: "2026-12-31", max_runs: 4, budget: { cost: 12.5, per: "week" }, run_workflow: "bug-fix" })
  const writer = Board.open(held.logPath, loadConfig(held.boardDir))
  await drainInbox(writer, held.boardDir)
  const series = writer.records().find((record) => record.title === "Keep dependencies up to date")!
  assert.equal(series.repeat?.every, "2d")
  writer.close()

  const repeatLines: string[] = []
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "repeat", "pause", series.id, "--wait", "3"], { cwd: held.root })
  let out = ""
  child.stdout?.setEncoding("utf8")
  child.stderr?.setEncoding("utf8")
  child.stdout?.on("data", (chunk) => { out += chunk })
  child.stderr?.on("data", (chunk) => { out += chunk })
  for (let i = 0; i < 50; i++) {
    const waiting = readdirSync(join(held.boardDir, "inbox")).filter((name) => name.endsWith(".json"))
    if (waiting.length) break
    if (child.exitCode !== null) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const live = Board.open(held.logPath, loadConfig(held.boardDir))
  await drainInbox(live, held.boardDir)
  const exit = await new Promise<number>((resolve) => child.once("exit", (value) => resolve(value ?? 1)))
  assert.equal(exit, 0, out)
  assert.match(out, new RegExp(`^paused ${series.id}$`, "m"))
  assert.doesNotMatch(out, /\{"id"/)
  assert.equal(live.get(series.id).repeat?.paused?.auto, undefined)
  assert.ok(live.get(series.id).repeat?.paused?.reason)
  live.close()

  for (const args of [
    ["repeat", "resume", series.id, "--wait", "0"],
    ["repeat", "set", series.id, "--every", "3d", "--wait", "0"],
    ["repeat", "run", series.id, "--wait", "0"],
  ]) {
    const text: string[] = []
    const status = await run(args, held.root, (line) => text.push(line), (line) => text.push(line))
    assert.equal(status, 2, text.join("\n"))
  }
  const queued = readdirSync(join(held.boardDir, "inbox")).filter((name) => name.endsWith(".json")).sort()
  const ops = queued.map((name) => JSON.parse(readFileSync(join(held.boardDir, "inbox", name), "utf8")) as { action: string; args: { op: string; repeat?: { every?: string } } })
  assert.deepEqual(ops.map((row) => row.args.op), ["resume", "set", "run"])
  assert.equal(ops[1]!.args.repeat?.every, "3d")
  const applying = Board.open(held.logPath, loadConfig(held.boardDir))
  await drainInbox(applying, held.boardDir)
  assert.equal(applying.get(series.id).repeat?.paused, undefined)
  assert.equal(applying.get(series.id).repeat?.every, "3d")
  assert.equal(runsOf(applying, series.id).length, 1)
  const shown: string[] = []
  await run(["show", series.id], held.root, (line) => shown.push(line), (line) => shown.push(line))
  assert.match(shown.join("\n"), /3d/)
  const header = shown.find((line) => line.includes("workflow:")) ?? ""
  assert.match(header, /\bseries$/)
  assert.doesNotMatch(header, /step/)
  const said = async (args: string[]) => {
    const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), ...args], { cwd: held.root })
    let text = ""
    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", (chunk) => { text += chunk })
    child.stderr?.on("data", (chunk) => { text += chunk })
    for (let i = 0; i < 50; i++) {
      const waiting = readdirSync(join(held.boardDir, "inbox")).filter((name) => name.endsWith(".json"))
      if (waiting.length) break
      if (child.exitCode !== null) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    await drainInbox(applying, held.boardDir)
    const status = await new Promise<number>((resolve) => child.once("exit", (value) => resolve(value ?? 1)))
    return { status, text }
  }
  const pausedAgain = await said(["repeat", "pause", series.id, "--wait", "3"])
  assert.equal(pausedAgain.status, 0, pausedAgain.text)
  assert.match(pausedAgain.text, new RegExp(`^paused ${series.id}$`, "m"))
  const refusedRun = await said(["repeat", "run", series.id, "--wait", "3"])
  assert.equal(refusedRun.status, 1, refusedRun.text)
  assert.match(refusedRun.text, /repeat_blocked: paused by the owner\. Change the series/)
  const resumed = await said(["repeat", "resume", series.id, "--wait", "3"])
  assert.equal(resumed.status, 0, resumed.text)
  assert.match(resumed.text, new RegExp(`^resumed ${series.id}$`, "m"))
  const changed = await said(["repeat", "set", series.id, "--every", "4d", "--wait", "3"])
  assert.equal(changed.status, 0, changed.text)
  assert.match(changed.text, new RegExp(`^changed the schedule of ${series.id}$`, "m"))
  const open = runsOf(applying, series.id).find((record) => record.status === "open")
  if (open) applying.cancel(open.id, "done enough")
  const ran = await said(["repeat", "run", series.id, "--wait", "3"])
  assert.equal(ran.status, 0, ran.text)
  assert.match(ran.text, new RegExp(`^filed T-\\d+ as the next run of ${series.id}$`, "m"))
  const filed = await said(["file", "--kind", "task", "--title", "Nightly", "--workflow", "chore", "--every", "1d", "--wait", "3"])
  assert.equal(filed.status, 0, filed.text)
  assert.match(filed.text, /^filed T-\d+ · task “Nightly” · series$/m)
  assert.doesNotMatch(filed.text, /next |builder\.|step:/)
  const listed: string[] = []
  await run(["list"], held.root, (line) => listed.push(line), (line) => listed.push(line))
  assert.match(listed.join("\n"), new RegExp(`${series.id}.*series`))
  applying.close()

  const bad: string[] = []
  const refused = await run(["file", "--kind", "task", "--title", "Bad", "--every", "2m", "--wait", "0"], held.root, (line) => bad.push(line), (line) => bad.push(line))
  assert.equal(refused, 1)
  assert.match(bad.join("\n"), /1h/)
  const hint: string[] = []
  const budget = await run(["repeat", "set", series.id, "--budget", "0/day", "--wait", "0"], held.root, (line) => hint.push(line), (line) => hint.push(line))
  assert.equal(budget, 1)
  assert.match(hint.join("\n"), /day\|week\|month|usd/)
})

test("views expose the series, ongoing rows and run numbers, and the action is validated", async () => {
  let now = new Date("2026-06-02T00:00:00.000Z")
  const t = tmpBoard(() => now)
  const series = t.board.file({ kind: "task", title: "Keep dependencies up to date", workflow: "chore", repeat: { every: "1d", budget: { cost: 5, per: "week" } } }, "owner")
  const run = t.board.runRepeat(series.id)
  const record = viewsFromBoard(t.board, { now, view: "record", id: series.id }).record as { series: { every: string; runs: number; next_due: string; open_run: string; spend_period: { budget: number; per: string } } }
  assert.equal(record.series.every, "1d")
  assert.equal(record.series.runs, 1)
  assert.equal(record.series.open_run, run.id)
  assert.equal(record.series.next_due, "2026-06-03T00:00:00.000Z")
  assert.equal(record.series.spend_period.budget, 5)
  assert.equal(record.series.spend_period.per, "week")
  const board = viewsFromBoard(t.board, { now, view: "board", kind: "task" }).board as { ongoing: { id: string; runs: number }[]; columns: { cards: { id: string; series?: string; run?: number }[] }[] }
  assert.equal(board.ongoing[0]?.id, series.id)
  const card = board.columns.flatMap((column) => column.cards).find((item) => item.id === run.id)
  assert.equal(card?.series, series.id)
  assert.equal(card?.run, 1)
  const got = JSON.parse(runTool(TOOLS.find((row) => row.name === "board_get")!, t.board, { session: "s", model: "m", agent: "owner" }, { id: series.id }).text) as { repeat: { every: string }; series: { runs: number } }
  assert.equal(got.repeat.every, "1d")
  assert.equal(got.series.runs, 1)
  const ok = actionFrom({ action: "repeat", id: series.id, op: "pause" })
  assert.equal("error" in ok, false)
  assert.equal("error" in actionFrom({ action: "repeat", id: series.id, op: "later" }), true)
  const filed = actionFrom({ action: "file", kind: "task", title: "Keep", repeat: { every: "1d" } })
  assert.equal("error" in filed, false)
  if (!("error" in filed)) assert.deepEqual(filed.args.repeat, { every: "1d" })
  assert.equal("error" in actionFrom({ action: "file", kind: "task", title: "Keep", repeat: { every: "2m" } }), true)
  t.board.close()

  const held = rooted()
  held.board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: held.root, host: "127.0.0.1", port: 0, write: true })
  try {
    const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const payload = JSON.stringify({ action: "repeat", id: "T-1", op: "nope" })
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST", headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}`, origin: `http://127.0.0.1:${web.port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) } }, (response) => {
        let body = ""
        response.setEncoding("utf8")
        response.on("data", (chunk) => { body += chunk })
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }))
      })
      req.on("error", reject)
      req.end(payload)
    })
    assert.equal(res.status, 400)
    assert.match(res.body, /invalid/)
  } finally {
    await web.close()
  }
})
