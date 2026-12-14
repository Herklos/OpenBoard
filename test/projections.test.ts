import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"
import { A, B, PASS, ROOT, approvedSpecAndTask, doneTask, tmp, tmpBoard, tmpProject } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { writeAtomic } from "../src/install.ts"
import { Projections, compareProjections, projectionFiles, snapshotOf } from "../src/projections.ts"

const tree = (dir: string) => {
  const out: Record<string, string> = {}
  for (const sub of ["records", "state"]) if (existsSync(join(dir, sub))) for (const f of readdirSync(join(dir, sub))) if (f !== "status.json") out[`${sub}/${f}`] = readFileSync(join(dir, sub, f), "utf8")
  if (existsSync(join(dir, "BOARD.md"))) out["BOARD.md"] = readFileSync(join(dir, "BOARD.md"), "utf8")
  return out
}
const front = (text: string) => {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text)
  assert.ok(m, "front matter")
  return parse(m[1]!) as Record<string, unknown>
}
const busy = (t: ReturnType<typeof tmpBoard>) => {
  const p = new Projections(t.dir, t.board)
  p.attach()
  const id = doneTask(t, "Bound retries")
  const s = t.board.file({ kind: "spec_row", title: "Second row", body: "details" }, "planner")
  t.board.claim("planner", { session: "s-p2", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.tag(id, { add: ["urgent"] }, "owner")
  return { p, id, s }
}

test("deleting every projection and rebuilding gives the same bytes", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  new Projections(join(p.dir, ".board"), board).attach()
  const s = board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  board.submit("s-plan", s.id, { summary: "draft" })
  board.close()
  const b = join(p.dir, ".board")
  const before = tree(b)
  assert.ok(before["BOARD.md"] && before[`records/${s.id}.md`] && before["state/snapshot.json"])
  const log = readFileSync(p.log)
  for (const d of ["records", "state"]) rmSync(join(b, d), { recursive: true, force: true })
  rmSync(join(b, "BOARD.md"))
  const r = p.cli(["rebuild"])
  assert.equal(r.code, 0, r.out)
  assert.deepEqual(tree(b), before)
  assert.deepEqual(readFileSync(p.log), log)
})

test("an unchanged journal verifies in another time zone", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2026-12-12T10:00:00.000Z"))
  new Projections(join(p.dir, ".board"), board).attach()
  board.note("runner_suspended", { role: "planner", until: "2026-12-12T18:50:00.000Z", failures: 3, cause: { kind: "quota", message: "slow" } })
  board.file({ kind: "spec_row", title: "Queued" }, "planner")
  board.close()
  const zone = process.env.TZ
  process.env.TZ = "Europe/Paris"
  try {
    const replay = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    assert.deepEqual(compareProjections(join(p.dir, ".board"), replay), [])
    replay.close()
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})

test("a filed history line names only the role; a claim keeps family and model", () => {
  const t = tmpBoard(() => new Date("2026-01-01T00:00:00Z"))
  new Projections(t.dir, t.board).attach()
  const s = t.board.file({ kind: "spec_row", title: "X" }, "owner")
  const filed = readFileSync(join(t.dir, `records/${s.id}.md`), "utf8")
  assert.match(filed, /\*\*filed\*\* by owner\n/)
  assert.doesNotMatch(filed, /undefined|\(,/ )
  t.board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  const claimed = readFileSync(join(t.dir, `records/${s.id}.md`), "utf8")
  assert.match(claimed, /by planner \(anthropic, anthropic\/claude-opus-5-5\)/)
  t.board.close()
  const snap = Board.openReadOnly(t.logPath, t.board.config)
  const full = Board.openReadOnly(t.logPath, t.board.config, undefined, false)
  assert.deepEqual(projectionFiles(snap), projectionFiles(full))
  snap.close(); full.close()
})

test("a format 2 snapshot written by f266330 matches a full replay, including events filed afterwards", () => {
  // Fixtures written by f266330: three journal events and their format 2 snapshot; filed has no by.
  const t = tmpBoard(() => new Date("2026-01-01T00:00:00Z"))
  t.board.close()
  cpSync(join(ROOT, "test/fixtures/f266330/events.ndjson"), t.logPath)
  mkdirSync(join(t.dir, "state"), { recursive: true })
  cpSync(join(ROOT, "test/fixtures/f266330/snapshot.json"), join(t.dir, "state/snapshot.json"))
  const snap = t.reopen()
  assert.ok(snap.fromSnapshot > 0)
  const full = Board.openReadOnly(t.logPath, snap.config, () => new Date("2026-01-01T00:00:00Z"), false)
  assert.equal(full.fromSnapshot, 0)
  assert.deepEqual(projectionFiles(snap), projectionFiles(full))
  full.close()
  snap.file({ kind: "spec_row", title: "Retry bound" }, "owner")
  snap.claim("planner", { session: "s-new", model: "anthropic/claude-opus-5-5", agent: "planner" })
  snap.close()
  const again = t.reopen()
  const replay = Board.openReadOnly(t.logPath, again.config, () => new Date("2026-01-01T00:00:00Z"), false)
  assert.ok(again.fromSnapshot > 0)
  assert.deepEqual(projectionFiles(again), projectionFiles(replay))
  assert.doesNotMatch(Object.values(projectionFiles(again)).join("\n"), /undefined/)
  again.close()
  replay.close()
})

test("a format 2 snapshot of a journal with no by on filed reloads like a full replay", () => {
  const t = tmpBoard()
  new Projections(t.dir, t.board).attach()
  t.board.file({ kind: "spec_row", title: "before by" })
  t.board.close()
  const snap = Board.openReadOnly(t.logPath, t.board.config)
  const full = Board.openReadOnly(t.logPath, t.board.config, undefined, false)
  assert.ok(snap.fromSnapshot > 0)
  assert.equal(full.fromSnapshot, 0)
  assert.deepEqual(projectionFiles(snap), projectionFiles(full))
  assert.doesNotMatch(Object.values(projectionFiles(full)).join("\n"), /undefined/)
  snap.close(); full.close()
})

test("projections are the same after a full replay and after a start from a snapshot", () => {
  const t = tmpBoard()
  const { p } = busy(t)
  t.board.close()
  const b2 = t.reopen()
  b2.file({ kind: "spec_row", title: "after the snapshot" }, "planner")
  b2.close()
  const snap = Board.openReadOnly(t.logPath, t.board.config, undefined, true)
  const full = Board.openReadOnly(t.logPath, t.board.config, undefined, false)
  assert.equal(full.fromSnapshot, 0)
  assert.ok(snap.fromSnapshot > 0 && snap.fromSnapshot < snap.events.length, `restored from ${snap.fromSnapshot} of ${snap.events.length}`)
  assert.deepEqual(projectionFiles(snap), projectionFiles(full))
  assert.equal(snapshotOf(snap), snapshotOf(full))
  assert.equal(p.failures, 0)
})

test("a snapshot that is corrupt, tampered or from another journal is ignored", () => {
  const t = tmpBoard()
  busy(t)
  t.board.close()
  const path = join(t.dir, "state/snapshot.json")
  const good = readFileSync(path, "utf8")
  const expected = projectionFiles(Board.openReadOnly(t.logPath, t.board.config, undefined, false))
  const check = (name: string) => {
    const b = Board.openReadOnly(t.logPath, t.board.config)
    assert.equal(b.fromSnapshot, 0, name)
    assert.deepEqual(projectionFiles(b), expected, name)
  }
  assert.equal(Board.openReadOnly(t.logPath, t.board.config).fromSnapshot > 0, true)
  const doc = JSON.parse(good)
  const variants: Record<string, string> = {
    garbage: "not json {",
    truncated: good.slice(0, good.length / 2),
    "wrong hash": JSON.stringify({ ...doc, hash: "0".repeat(64) }),
    "past the end": JSON.stringify({ ...doc, seq: doc.seq + 50 }),
    "edited state": good.replace(/Bound retries/, "Edited title"),
    "no state": JSON.stringify({ ...doc, state: null }),
    empty: "",
  }
  for (const [name, text] of Object.entries(variants)) {
    writeFileSync(path, text)
    check(name)
  }
  const other = tmpBoard()
  busy(other)
  other.board.close()
  writeFileSync(path, readFileSync(join(other.dir, "state/snapshot.json"), "utf8"))
  check("another journal")
  rmSync(path)
  check("absent")
})

test("a failing projection write never fails the board, is counted, and the next commit regenerates", () => {
  const t = tmpBoard()
  let fail = false
  const p = new Projections(t.dir, t.board, (path, data) => {
    if (fail && path.includes("records")) throw new Error("EROFS: read-only file system")
    writeAtomic(path, data)
  })
  p.attach()
  const { task } = approvedSpecAndTask(t)
  const id = task.id
  fail = true
  t.board.claim("builder", A)
  t.board.submit(A.session, id, { evidence: PASS })
  assert.equal(t.board.get(id).run.phase, "queued")
  assert.ok(p.failures > 0)
  assert.equal(JSON.parse(readFileSync(join(t.dir, "state/status.json"), "utf8")).healthy, false)
  assert.doesNotMatch(readFileSync(join(t.dir, `records/${id}.md`), "utf8"), /submitted/)
  fail = false
  const counted = p.failures
  t.board.claim("reviewer", B)
  t.board.verify(B.session, id, { verdict: "accept" })
  assert.equal(p.failures, counted)
  const files = projectionFiles(t.board)
  for (const [name, text] of Object.entries(files)) assert.equal(readFileSync(join(t.dir, name), "utf8"), text, name)
  const status = JSON.parse(readFileSync(join(t.dir, "state/status.json"), "utf8"))
  assert.equal(status.healthy, true)
  assert.equal(status.failures, counted)
})

test("a read-only projection folder does not break claim or submit", { skip: process.getuid?.() === 0 && "needs a non-root user" }, () => {
  const t = tmpBoard()
  const p = new Projections(t.dir, t.board)
  p.attach()
  const id = approvedSpecAndTask(t).task.id
  chmodSync(join(t.dir, "records"), 0o500)
  try {
    t.board.claim("builder", A)
    t.board.submit(A.session, id, { evidence: PASS })
    assert.ok(p.failures > 0)
    assert.equal(t.board.get(id).run.pos, 1)
  } finally {
    chmodSync(join(t.dir, "records"), 0o700)
  }
})

test("projections carry what the state holds: links, tags, fields, domain, history with who, verdicts and evidence", () => {
  const t = tmpBoard()
  const { id } = busy(t)
  const rec = readFileSync(join(t.dir, `records/${id}.md`), "utf8")
  const fm = front(rec)
  assert.equal(fm.id, id)
  assert.equal(fm.kind, "task")
  assert.equal(fm.title, "Bound retries")
  assert.equal(fm.status, "done")
  assert.equal(fm.phase, "done")
  assert.equal(fm.workflow, "coding-task")
  assert.deepEqual(fm.tags, ["urgent"])
  assert.deepEqual(fm.cites, ["S-1"])
  assert.ok(Array.isArray(fm.links) && Object.hasOwn(fm, "fields") && Object.hasOwn(fm, "domain"))
  assert.match(String(fm.created), /^\d{4}-/)
  assert.match(rec, /claimed/)
  assert.match(rec, /submitted/)
  assert.match(rec, /accepted/)
  assert.match(rec, /builder/)
  assert.match(rec, /openai/)
  assert.match(rec, /"check":"npm test"/)
  const board = readFileSync(join(t.dir, "BOARD.md"), "utf8")
  assert.match(board, new RegExp(`${id}`))
  assert.match(board, /Second row/)
})

test("a reject shows its reason, a lease its expiry, and BOARD.md puts what waits for you first", () => {
  const t = tmpBoard(() => new Date("2026-12-09T10:00:00Z"))
  new Projections(t.dir, t.board).attach()
  const { s, task } = approvedSpecAndTask(t)
  t.board.claim("builder", A)
  t.board.submit(A.session, task.id, { evidence: PASS })
  t.board.claim("reviewer", B)
  t.board.verify(B.session, task.id, { verdict: "reject", reason: "criterion 2 fails: no bound" })
  t.board.claim("builder", A)
  const rec = readFileSync(join(t.dir, `records/${task.id}.md`), "utf8")
  assert.match(rec, /rejected/)
  assert.match(rec, /criterion 2 fails: no bound/)
  const b = readFileSync(join(t.dir, "BOARD.md"), "utf8")
  assert.match(b, /2026-12-09T10:40:00\.000Z/)
  const iNeeds = b.indexOf("Needs you"), iTable = b.indexOf("## Leases")
  assert.ok(iNeeds >= 0 && iNeeds < iTable)
  const needs = b.slice(iNeeds, iTable)
  assert.ok(!needs.includes(task.id))
  const x = t.board.file({ kind: "spec_row", title: "needs a decision" }, "planner")
  t.board.claim("planner", { session: "s-p4", model: "anthropic/claude-opus-5-5", agent: "planner" })
  t.board.submit("s-p4", x.id, { summary: "draft" })
  t.board.claim("reviewer", { session: "s-r2", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  t.board.verify("s-r2", x.id, { verdict: "accept" })
  const after = readFileSync(join(t.dir, "BOARD.md"), "utf8")
  const waiting = after.slice(after.indexOf("Needs you"), after.indexOf("## Leases"))
  assert.ok(waiting.includes(x.id))
})

test("titles and bodies with YAML, front matter, headings, pipes and newlines stay data", () => {
  const t = tmpBoard()
  new Projections(t.dir, t.board).attach()
  const title = 'a: "b"\n---\nid: HACKED\n| x | y |\n# H\u2028u'
  const body = "---\nkind: evil\nstatus: done\n---\n## Step history\n1. fake\n\r\n```\n!!js/function 'x'"
  const r = t.board.file({ kind: "spec_row", title, body }, "planner")
  const text = readFileSync(join(t.dir, `records/${r.id}.md`), "utf8")
  const fm = front(text)
  assert.equal(fm.id, r.id)
  assert.equal(fm.title, title)
  assert.equal(fm.status, "open")
  assert.equal(fm.kind, "spec_row")
  assert.equal((text.match(/^---$/gm) ?? []).length, 2, "no line of the body or title can open or close front matter")
  assert.equal((text.match(/^## Step history$/gm) ?? []).length, 1)
  const board = readFileSync(join(t.dir, "BOARD.md"), "utf8")
  const row = board.split("\n").filter((l) => l.includes(r.id) && l.startsWith("|"))
  assert.equal(row.length, 1)
  const cells = (line: string) => line.replace(/\\\|/g, "").split("|").length
  assert.equal(cells(row[0]!), cells(board.split("\n").find((l) => l.startsWith("| ID"))!))
  assert.ok(!board.split("\n").some((l) => l.startsWith("id: HACKED")))
})

test("no projection holds text that is not in the state", () => {
  const t = tmpBoard()
  process.env.OPENBOARD_TEST_SECRET = "hunter2-secret-value"
  try {
    busy(t)
    const files = { ...projectionFiles(t.board), "state/snapshot.json": snapshotOf(t.board) }
    for (const [name, text] of Object.entries(files)) {
      assert.ok(!text.includes("hunter2"), name)
      if (name.startsWith("records/") || name === "BOARD.md") assert.ok(!text.includes("s-builder") && !text.includes("s-review"), `${name} has no session id`)
    }
    assert.ok(!JSON.stringify(Object.values(files)).includes(t.dir))
  } finally {
    delete process.env.OPENBOARD_TEST_SECRET
  }
})

test("rebuild, export and verify read the journal and never write it", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const s = b.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  b.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" })
  b.submit("s-plan", s.id, { summary: "draft" })
  b.close()
  const log = readFileSync(p.log)
  assert.equal(p.cli(["verify"]).code, 0)
  assert.equal(p.cli(["rebuild"]).code, 0)
  const out = join(tmp(), "snap")
  const e = p.cli(["export", out])
  assert.equal(e.code, 0, e.out)
  assert.deepEqual(readdirSync(out).sort(), ["BOARD.md", "records"])
  assert.equal(readFileSync(join(out, "BOARD.md"), "utf8"), readFileSync(join(p.dir, ".board/BOARD.md"), "utf8"))
  assert.equal(readFileSync(join(out, `records/${s.id}.md`), "utf8"), readFileSync(join(p.dir, `.board/records/${s.id}.md`), "utf8"))
  assert.equal(p.cli(["export"]).code, 1)
  assert.equal(p.cli(["export", join(p.dir, ".board/log")]).code, 1)
  const v = p.cli(["verify"])
  assert.equal(v.code, 0, v.out)
  assert.match(v.out, /projections ok/)
  const file = join(p.dir, `.board/records/${s.id}.md`)
  writeFileSync(file, readFileSync(file, "utf8") + "edited\n")
  const edited = readFileSync(file)
  const bad = p.cli(["verify"])
  assert.equal(bad.code, 1)
  assert.match(bad.out, new RegExp(`records/${s.id}\\.md`))
  assert.deepEqual(readFileSync(file), edited, "verify does not fix")
  assert.deepEqual(readFileSync(p.log), log)
  rmSync(join(p.dir, ".board/BOARD.md"))
  assert.equal(p.cli(["verify"]).code, 1, "the edited file is still reported")
  mkdirSync(join(p.dir, ".board/records"), { recursive: true })
  writeFileSync(join(p.dir, ".board/records/Z-9.md"), "stale")
  assert.match(p.cli(["verify"]).out, /Z-9/)
  assert.equal(p.cli(["rebuild"]).code, 0)
  assert.ok(!existsSync(join(p.dir, ".board/records/Z-9.md")))
  assert.equal(p.cli(["verify"]).code, 0)
})

test("doctor shows projection write failures", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  new Projections(join(p.dir, ".board"), board, (path, data) => {
    if (path.includes("records")) throw new Error("EROFS")
    writeAtomic(path, data)
  }).attach()
  board.file({ kind: "spec_row", title: "x" }, "planner")
  board.close()
  const d = p.cli(["doctor"])
  assert.match(d.out, /projections: .*[1-9]\d* write failure/)
  assert.equal(p.cli(["rebuild"]).code, 0)
})

test("a long approval summary never reaches the Needs you line, which stays one bounded line with the command", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")), () => new Date("2026-12-09T10:00:00Z"))
  new Projections(join(p.dir, ".board"), board).attach()
  const { task } = approvedSpecAndTask({ dir: join(p.dir, ".board"), logPath: p.log, board, reopen: () => board })
  board.claim("builder", A)
  const summary = `${"a".repeat(100)}  \n\n${"b".repeat(696)}`
  assert.equal(summary.length, 800)
  board.requestApproval(A.session, task.id, summary)
  board.close()
  const detailOf = () => {
    const md = readFileSync(join(p.dir, ".board/BOARD.md"), "utf8")
    const needs = md.slice(md.indexOf("## Needs you"), md.indexOf("## Leases"))
    const line = needs.split("\n").find((item) => item.includes(task.id))
    assert.ok(line)
    const detail = line.slice(line.indexOf(" — ") + 3)
    assert.equal(detail.includes("\n"), false)
    return detail
  }
  const detail = detailOf()
  assert.ok(detail.length <= 240)
  assert.equal(detail.includes("bbbb"), false)
  assert.ok(detail.includes(`/requeue ${task.id}`))
  const expected = detail
  assert.equal(front(readFileSync(join(p.dir, `.board/records/${task.id}.md`), "utf8")).waiting_for_you, summary)
  const show = p.cli(["show", task.id])
  assert.equal(show.code, 0, show.out)
  assert.ok(show.out.includes(summary))
  assert.equal(p.cli(["rebuild"]).code, 0)
  assert.equal(p.cli(["verify"]).code, 0)
  assert.equal(detailOf(), expected)
})

test("init ignores the generated projections in git", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const ig = readFileSync(join(p.dir, ".gitignore"), "utf8").split("\n")
  for (const l of [".board/state/", ".board/records/", ".board/BOARD.md"]) assert.ok(ig.includes(l), l)
})
