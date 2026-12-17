import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { cpSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { actionFrom } from "../src/actions.ts"
import { bareTaskWarning } from "../src/guards.ts"
import { applyItem, drainInbox, type InboxItem } from "../src/inbox.ts"
import { Board } from "../src/store.ts"
import { composerPayload } from "../src/web/app/composer/payload.ts"
import { A, ROOT, tmp, tmpBoard, waitForInbox } from "./helpers.ts"

const INSTALLED = ["engineering", "projects", "product"]
const PLAN = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }
const CRIT = { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }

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
  const board = Board.open(join(boardDir, "log", "events.ndjson"), (await import("../src/config.ts")).loadConfig(boardDir))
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
