import { test } from "node:test"
import assert from "node:assert/strict"
import { A, B, PASS, RM, codeOf, readyTask, tmpBoard } from "./helpers.ts"
import { TOOLS, runTool } from "../src/tools.ts"

import { views } from "../src/views.ts"
import { renderViews } from "../clients/shared/render.ts"
const planner = { session: "p", model: "anthropic/claude-opus-5-5", agent: "planner" }
const tool = (name: string) => TOOLS.find((item) => item.name === name)!
const call = (t: ReturnType<typeof tmpBoard>, name: string, who: { session: string; model: string; agent: string }, input: Record<string, unknown> = {}) => {
  const result = runTool(tool(name), t.board, who, input)
  return { ok: result.ok, body: JSON.parse(result.text) as { error?: string; message?: string; next?: string; fields?: Record<string, unknown>; id?: string } }
}

function refusal(fn: () => unknown) {
  try { fn() } catch (error) {
    return { code: (error as { code?: string }).code ?? "", message: (error as Error).message, next: (error as { next?: string }).next }
  }
  return { code: "no_error", message: "", next: undefined }
}

function item(id: string, text = "ok") {
  return { id, text }
}

test("structured fields round-trip through file, submit, tools and replay; a record without them stays valid", () => {
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "source" }, "planner")
  const fields = {
    goal: "g".repeat(280),
    acceptance: [item("a".repeat(16), "t".repeat(140)), { id: "2", text: "no state", state: "todo" as const }],
    scope: { in: ["ship", "x".repeat(100)], out: ["redesign"] },
    risks: [{ text: "r".repeat(140), level: "high" as const }, { text: "open" }],
    evidence: {
      checks: [
        { name: "typecheck", result: "pass" as const, summary: "s".repeat(140), at: "2026-12-14T16:45:20.030Z" },
        { name: "lint", result: "skipped" as const },
      ],
      tests: { passed: 0, failed: 0, total: 0 },
      files: [{ path: "src/store.ts", change: "mod" as const }, { path: "test/fields.test.ts", change: "add" as const }],
      links: [{ label: "l".repeat(40), url: "https://example.com/spec" }, { label: "spec", record: spec.id }],
    },
    impact: "kept",
  }
  const filed = t.board.file({ kind: "task", title: "structured", cites: [spec.id], fields }, "planner")
  assert.deepEqual(filed.fields, fields)
  const plain = t.board.file({ kind: "idea", title: "plain" }, "roadmapper")
  assert.deepEqual(plain.fields, {})
  const dated = t.board.file({ kind: "release", title: "r", workflow: "release-prepare", fields: { date: "2026-12-31" } }, "releaser")
  assert.deepEqual(dated.fields, { date: "2026-12-31" })
  const legacy = t.board.file({ kind: "epic", title: "legacy", fields: { acceptance: "x".repeat(1000) } }, "roadmapper")
  assert.equal(legacy.fields.acceptance, "x".repeat(1000))
  const files = Array.from({ length: 200 }, (_, i) => ({ path: `f${i}`, change: i % 3 === 0 ? "add" as const : i % 3 === 1 ? "mod" as const : "del" as const }))
  const bounds = t.board.file({
    kind: "idea", title: "bounds",
    fields: {
      evidence: {
        checks: [{ name: "t", result: "pass", at: "2026-12-14T18:45:20+02:00" }, { name: "u", result: "fail", at: "2026-12-14T16:45:20.030123Z" }],
        files,
        links: [{ label: "web", url: "http://example.com/a?q=1" }, { label: "id", record: spec.id }],
      },
    },
  }, "roadmapper")
  assert.equal((bounds.fields.evidence as { files: unknown[] }).files.length, 200)
  assert.equal(codeOf(() => t.board.file({ kind: "release", title: "bad date", workflow: "release-prepare", fields: { date: "2026-02-30", goal: "ok" } }, "releaser")), "schema_invalid")

  const viaTool = call(t, "board_file", planner, { kind: "task", title: "via tool", cites: [spec.id], fields })
  assert.equal(viaTool.ok, true, viaTool.body.message)
  assert.deepEqual(viaTool.body.fields, fields)

  const id = readyTask(t, "submit fields")
  t.board.claim("builder", A, id)
  const submitted = call(t, "board_submit", A, { id, evidence: PASS, fields: { goal: "Ship it", scope: { out: ["later"] } } })
  assert.equal(submitted.ok, true, submitted.body.message)
  assert.deepEqual(submitted.body.fields, { goal: "Ship it", scope: { out: ["later"] } })

  t.board.close()
  const replay = t.reopen()
  try {
    assert.deepEqual(replay.get(filed.id).fields, fields)
    assert.deepEqual(replay.get(plain.id).fields, {})
    assert.deepEqual(replay.get(id).fields, { goal: "Ship it", scope: { out: ["later"] } })
  } finally { replay.close() }
})

test("each cap and unknown key is refused with the rule, on file and on submit", () => {
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "source" }, "planner")
  const id = readyTask(t, "caps")
  t.board.claim("builder", A, id)
  const tooLong = (n: number) => "x".repeat(n)
  const many = (n: number, make: (i: number) => unknown) => Array.from({ length: n }, (_, i) => make(i))
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ goal: tooLong(281) }, /fields\.goal must be a string of 280 characters or fewer/],
    [{ acceptance: many(13, (i) => item(String(i))) }, /fields\.acceptance must be a list of 12 items or fewer/],
    [{ acceptance: [{ id: "1", text: "ok", state: "done" }] }, /fields\.acceptance\[0\]\.state must be todo, pass, fail or na/],
    [{ acceptance: [{ id: "1", text: "ok", note: "x" }] }, /fields\.acceptance\[0\] has unknown key note/],
    [{ scope: { in: many(9, () => "a") } }, /fields\.scope\.in must be a list of 8 items or fewer/],
    [{ risks: [{ text: "r", level: "medium" }] }, /fields\.risks\[0\]\.level must be low, med or high/],
    [{ evidence: { checks: [{ name: "t", result: "passed" }] } }, /fields\.evidence\.checks\[0\]\.result must be pass, fail or skipped/],
    [{ evidence: { checks: [{ name: "t", result: "fail", at: "2026-12-14" }] } }, /fields\.evidence\.checks\[0\]\.at must be an ISO-8601 timestamp/],
    [{ evidence: { tests: { passed: -1, failed: 0, total: 0 } } }, /fields\.evidence\.tests\.passed must be a non-negative integer/],
    [{ evidence: { files: [{ path: "a", change: "delete" }] } }, /fields\.evidence\.files\[0\]\.change must be add, mod or del/],
    [{ evidence: { links: [{ label: "l", url: "javascript:alert(1)" }] } }, /fields\.evidence\.links\[0\]\.url must be an http or https url/],
    [{ evidence: { links: [{ label: "l", record: "T-999" }] } }, /fields\.evidence\.links\[0\]\.record must be an existing record id/],
    [{ evidence: { links: [{ label: "l", url: "https://example.com", record: spec.id }] } }, /fields\.evidence\.links\[0\] must have an http\(s\) url or an existing record id, not both/],
  ]
  for (const [fields, pattern] of cases) {
    const filed = refusal(() => t.board.file({ kind: "idea", title: "bad", fields }, "roadmapper"))
    assert.equal(filed.code, "schema_invalid", filed.message)
    assert.match(filed.message, pattern, filed.message)
    assert.ok(filed.next, filed.message)
    const submitted = refusal(() => t.board.submit(A.session, id, { evidence: PASS, fields }))
    assert.equal(submitted.code, "schema_invalid", `${pattern} submit: ${submitted.message}`)
    assert.match(submitted.message, pattern, submitted.message)
  }
  assert.deepEqual(t.board.get(id).fields, {})
  assert.equal(t.board.get(id).run.phase, "leased")
  const viaTool = call(t, "board_file", planner, { kind: "task", title: "too long", cites: [spec.id], fields: { goal: tooLong(281) } })
  assert.equal(viaTool.ok, false)
  assert.equal(viaTool.body.error, "schema_invalid")
  assert.match(viaTool.body.message ?? "", /fields\.goal must be a string of 280 characters or fewer/)
  assert.ok(viaTool.body.next)
})

test("a structured acceptance list counts for an epic; a blank one does not", () => {
  const t = tmpBoard()
  const listed = t.board.file({ kind: "epic", title: "listed", fields: { acceptance: [{ id: "1", text: "Ships", state: "pass" }] } }, "roadmapper").id
  t.board.claim("roadmapper", RM, listed)
  t.board.submit(RM.session, listed, { summary: "draft" })
  t.board.claim("roadmapper", RM, listed)
  assert.equal(codeOf(() => t.board.submit(RM.session, listed, { summary: "check" })), "no_error")

  const empty = t.board.file({ kind: "epic", title: "empty", fields: { acceptance: [] } }, "roadmapper").id
  t.board.claim("roadmapper", RM, empty)
  t.board.submit(RM.session, empty, { summary: "draft" })
  t.board.claim("roadmapper", RM, empty)
  assert.equal(codeOf(() => t.board.submit(RM.session, empty, { summary: "check" })), "epic_acceptance_missing")
  assert.equal(codeOf(() => t.board.submit(RM.session, empty, { summary: "check", fields: { acceptance: [{ id: "1", text: "   " }] } })), "epic_acceptance_missing")
  const bad = refusal(() => t.board.file({
    kind: "task", title: "declared",
    fields: { acceptance: [{ id: "1", text: "evidence check `ping`, exit 0" }] },
  }, "planner"))
  assert.equal(bad.code, "check_mismatch")
  assert.match(bad.message, /`npm test`/)
})

test("derived fields are refused on file and submit", () => {
  const t = tmpBoard()
  const id = readyTask(t)
  const task = t.board.get(id)
  t.board.claim("builder", A, id)
  for (const [key, fields] of Object.entries({
    usage: { usage: {} }, branch: { branch: {} }, schema: { schema: 1 },
    owner_role: { owner_role: "planner" }, "evidence.verdict": { evidence: { verdict: {} } },
  })) {
    for (const result of [
      call(t, "board_file", planner, { kind: "task", title: "derived", cites: task.cites, fields }),
      call(t, "board_submit", A, { id, evidence: PASS, fields }),
    ]) {
      assert.equal(result.ok, false)
      assert.ok(result.body.message?.includes(`${key} is computed by OpenBoard; do not write it`))
    }
  }
})

test("structured needs validate references and actions, stamp objects and project legacy strings", () => {
  const now = new Date("2026-12-14T16:45:20.030Z")
  const t = tmpBoard(() => now)
  const id = readyTask(t)
  t.board.claim("builder", A, id)
  const blocker = { kind: "dependency", cause: "Waiting", ref: t.board.get(id).cites[0], unblock: { action: "approve" } }
  const reason = { summary: "Help", options: [{ id: "approve", label: "Continue" }] }
  for (const blockers of [
    [{ ...blocker, since: now.toISOString() }],
    [{ ...blocker, ref: "S-missing" }],
    [{ ...blocker, unblock: { action: "reject", hint: "Try again" } }],
    Array.from({ length: 6 }, () => blocker),
  ]) assert.equal(call(t, "board_request_approval", A, { id, reason: { ...reason, blockers } }).body.error, "invalid_reason")
  const external = { ...blocker, unblock: { action: "external" } }
  const legacy = ["One", "Two", "Three", "Four", "Five"]
  assert.equal(call(t, "board_request_approval", A, { id, reason: { ...reason, blockers: [blocker, external, ...legacy] } }).ok, true)
  const since = now.toISOString()
  const record = t.board.get(id)
  assert.deepEqual(record.run.pending?.reason?.blockers, [{ ...blocker, since }, { ...external, since }, ...legacy])
  const result = views({ records: [record], history: () => t.board.history(id), events: [], runner: t.board.runner, config: t.board.config }, { now, view: "needs" }) as any
  assert.deepEqual(result.needs.items[0].blockers[2], { kind: "other", cause: "One", since })
  assert.ok(renderViews(result, 200).includes(`dependency · Waiting · ${since}`))
})

test("verification persists verdicts and record views expose structured metadata", () => {
  const t = tmpBoard()
  const acceptance = [item("1")]
  const fields = { goal: "Ship", acceptance, risks: [{ text: "Open" }], evidence: { tests: { total: 1, passed: 1, failed: 0 } } }
  const id = readyTask(t, "task", fields)
  for (const [verdict, result] of [["reject", "changes"], ["blocked", "blocked"], ["accept", "approved"]] as const) {
    if (verdict !== "accept") {
      t.board.claim("builder", A, id)
      t.board.submit(A.session, id, { evidence: PASS, fields: { goal: fields.goal, risks: fields.risks, evidence: fields.evidence } })
    }
    t.board.claim("reviewer", B, id)
    assert.equal(call(t, "board_verify", B, { id, verdict, minors: -1, reason: "A clause" }).ok, false)
    assert.deepEqual(call(t, "board_verify", B, { id, verdict, minors: 2, reason: "A clause" }).body.fields?.evidence,
      { ...fields.evidence, verdict: { by: "reviewer", result, minors: 2 } })
    if (verdict === "blocked") t.board.requeue(id, "Retry")
  }
  t.board.close()
  const replay = t.reopen()
  try {
    const record = replay.get(id)
    assert.deepEqual(record.fields.evidence, { ...fields.evidence, verdict: { by: "reviewer", result: "approved", minors: 2 } })
    const now = new Date()
    const input = {
      records: [record], history: () => replay.history(id), runner: replay.runner, config: replay.config,
      events: [{ ts: now.toISOString(), type: "runner_stopped", data: { record: id, role: "builder", diag: { tokens: { input: 7 }, cost: 0.02, duration_ms: 301 } } }],
    }
    const detail = views(input, { now, view: "record", id }).record as Record<string, unknown>
    assert.deepEqual((detail.evidence as Record<string, unknown>).verdict, { by: "reviewer", result: "approved", minors: 2 })
    assert.equal(detail.schema, 1)
    assert.equal(detail.owner_role, "reviewer")
    assert.deepEqual(detail.usage, { tokens: 7, cost_usd: 0.02, duration_ms: 301, sessions: 1 })
    assert.ok(!Object.hasOwn(views({ ...input, events: [] }, { now, view: "record", id }).record as object, "usage"))
    const rows = views(input, { now, view: "records" }).records as any
    assert.deepEqual(rows.items[0].fields, { goal: "Ship", acceptance: 1, risks: 1 })
  } finally { replay.close() }
})

