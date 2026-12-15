import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { A, codeOf, doneTask, openTask, tmpBoard } from "./helpers.ts"
import { loadConfig } from "../src/config.ts"
import { run } from "../src/cli.ts"
import { EventLog } from "../src/events.ts"
import { deposit, drainInbox } from "../src/inbox.ts"
import { actionFrom } from "../src/actions.ts"
import { Board } from "../src/store.ts"
import { TOOLS, runTool } from "../src/tools.ts"
import { viewsFromBoard } from "../src/views.ts"
import { rollup } from "../src/rollup.ts"
import { resolveRelation } from "../src/relations.ts"
import { recordUsage } from "../src/stats.ts"

const ideas = (t: ReturnType<typeof tmpBoard>, n = 3) => Array.from({ length: n }, (_, i) => t.board.file({ kind: "idea", title: `idea ${i + 1}` }, "roadmapper").id)

function refusal(fn: () => unknown): { code?: string; message?: string; next?: string } {
  try { fn() } catch (e) { return e as { code?: string; message?: string; next?: string } }
  assert.fail("no refusal")
}

function cliProject() {
  const dir = mkdtempSync(join(tmpdir(), "openboard-rel-"))
  const boardDir = join(dir, ".board")
  cpSync(new URL("../templates/board", import.meta.url).pathname, boardDir, { recursive: true })
  mkdirSync(join(boardDir, "domains"), { recursive: true })
  for (const domain of ["engineering", "projects"]) {
    const base = new URL(`../templates/domains/${domain}`, import.meta.url).pathname
    cpSync(join(base, "workflows"), join(boardDir, "workflows"), { recursive: true })
    cpSync(join(base, "domain.yaml"), join(boardDir, "domains", `${domain}.yaml`))
  }
  mkdirSync(join(boardDir, "log"), { recursive: true })
  const logPath = join(boardDir, "log", "events.ndjson")
  const board = Board.open(logPath, loadConfig(boardDir))
  const lines: string[] = []
  const errors: string[] = []
  const cli = (args: string[]) => run(args, dir, (s) => lines.push(s), (s) => errors.push(s))
  return { dir, boardDir, logPath, board, lines, errors, cli, text: () => lines.join("\n"), err: () => errors.join("\n"), clear: () => { lines.length = 0; errors.length = 0 } }
}

test("a part_of cycle is refused and the first link stays", () => {
  const t = tmpBoard()
  const [a, b] = ideas(t, 2)
  t.board.link(a!, { type: "part_of", target: b! }, "roadmapper")
  const refused = refusal(() => t.board.link(b!, { type: "part_of", target: a! }, "roadmapper"))
  assert.equal(refused.code, "hierarchy_cycle")
  assert.ok(refused.next)
  assert.deepEqual(t.board.get(a!).links, [{ type: "part_of", target: b }])
  assert.deepEqual(t.board.get(b!).links, [])
})

test("a second parent is refused unless replace unlinks the old one first", () => {
  const t = tmpBoard()
  const [a, b, c] = ideas(t)
  t.board.link(a!, { type: "part_of", target: b! }, "roadmapper")
  const refused = refusal(() => t.board.link(a!, { type: "part_of", target: c! }, "roadmapper"))
  assert.equal(refused.code, "parent_exists")
  assert.ok(refused.next)
  assert.deepEqual(t.board.get(a!).links, [{ type: "part_of", target: b }])
  const before = t.board.events.length
  t.board.link(a!, { type: "part_of", target: c! }, "roadmapper", { replace: true })
  assert.deepEqual(t.board.events.slice(before).map((e) => e.type), ["unlinked", "linked"])
  assert.deepEqual(t.board.get(a!).links, [{ type: "part_of", target: c }])
  const links = t.board.list().map((r) => [r.id, r.links])
  t.board.close()
  assert.deepEqual(t.reopen().list().map((r) => [r.id, r.links]), links)
})

test("depends_on between a record and an ancestor or descendant is refused", () => {
  const t = tmpBoard()
  const [a, b, c] = ideas(t)
  t.board.link(a!, { type: "part_of", target: b! }, "roadmapper")
  t.board.link(b!, { type: "part_of", target: c! }, "roadmapper")
  const linked = (relation: string, source: string, target: string) => {
    const stored = resolveRelation(relation, source, target)
    return () => t.board.link(stored.id, { type: stored.type, target: stored.target }, "roadmapper")
  }
  for (const call of [
    linked("depends_on", a!, c!),
    linked("depends_on", c!, a!),
    linked("blocked-by", a!, b!),
    linked("blocks", b!, a!),
  ]) {
    const refused = refusal(call)
    assert.equal(refused.code, "hierarchy_block_conflict")
    assert.ok(refused.next)
  }
  assert.deepEqual(t.board.get(a!).links, [{ type: "part_of", target: b }])
  assert.deepEqual(t.board.get(c!).links, [])
})

test("blocks stores depends_on on the other record and checks that record's role", () => {
  const t = tmpBoard()
  const idea = ideas(t, 1)[0]!
  const task = openTask(t)
  const link = TOOLS.find((tool) => tool.name === "board_link")!
  const denied = runTool(link, t.board, { session: "x", model: "", agent: "roadmapper" }, { id: idea, relation: "blocks", target: task })
  assert.equal(JSON.parse(denied.text).error, "link_not_permitted")
  assert.equal(t.board.get(task).links.length, 0)
  const ok = runTool(link, t.board, { session: "y", model: "", agent: "owner" }, { id: idea, relation: "blocks", target: task })
  assert.equal(ok.ok, true)
  assert.deepEqual(t.board.get(task).links, [{ type: "depends_on", target: idea }])
  assert.ok(t.board.linksOf(idea).some((row) => row.type === "blocks" && row.target === task))
})

test("duplicates show on the other end, are not claimable, and close cancels with a note", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const other = ideas(t, 1)[0]!
  const task = openTask(t)
  t.board.link(task, { type: "duplicates", target: other }, "builder")
  assert.ok(t.board.linksOf(other).some((row) => row.type === "duplicated_by" && row.target === task))
  assert.deepEqual(t.board.claim("builder", { ...A, session: "dup" }), { none: true })
  t.board.unlink(task, { type: "duplicates", target: other }, "owner")
  const item = deposit(boardDir, "link", { id: task, relation: "duplicates", target: other, close: true })
  await drainInbox(t.board, boardDir)
  assert.equal(item.item.action, "link")
  assert.equal(t.board.get(task).status, "cancelled")
  assert.equal(t.board.get(task).run.reason, `duplicate of ${other}`)
  assert.ok(t.board.get(task).links.some((link) => link.type === "duplicates" && link.target === other))
})

test("close on a link cancels only when the relation is duplicates", async () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const other = ideas(t, 1)[0]!
  const task = openTask(t)
  deposit(boardDir, "link", { id: task, relation: "relates", target: other, close: true })
  await drainInbox(t.board, boardDir)
  assert.notEqual(t.board.get(task).status, "cancelled")
  assert.deepEqual(t.board.get(task).links, [])
  const rejected = readdirSync(join(boardDir, "inbox", "rejected")).find((name) => name.endsWith(".json"))
  assert.ok(rejected)
  const body = JSON.parse(readFileSync(join(boardDir, "inbox", "rejected", rejected!), "utf8"))
  assert.equal(body.error.code, "close_requires_duplicates")
})

test("rollup counts leaves, sums known cost, and a cyclic journal still replays", () => {
  const t = tmpBoard()
  const epic = t.board.file({ kind: "epic", title: "Epic", fields: { acceptance: "ok" } }, "roadmapper").id
  const milestone = t.board.file({ kind: "milestone", title: "M", fields: { date: "2026-07-01" } }, "roadmapper").id
  const done = doneTask(t, "done task")
  const open = openTask(t, "open task")
  const idea = ideas(t, 1)[0]!
  t.board.link(milestone, { type: "part_of", target: epic }, "owner")
  t.board.link(done, { type: "part_of", target: milestone }, "owner")
  t.board.link(open, { type: "part_of", target: milestone }, "owner")
  t.board.link(open, { type: "depends_on", target: idea }, "builder")
  t.board.close()
  const log = EventLog.open(t.logPath)
  const ts = new Date().toISOString()
  log.append("runner_stopped", { record: done, role: "builder", session: "cost", diag: { cost: 1.5, tokens: { input: 10, output: 5 } } }, ts)
  log.append("runner_stopped", { record: open, role: "builder", session: "nocost", diag: { tokens: { input: 4 } } }, ts)
  log.close()
  const board = t.reopen()
  const usage = recordUsage(board.events)
  const summed = rollup(epic, board.records(), (id) => board.records().find((r) => r.id === id), usage, () => "queued", 200)
  assert.equal(summed.percent, 50)
  assert.equal(summed.done, 1)
  assert.equal(summed.total, 2)
  assert.equal(summed.byStatus.done, 1)
  assert.equal(summed.byStatus.open, 1)
  assert.equal(summed.byColumn.queued, 2)
  assert.equal(summed.cost_usd, 1.5)
  assert.equal(summed.tokens, 19)
  assert.equal(summed.missing_cost, 1)
  assert.equal(summed.open_blockers, 1)
  assert.notEqual(summed.cost_usd, 0)

  const old = tmpBoard()
  const [a, b, c] = ideas(old)
  old.board.close()
  const raw = EventLog.open(old.logPath)
  const now = new Date().toISOString()
  raw.append("linked", { id: a, links: [{ type: "part_of", target: b }, { type: "part_of", target: c }] }, now)
  raw.append("linked", { id: b, links: [{ type: "part_of", target: a }] }, now)
  raw.close()
  const replayed = old.reopen()
  assert.equal(replayed.get(a!).links.length, 2)
  const again = rollup(a!, replayed.records(), (id) => replayed.records().find((r) => r.id === id), recordUsage(replayed.events), () => "queued", 50)
  assert.equal(typeof again.total, "number")
  const view = viewsFromBoard(replayed, { now: new Date(), view: "record", id: a })
  assert.equal(view.record.id, a)
  const tree = viewsFromBoard(board, { now: new Date(), view: "record", id: epic }).record as { rollup: { byColumn: Record<string, number> } }
  assert.equal(tree.rollup.byColumn.done, 1)
  assert.equal(tree.rollup.byColumn.queued, 1)
})

test("a task with one cite and no part_of is a child of its spec", () => {
  const t = tmpBoard()
  const task = openTask(t, "cited")
  const spec = t.board.get(task).cites[0]!
  const record = viewsFromBoard(t.board, { now: new Date(), view: "record", id: task }).record as { parent: { id: string } | null }
  assert.equal(record.parent?.id, spec)
  const specView = viewsFromBoard(t.board, { now: new Date(), view: "record", id: spec }).record as { children: { id: string }[]; rollup: { total: number } }
  assert.ok(specView.children.some((child) => child.id === task))
  assert.equal(specView.rollup.total, 1)
})

test("doctor warns on multi-parent and cycle records from an old journal", async () => {
  const p = cliProject()
  const a = p.board.file({ kind: "idea", title: "a" }, "owner").id
  const b = p.board.file({ kind: "idea", title: "b" }, "owner").id
  const c = p.board.file({ kind: "idea", title: "c" }, "owner").id
  p.board.close()
  const log = EventLog.open(p.logPath)
  const now = new Date().toISOString()
  log.append("linked", { id: a, links: [{ type: "part_of", target: b }, { type: "part_of", target: c }] }, now)
  log.append("linked", { id: b, links: [{ type: "part_of", target: a }] }, now)
  log.close()
  const code = await p.cli(["doctor"])
  const text = p.text()
  assert.match(text, new RegExp(`warn\\s+hierarchy:.*${a}`))
  assert.match(text, new RegExp(`warn\\s+hierarchy:.*cycle.*${a}`))
  assert.match(text, new RegExp(b))
  assert.equal(code === 0 || code === 1, true)
})

test("CLI link, unlink, file --parent, list and tree write inbox items a writer applies", async () => {
  const p = cliProject()
  const epic = p.board.file({ kind: "epic", title: "Epic", fields: { acceptance: "ok" } }, "owner").id
  const idea = p.board.file({ kind: "idea", title: "Idea" }, "owner").id
  const other = p.board.file({ kind: "idea", title: "Other" }, "owner").id
  p.clear()
  assert.equal(await p.cli(["link", idea, "parent", epic, "--wait", "0"]), 0)
  const waiting = readdirSync(join(p.boardDir, "inbox")).filter((name) => name.endsWith(".json"))
  assert.equal(waiting.length, 1)
  const body = JSON.parse(readFileSync(join(p.boardDir, "inbox", waiting[0]!), "utf8"))
  assert.equal(body.action, "link")
  assert.deepEqual(body.args, { id: idea, relation: "parent", target: epic })
  await drainInbox(p.board, p.boardDir)
  assert.deepEqual(p.board.get(idea).links, [{ type: "part_of", target: epic }])
  p.clear()
  assert.equal(await p.cli(["link", epic, "parent", idea, "--wait", "0"]), 0)
  await drainInbox(p.board, p.boardDir)
  const badName = readdirSync(join(p.boardDir, "inbox", "rejected")).find((name) => name.endsWith(".json"))!
  const bad = JSON.parse(readFileSync(join(p.boardDir, "inbox", "rejected", badName), "utf8"))
  assert.equal(bad.error.code, "hierarchy_cycle")
  assert.ok(bad.error.next)
  p.clear()
  assert.equal(await p.cli(["unlink", idea, "parent", epic, "--wait", "0"]), 0)
  const unlink = JSON.parse(readFileSync(join(p.boardDir, "inbox", readdirSync(join(p.boardDir, "inbox")).find((name) => name.endsWith(".json"))!), "utf8"))
  assert.equal(unlink.action, "unlink")
  await drainInbox(p.board, p.boardDir)
  assert.deepEqual(p.board.get(idea).links, [])
  p.clear()
  assert.equal(await p.cli(["file", "--kind", "idea", "--title", "Child", "--parent", epic, "--wait", "0"]), 0)
  const filed = JSON.parse(readFileSync(join(p.boardDir, "inbox", readdirSync(join(p.boardDir, "inbox")).find((name) => name.endsWith(".json"))!), "utf8"))
  assert.deepEqual(filed.args.links, [{ type: "part_of", target: epic }])
  await drainInbox(p.board, p.boardDir)
  p.board.link(other, { type: "depends_on", target: idea }, "owner")
  p.clear()
  assert.equal(await p.cli(["list", "--parent", epic]), 0)
  assert.match(p.text(), /Child/)
  p.clear()
  assert.equal(await p.cli(["list", "--blocked"]), 0)
  assert.match(p.text(), new RegExp(other))
  assert.doesNotMatch(p.text(), new RegExp(`^${idea} `, "m"))
  p.clear()
  assert.equal(await p.cli(["tree", epic]), 0)
  const child = p.board.records().find((record) => record.title === "Child")
  assert.match(p.text(), new RegExp(epic))
  assert.match(p.text(), new RegExp(child!.id))
  p.board.close()
})

test("record and board views expose the hierarchy and the action API accepts link", () => {
  const t = tmpBoard()
  const epic = t.board.file({ kind: "epic", title: "Epic", fields: { acceptance: "ok" } }, "roadmapper").id
  const milestone = t.board.file({ kind: "milestone", title: "M", fields: { date: "2026-07-01" } }, "roadmapper").id
  const task = openTask(t, "under")
  const idea = ideas(t, 1)[0]!
  t.board.link(milestone, { type: "part_of", target: epic }, "owner")
  t.board.link(task, { type: "part_of", target: milestone }, "owner")
  t.board.link(task, { type: "related_to", target: idea }, "builder")
  t.board.link(idea, { type: "duplicates", target: task }, "roadmapper")
  const record = viewsFromBoard(t.board, { now: new Date(), view: "record", id: task }).record as any
  assert.equal(record.parent.id, milestone)
  assert.deepEqual(record.ancestors.map((row: { id: string }) => row.id), [epic, milestone])
  assert.equal(record.ancestors[0].kind, "epic")
  assert.ok(record.relations.parent.some((row: { id: string }) => row.id === milestone))
  assert.ok(record.relations.related.some((row: { id: string }) => row.id === idea))
  assert.ok(record.relations.duplicated_by.some((row: { id: string }) => row.id === idea))
  assert.ok(record.relations.spec.some((row: { id: string }) => row.id === t.board.get(task).cites[0]))
  const parent = viewsFromBoard(t.board, { now: new Date(), view: "record", id: epic }).record as any
  assert.ok(parent.children.some((row: { id: string }) => row.id === milestone))
  assert.equal(parent.rollup.total >= 1, true)
  const board = viewsFromBoard(t.board, { now: new Date(), view: "board", kind: "task" }).board as any
  const card = board.columns.flatMap((column: { cards: { id: string; parent?: string; childCount?: number; progress?: { done: number; total: number } }[] }) => column.cards).find((row: { id: string }) => row.id === task)
  assert.equal(card.parent, milestone)
  const epicBoard = viewsFromBoard(t.board, { now: new Date(), view: "board", kind: "epic" }).board as any
  const epicCard = epicBoard.columns.flatMap((column: { cards: { id: string; childCount?: number; progress?: { total: number } }[] }) => column.cards).find((row: { id: string }) => row.id === epic)
  assert.ok(epicCard.childCount >= 1)
  assert.equal(typeof epicCard.progress.total, "number")
  const linked = actionFrom({ action: "link", id: task, relation: "parent", target: epic, replace: true })
  assert.deepEqual(linked, { action: "link", args: { id: task, relation: "parent", target: epic, replace: true } })
  const unlinked = actionFrom({ action: "unlink", id: task, relation: "relates", target: idea })
  assert.equal("error" in unlinked, false)
  assert.equal(actionFrom({ action: "link", id: task }).error, "invalid")
  assert.equal(actionFrom({ action: "unlink", relation: "parent" }).error, "invalid")
})
