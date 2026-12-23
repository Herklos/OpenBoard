import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import http from "node:http"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { actionFrom } from "../src/actions.ts"
import { run } from "../src/cli.ts"
import { loadConfig } from "../src/config.ts"
import { bareTaskWarning } from "../src/guards.ts"
import { applyItem, drainInbox, type InboxItem } from "../src/inbox.ts"
import { composerPayload } from "../src/web/app/composer/payload.ts"
import { Board, BoardError } from "../src/store.ts"
import { runTool, TOOLS } from "../src/tools.ts"
import { viewsFromBoard } from "../src/views.ts"
import { A, B, PASS, ROOT, tmp, tmpBoard, tmpProject, waitForInbox } from "./helpers.ts"

const PLAN = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }
const CRIT = { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }
const WARNING = /has no approved spec/
const INSTALLED = ["engineering", "projects", "product"]

function rooted() {
  const t = tmpBoard()
  const root = tmp()
  const boardDir = join(root, ".board")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  cpSync(join(t.dir, "b"), boardDir, { recursive: true })
  const logPath = join(boardDir, "log", "events.ndjson")
  const board = Board.open(logPath, loadConfig(boardDir))
  return { root, board, boardDir, logPath }
}

function code(fn: () => unknown) {
  try { fn() } catch (e) { return (e as BoardError).code }
  return "no_error"
}

test("a chore and a bug-fix are claimable with no cite and finish through review", () => {
  const t = tmpBoard()
  for (const workflow of ["chore", "bug-fix"] as const) {
    const task = t.board.file({ kind: "task", title: workflow, workflow }, "owner")
    assert.equal(task.workflow, workflow)
    assert.equal(task.cites.length, 0)
    const claimed = t.board.claim("builder", { ...A, session: `b-${workflow}` }, task.id)
    assert.equal("record" in claimed && claimed.record.id, task.id)
    t.board.submit(`b-${workflow}`, task.id, { evidence: PASS })
    t.board.claim("reviewer", { ...B, session: `r-${workflow}` }, task.id)
    t.board.verify(`r-${workflow}`, task.id, { verdict: "accept" })
    assert.equal(t.board.get(task.id).run.phase, "done")
    assert.equal(t.board.get(task.id).status, "done")
  }
  t.board.close()
})

test("a spike is investigated by the planner and approved at the human gate", () => {
  const t = tmpBoard()
  const task = t.board.file({ kind: "task", title: "Look", workflow: "spike" }, "owner")
  const claimed = t.board.claim("planner", PLAN, task.id)
  assert.equal("record" in claimed && claimed.record.id, task.id)
  t.board.submit(PLAN.session, task.id, { summary: "the cache is unused" })
  assert.equal(t.board.get(task.id).run.phase, "awaiting_approval")
  t.board.decide(task.id, "approve")
  assert.equal(t.board.get(task.id).run.phase, "done")
  t.board.close()
})

test("an empty body takes the workflow template and a written body is kept", () => {
  const t = tmpBoard()
  const empty = t.board.file({ kind: "task", title: "Empty", workflow: "bug-fix", body: "" }, "owner")
  assert.match(empty.body, /Repro/)
  assert.match(empty.body, /Expected/)
  assert.match(empty.body, /Actual/)
  assert.match(empty.body, /Failing test/)
  const omitted = t.board.file({ kind: "task", title: "Omitted", workflow: "bug-fix" }, "owner")
  assert.equal(omitted.body, empty.body)
  const kept = t.board.file({ kind: "task", title: "Kept", workflow: "bug-fix", body: "My repro" }, "owner")
  assert.equal(kept.body, "My repro")
  t.board.close()
})

test("the no-spec warning follows the pinned flow", async () => {
  const t = tmpBoard()
  const tool = TOOLS.find((row) => row.name === "board_file")!
  const who = { session: "s", model: "openai/gpt", agent: "owner" }
  const feature = JSON.parse(runTool(tool, t.board, who, { kind: "task", title: "Feature" }).text)
  assert.match(feature.warning, WARNING)
  for (const workflow of ["chore", "bug-fix", "spike"]) {
    const filed = JSON.parse(runTool(tool, t.board, { ...who, session: workflow }, { kind: "task", title: workflow, workflow }).text)
    assert.equal(filed.warning, undefined, workflow)
  }
  t.board.close()

  const quiet = rooted()
  quiet.board.close()
  let chore = ""
  const choreCode = await run(["file", "--kind", "task", "--title", "Chore", "--workflow", "chore", "--wait", "0"], quiet.root, (line) => { chore += line + "\n" }, (line) => { chore += line + "\n" })
  assert.equal(choreCode, 2, chore)
  assert.doesNotMatch(chore, WARNING)
  let featureCli = ""
  await run(["file", "--kind", "task", "--title", "Feature", "--wait", "0"], quiet.root, (line) => { featureCli += line + "\n" }, (line) => { featureCli += line + "\n" })
  assert.match(featureCli, WARNING)

  const held = rooted()
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "file", "--kind", "task", "--title", "Inbox chore", "--workflow", "chore", "--wait", "3"], { cwd: held.root })
  let out = ""
  child.stdout?.setEncoding("utf8")
  child.stderr?.setEncoding("utf8")
  child.stdout?.on("data", (chunk) => { out += chunk })
  child.stderr?.on("data", (chunk) => { out += chunk })
  await waitForInbox(join(held.boardDir, "inbox"), { child })
  await drainInbox(held.board, held.boardDir)
  const exit = await new Promise<number>((resolve) => child.once("exit", (value) => resolve(value ?? 1)))
  assert.equal(exit, 0, out)
  assert.doesNotMatch(out, WARNING)
  assert.equal(held.board.records().find((row) => row.title === "Inbox chore")?.workflow, "chore")
  held.board.close()
})

test("openboard file --workflow selects the flow and refuses a kind mismatch", async () => {
  const t = tmpBoard()
  assert.equal(code(() => t.board.file({ kind: "task", title: "Wrong", workflow: "spec-change" }, "owner")), "workflow_kind_mismatch")
  t.board.close()

  const held = rooted()
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "file", "--kind", "task", "--title", "Not a spec", "--workflow", "spec-change", "--wait", "3"], { cwd: held.root })
  let out = ""
  child.stdout?.setEncoding("utf8")
  child.stderr?.setEncoding("utf8")
  child.stdout?.on("data", (chunk) => { out += chunk })
  child.stderr?.on("data", (chunk) => { out += chunk })
  await waitForInbox(join(held.boardDir, "inbox"), { child })
  await drainInbox(held.board, held.boardDir)
  const exit = await new Promise<number>((resolve) => child.once("exit", (value) => resolve(value ?? 1)))
  assert.notEqual(exit, 0, out)
  assert.match(out, /workflow_kind_mismatch/)
  held.board.close()
})

test("file actions and views carry the workflow", async () => {
  const parsed = actionFrom({ action: "file", kind: "task", title: "A chore", workflow: "chore" })
  assert.equal("error" in parsed, false)
  if (!("error" in parsed)) assert.equal(parsed.args.workflow, "chore")
  assert.equal("error" in actionFrom({ action: "file", kind: "task", title: "Bad", workflow: "chore\nname" }), true)

  const { root } = rooted()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root, host: "127.0.0.1", port: 0, write: true })
  const body = JSON.stringify({ action: "file", kind: "task", title: "From the page", workflow: "chore" })
  const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
      headers: {
        host: `127.0.0.1:${web.port}`,
        authorization: `Bearer ${web.token}`,
        origin: `http://127.0.0.1:${web.port}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
  await web.close()
  assert.equal(res.status, 202, res.body)
  const posted = JSON.parse(res.body) as { warning?: string }
  assert.equal(posted.warning, undefined)

  const t = tmpBoard()
  const task = t.board.file({ kind: "task", title: "Listed", workflow: "chore" }, "owner")
  const board = viewsFromBoard(t.board, { now: new Date(), view: "board" }) as { board: { columns: { id: string; cards: { id: string; workflow?: string }[] }[] } }
  const card = board.board.columns.find((column) => column.id === "queued")!.cards.find((row) => row.id === task.id)!
  assert.equal(card.workflow, "chore")
  const records = viewsFromBoard(t.board, { now: new Date(), view: "records", kind: "task" }) as { records: { items: { id: string; workflow?: string }[] } }
  assert.equal(records.records.items.find((row) => row.id === task.id)!.workflow, "chore")
  const domains = viewsFromBoard(t.board, { now: new Date(), view: "domains" }) as { domains: { items: { name: string; workflows?: { name: string; applies_to: string; label?: string; summary?: string }[] }[] } }
  const engineering = domains.domains.items.find((row) => row.name === "engineering")!
  const chore = engineering.workflows!.find((row) => row.name === "chore")!
  assert.equal(chore.applies_to, "task")
  assert.equal(chore.label, "Chore")
  assert.ok(chore.summary)
  const feature = engineering.workflows!.find((row) => row.name === "coding-task")!
  assert.equal(feature.label, "Feature")
  t.board.close()
})

test("workflow label, summary and template are optional and typed", () => {
  const t = tmpBoard()
  t.board.close()
  const dir = join(t.dir, "b")
  const bare = join(dir, "workflows/plain-task.yaml")
  writeFileSync(bare, "name: plain-task\napplies_to: task\nflow:\n  - step: builder.implement\n    requires: [tests_pass]\n")
  const cfg = loadConfig(dir)
  assert.equal(cfg.workflows["plain-task"]!.label, undefined)
  assert.equal(cfg.workflows["plain-task"]!.summary, undefined)
  assert.equal(cfg.workflows["plain-task"]!.template, undefined)
  writeFileSync(bare, "name: plain-task\napplies_to: task\nlabel: 1\nflow:\n  - step: builder.implement\n")
  assert.throws(() => loadConfig(dir), /label/)
  writeFileSync(bare, "name: plain-task\napplies_to: task\nsummary: [no]\nflow:\n  - step: builder.implement\n")
  assert.throws(() => loadConfig(dir), /summary/)
  writeFileSync(bare, "name: plain-task\napplies_to: task\ntemplate: {no: 1}\nflow:\n  - step: builder.implement\n")
  assert.throws(() => loadConfig(dir), /template/)
})

test("doctor warns when an engineering workflow file is missing", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const manifestPath = join(p.dir, ".board/domains/installed.json")
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  delete manifest.domains.engineering.files[".board/workflows/chore.yaml"]
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
  rmSync(join(p.dir, ".board/workflows/chore.yaml"))
  const warned = p.cli(["doctor"])
  assert.equal(warned.code, 0, warned.out)
  assert.match(warned.out, /chore/)
  assert.match(warned.out, /openboard domain install engineering --force/)
})

function item(args: Record<string, unknown>, id = "a".repeat(16)): InboxItem {
  return { version: 1, id, created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action: "file", args }
}

function fileFrom(payload: Record<string, unknown>, board: Board, id = "a".repeat(16)) {
  const parsed = actionFrom({ action: "file", ...payload })
  assert.equal("error" in parsed, false)
  if ("error" in parsed) return
  return applyItem(board, item(parsed.args, id)) as { id: string; warning?: string }
}

function withProduct() {
  const t = tmpBoard()
  const base = new URL("../templates/domains/product", import.meta.url).pathname
  cpSync(join(base, "workflows"), join(t.dir, "b", "workflows"), { recursive: true })
  cpSync(join(base, "domain.yaml"), join(t.dir, "b", "domains", "product.yaml"))
  t.board.close()
  return { ...t, board: t.reopen() }
}

test("each kind maps to the file payload", () => {
  assert.deepEqual(composerPayload({
    id: "spec", installed: INSTALLED, parent: "E-1",
    values: { title: "Bound worker retries", why: "Logs flood every morning." },
    lines: { done: ["Retries stop after 5 attempts", " "] },
  }), {
    kind: "spec_row", domain: "engineering", title: "Bound worker retries", parent: "E-1",
    body: "## Why\n\nLogs flood every morning.",
    fields: { acceptance: [{ id: "a1", text: "Retries stop after 5 attempts" }] },
  })
  assert.deepEqual(composerPayload({
    id: "task", installed: INSTALLED, taskType: "Chore",
    values: { title: "Rotate the staging API keys", doneWhen: "The old key is rejected." },
  }), {
    kind: "task", workflow: "chore", domain: "engineering", title: "Rotate the staging API keys",
    body: "## Done when\n\nThe old key is rejected.",
  })
  assert.deepEqual(composerPayload({
    id: "task", installed: INSTALLED, parent: "S-4", taskType: "Chore",
    values: { title: "Cap retries" },
  }).workflow, "coding-task")
  assert.equal(composerPayload({
    id: "task", installed: INSTALLED, taskType: "Spike", values: { title: "Measure it" },
  }).workflow, "spike")
  assert.deepEqual(composerPayload({
    id: "bug", installed: INSTALLED,
    values: { title: "Login fails on Safari 17", steps: "Open /login", expected: "Lands on the board", actual: "Spinner, then a 401" },
  }), {
    kind: "task", workflow: "bug-fix", domain: "engineering", title: "Login fails on Safari 17",
    body: "## Repro\n\nOpen /login\n\n## Expected\n\nLands on the board\n\n## Actual\n\nSpinner, then a 401",
  })
  assert.deepEqual(composerPayload({
    id: "decision", installed: INSTALLED,
    values: { title: "Retry budget", context: "The log is unreadable." },
    lines: { options: ["Per worker", "Per board"] },
  }), {
    kind: "decision", domain: "engineering", title: "Retry budget",
    body: "## Context\n\nThe log is unreadable.\n\n## Options\n\n- Per worker\n- Per board",
  })
  assert.equal(composerPayload({
    id: "decision", installed: INSTALLED, values: { title: "From product" },
  }).domain, "engineering")
  assert.deepEqual(composerPayload({
    id: "epic", installed: INSTALLED,
    values: { title: "Workers recover", whyNow: "Crashes page someone." },
    lines: { done: ["No manual restarts for 30 days"] },
  }), {
    kind: "epic", domain: "projects", title: "Workers recover",
    body: "## Why now\n\nCrashes page someone.",
    fields: { acceptance: [{ id: "a1", text: "No manual restarts for 30 days" }] },
  })
  assert.deepEqual(composerPayload({
    id: "idea", installed: INSTALLED,
    values: { title: "Weekly digest", problem: "Owners miss approvals." },
  }), {
    kind: "idea", domain: "product", title: "Weekly digest",
    body: "## Problem\n\nOwners miss approvals.",
  })
  assert.equal(composerPayload({ id: "idea", installed: ["engineering", "projects"], values: { title: "Weekly digest" } }).domain, "projects")
  for (const id of ["spec", "task", "bug", "decision", "epic", "idea"]) {
    assert.equal(composerPayload({ id, installed: INSTALLED, values: { title: "Only a title" } }).body, "")
  }
})

test("file accepts acceptance and cites and rejects a bad fields object or cite", () => {
  const ok = actionFrom({
    action: "file", kind: "spec_row", title: "Bound", domain: "engineering",
    fields: { acceptance: [{ id: "a1", text: "Retries stop" }] },
    cites: ["S-1"],
  })
  assert.equal("error" in ok, false)
  if (!("error" in ok)) {
    assert.deepEqual(ok.args.fields, { acceptance: [{ id: "a1", text: "Retries stop" }] })
    assert.deepEqual(ok.args.cites, ["S-1"])
  }
  const extra = actionFrom({ action: "file", kind: "task", title: "T", fields: { goal: "x" } })
  assert.deepEqual("error" in extra && extra.field, "fields")
  const many = actionFrom({
    action: "file", kind: "task", title: "T",
    fields: { acceptance: Array.from({ length: 13 }, (_, i) => ({ id: `a${i}`, text: "x" })) },
  })
  assert.deepEqual("error" in many && many.field, "fields")
  assert.equal("error" in actionFrom({ action: "file", kind: "task", title: "T", cites: ["not an id"] }), true)
  assert.equal("error" in actionFrom({ action: "file", kind: "task", title: "T", cites: ["S-1", "S-1", "S-1", "S-1", "S-1", "S-1", "S-1", "S-1", "S-1"] }), true)
})

test("the six composer payloads file into the domain that owns them", () => {
  const t = withProduct()
  try {
    const spec = fileFrom(composerPayload({
      id: "spec", installed: INSTALLED, values: { title: "Bound retries", why: "Logs flood." },
      lines: { done: ["Retries stop after 5"] },
    }), t.board, "1".repeat(16))!
    const task = fileFrom(composerPayload({
      id: "task", installed: INSTALLED, taskType: "Chore", values: { title: "Rotate keys", doneWhen: "Old key fails." },
    }), t.board, "2".repeat(16))!
    const bug = fileFrom(composerPayload({
      id: "bug", installed: INSTALLED,
      values: { title: "Safari login", steps: "Open /login", expected: "Board", actual: "401" },
    }), t.board, "3".repeat(16))!
    const decision = fileFrom(composerPayload({
      id: "decision", installed: INSTALLED, values: { title: "Retry budget", context: "Now." },
    }), t.board, "4".repeat(16))!
    const epic = fileFrom(composerPayload({
      id: "epic", installed: INSTALLED, values: { title: "Self healing", whyNow: "Crashes." },
      lines: { done: ["30 quiet days"] },
    }), t.board, "5".repeat(16))!
    const idea = fileFrom(composerPayload({
      id: "idea", installed: INSTALLED, values: { title: "Weekly digest", problem: "Missed approvals." },
    }), t.board, "6".repeat(16))!
    const got = [spec, task, bug, decision, epic, idea].map((row) => t.board.get(row.id))
    assert.deepEqual(got.map((row) => [row.kind, row.workflow, row.domain]), [
      ["spec_row", "spec-change", "engineering"],
      ["task", "chore", "engineering"],
      ["task", "bug-fix", "engineering"],
      ["decision", "decision-record", "engineering"],
      ["epic", "roadmap-change", "projects"],
      ["idea", "product-change", "product"],
    ])
    assert.match(got[2]!.body ?? "", /## Repro\n\nOpen \/login/)
    assert.match(got[2]!.body ?? "", /## Expected\n\nBoard/)
    assert.match(got[2]!.body ?? "", /## Actual\n\n401/)
    assert.deepEqual(got[4]!.fields.acceptance, [{ id: "a1", text: "30 quiet days" }])
  } finally { t.board.close() }
})

test("a task filed under a spec is cited, not part_of, and starts once that spec is approved", async () => {
  const t = withProduct()
  try {
    const spec = fileFrom(composerPayload({
      id: "spec", installed: INSTALLED, values: { title: "Bound retries" },
    }), t.board, "1".repeat(16))!
    const payload = composerPayload({
      id: "task", installed: INSTALLED, parent: spec.id, taskType: "Chore", values: { title: "Cap retries" },
    })
    const filed = fileFrom(payload, t.board, "2".repeat(16))!
    const task = t.board.get(filed.id)
    assert.deepEqual(task.cites, [spec.id])
    assert.equal(task.links.some((link) => link.type === "part_of"), false)
    assert.equal(bareTaskWarning(task), undefined)
    assert.equal(filed.warning, undefined)
    assert.deepEqual(t.board.claim("builder", A, task.id), { none: true })
    t.board.claim("planner", PLAN, spec.id)
    t.board.submit(PLAN.session, spec.id, { summary: "draft" })
    t.board.claim("reviewer", CRIT, spec.id)
    t.board.verify(CRIT.session, spec.id, { verdict: "accept" })
    t.board.decide(spec.id, "approve")
    assert.equal(t.board.get(spec.id).status, "approved")
    const claim = t.board.claim("builder", A, task.id)
    assert.equal("record" in claim && claim.record.id, task.id)
  } finally { t.board.close() }

  const held = tmpBoard()
  const root = tmp()
  const boardDir = join(root, ".board")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  cpSync(join(held.dir, "b"), boardDir, { recursive: true })
  held.board.close()
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const run = async (args: string[]) => {
    const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), ...args], { cwd: root })
    await waitForInbox(join(boardDir, "inbox"), { child })
    await drainInbox(board, boardDir)
    return await new Promise<number>((resolve) => child.once("exit", (code) => resolve(code ?? 1)))
  }
  try {
    assert.equal(await run(["file", "--kind", "spec_row", "--title", "Bound", "--wait", "3"]), 0)
    assert.equal(await run(["file", "--kind", "task", "--title", "Cap", "--workflow", "coding-task", "--parent", "S-1", "--wait", "3"]), 0)
    const task = board.records().find((row) => row.title === "Cap")!
    assert.deepEqual(task.cites, ["S-1"])
    assert.equal(task.links.some((link) => link.type === "part_of"), false)
    assert.equal(bareTaskWarning(task), undefined)
  } finally { board.close() }
})
