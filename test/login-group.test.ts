import assert from "node:assert/strict"
import { test } from "node:test"
import { formatEvent, groupAuthSuspensions } from "../src/tail.ts"
import { sessionTitle } from "../src/notify.ts"
import { projectionFiles } from "../src/projections.ts"
import { statusData, statusText, waitingLine } from "../src/status.ts"
import { projectionFacts } from "../src/status.ts"
import { viewsFromBoard } from "../src/views.ts"
import { tmpBoard, tmpProject } from "./helpers.ts"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"

const cause = (provider: string) => ({ kind: "auth", message: provider, provider })

test("several roles paused for one provider are one login line", () => {
  const t = tmpBoard(() => new Date("2026-12-09T12:00:00Z"))
  for (const role of ["reviewer", "builder", "planner"]) {
    t.board.note("runner_suspended", {
      role, failures: 0, until: "2026-12-09T18:00:00.000Z", level: 5, cause: cause("xai"),
    })
  }
  t.board.note("runner_suspended", {
    role: "primary", failures: 0, until: "2026-12-09T18:00:00.000Z", level: 5, cause: cause("anthropic"),
  })
  const status = statusText(statusData(t.board, projectionFacts(t.board)))
  const grouped = status.split("\n").filter((line) => line.includes("(builder, planner, reviewer)"))
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0], "xai login expired or invalid: run `openboard login xai` (builder, planner, reviewer)")
  assert.match(status, /^builder: suspended/m)
  assert.match(status, /^planner: suspended/m)
  assert.match(status, /anthropic login expired or invalid: run `openboard login anthropic` \(primary\)/)
  const needs = (viewsFromBoard(t.board, { now: new Date("2026-12-09T12:00:00Z"), view: "needs" }).needs as { items: { id: string; title: string }[] }).items
  const login = needs.filter((item) => item.title.includes("login expired"))
  assert.equal(login.length, 2)
  assert.equal(login.find((item) => item.id === "login:xai")?.title, grouped[0])
  const activity = (viewsFromBoard(t.board, { now: new Date("2026-12-09T12:00:00Z"), view: "activity" }).activity as { events: { verb: string; detail: string }[] }).events
  const suspended = activity.filter((event) => event.verb === "runner_suspended" && event.detail.includes("xai"))
  assert.equal(suspended.length, 1)
  assert.match(suspended[0]!.detail, /\(builder, planner, reviewer\)/)
  const board = projectionFiles(t.board)["BOARD.md"]!
  const needsYou = board.split("## Needs you")[1]!.split("## ")[0]!
  assert.equal(needsYou.split("\n").filter((line) => line.includes("(builder, planner, reviewer)")).length, 1)
  const data = statusData(t.board, projectionFacts(t.board))
  data.runner = { state: "on", why: "on" }
  const title = sessionTitle(data, { records: 0, needsYou: 0 })
  assert.match(title, /xai login expired or invalid: run `openboard login xai` \(builder, planner, reviewer\)/)
  assert.equal(title.split("login expired").length - 1, 1)
  const shown = groupAuthSuspensions(t.board.events).filter((event) => event.type === "runner_suspended" && event.data.cause?.provider === "xai")
  assert.equal(shown.length, 1)
  assert.match(formatEvent(shown[0]!), /xai login expired or invalid: run `openboard login xai` \(builder, planner, reviewer\)/)
  t.board.close()
})

test("the up waiting line names one login for every role on that provider", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(p.dir + "/.board"), () => new Date("2026-12-12T18:00:00Z"))
  board.file({ kind: "spec_row", title: "Queued" }, "planner")
  for (const role of ["planner", "builder"]) {
    board.note("runner_suspended", { role, until: "2026-12-12T18:50:00.000Z", failures: 0, level: 5, cause: cause("xai") })
  }
  const line = waitingLine(p.dir, p.log, new Date("2026-12-12T18:00:00Z"))
  board.close()
  assert.match(line ?? "", /xai login expired or invalid: run `openboard login xai` \(builder, planner\)/)
  assert.equal((line ?? "").split("login expired").length - 1, 1)
})
