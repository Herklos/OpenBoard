import { test } from "node:test"
import assert from "node:assert/strict"
import { A, B, PASS, RM, codeOf, readyTask, tmpBoard, tmpProject } from "./helpers.ts"
import { copyFileSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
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
    [{ goal: 1 }, /fields\.goal must be a string of 280 characters or fewer/],
    [{ acceptance: many(13, (i) => item(String(i))) }, /fields\.acceptance must be a list of 12 items or fewer/],
    [{ acceptance: [item("")] }, /fields\.acceptance\[0\]\.id must be a string of 1 to 16 characters/],
    [{ acceptance: [item(tooLong(17))] }, /fields\.acceptance\[0\]\.id must be a string of 1 to 16 characters/],
    [{ acceptance: [{ id: "1", text: tooLong(141) }] }, /fields\.acceptance\[0\]\.text must be a string of 140 characters or fewer/],
    [{ acceptance: [{ id: "1", text: "ok", state: "done" }] }, /fields\.acceptance\[0\]\.state must be todo, pass, fail or na/],
    [{ acceptance: [{ id: "1", text: "ok", note: "x" }] }, /fields\.acceptance\[0\] has unknown key note/],
    [{ scope: { in: many(9, () => "a") } }, /fields\.scope\.in must be a list of 8 items or fewer/],
    [{ scope: { out: many(9, () => "a") } }, /fields\.scope\.out must be a list of 8 items or fewer/],
    [{ scope: { in: [tooLong(101)] } }, /fields\.scope\.in\[0\] must be a string of 100 characters or fewer/],
    [{ scope: { in: ["ok"], extra: true } }, /fields\.scope has unknown key extra/],
    [{ risks: many(6, () => ({ text: "r" })) }, /fields\.risks must be a list of 5 items or fewer/],
    [{ risks: [{ text: tooLong(141) }] }, /fields\.risks\[0\]\.text must be a string of 140 characters or fewer/],
    [{ risks: [{ text: "r", level: "medium" }] }, /fields\.risks\[0\]\.level must be low, med or high/],
    [{ risks: [{ text: "r", owner: "a" }] }, /fields\.risks\[0\] has unknown key owner/],
    [{ evidence: { checks: many(11, (i) => ({ name: String(i), result: "pass" })) } }, /fields\.evidence\.checks must be a list of 10 items or fewer/],
    [{ evidence: { checks: [{ name: "t", result: "passed" }] } }, /fields\.evidence\.checks\[0\]\.result must be pass, fail or skipped/],
    [{ evidence: { checks: [{ name: "t", result: "fail", summary: tooLong(141) }] } }, /fields\.evidence\.checks\[0\]\.summary must be a string of 140 characters or fewer/],
    [{ evidence: { checks: [{ name: "t", result: "fail", at: "2026-02-30T00:00:00Z" }] } }, /fields\.evidence\.checks\[0\]\.at must be an ISO-8601 timestamp/],
    [{ evidence: { checks: [{ name: "t", result: "fail", at: "2026-12-14" }] } }, /fields\.evidence\.checks\[0\]\.at must be an ISO-8601 timestamp/],
    [{ evidence: { checks: [{ name: "t", result: "pass", note: "x" }] } }, /fields\.evidence\.checks\[0\] has unknown key note/],
    [{ evidence: { tests: { passed: -1, failed: 0, total: 0 } } }, /fields\.evidence\.tests\.passed must be a non-negative integer/],
    [{ evidence: { tests: { passed: 1.5, failed: 0, total: 2 } } }, /fields\.evidence\.tests\.passed must be a non-negative integer/],
    [{ evidence: { tests: { passed: 1, failed: 0, total: 1, skipped: 0 } } }, /fields\.evidence\.tests has unknown key skipped/],
    [{ evidence: { files: many(201, (i) => ({ path: `f${i}`, change: "mod" })) } }, /fields\.evidence\.files must be a list of 200 items or fewer/],
    [{ evidence: { files: [{ path: "a", change: "delete" }] } }, /fields\.evidence\.files\[0\]\.change must be add, mod or del/],
    [{ evidence: { files: [{ path: "a", change: "add", note: "x" }] } }, /fields\.evidence\.files\[0\] has unknown key note/],
    [{ evidence: { links: many(11, () => ({ label: "l", url: "https://example.com" })) } }, /fields\.evidence\.links must be a list of 10 items or fewer/],
    [{ evidence: { links: [{ label: tooLong(41), url: "https://example.com" }] } }, /fields\.evidence\.links\[0\]\.label must be a string of 40 characters or fewer/],
    [{ evidence: { links: [{ label: "l", url: "https://example.com", record: spec.id }] } }, /fields\.evidence\.links\[0\] must have an http\(s\) url or an existing record id, not both/],
    [{ evidence: { links: [{ label: "l" }] } }, /fields\.evidence\.links\[0\] must have an http\(s\) url or an existing record id, not both/],
    [{ evidence: { links: [{ label: "l", url: "javascript:alert(1)" }] } }, /fields\.evidence\.links\[0\]\.url must be an http or https url/],
    [{ evidence: { links: [{ label: "l", url: "ftp://example.com/a" }] } }, /fields\.evidence\.links\[0\]\.url must be an http or https url/],
    [{ evidence: { links: [{ label: "l", record: "T-999" }] } }, /fields\.evidence\.links\[0\]\.record must be an existing record id/],
    [{ evidence: { links: [{ label: "l", record: spec.id, note: "x" }] } }, /fields\.evidence\.links\[0\] has unknown key note/],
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
})

test("a list acceptance item is scanned for the role check, like the legacy string", () => {
  const t = tmpBoard()
  const bad = refusal(() => t.board.file({
    kind: "task", title: "declared",
    fields: { acceptance: [{ id: "1", text: "evidence check `ping`, exit 0" }] },
  }, "planner"))
  assert.equal(bad.code, "check_mismatch")
  assert.match(bad.message, /`npm test`/)
})

test("file and submit schemas name the structured field caps and refuse unknown nested keys", () => {
  const fields = (tool("board_file").input as { properties: { fields: Record<string, unknown> } }).properties.fields
  assert.equal((tool("board_submit").input as { properties: { fields: unknown } }).properties.fields, fields)
  assert.deepEqual((tool("board_propose").input as { properties: { fields: unknown } }).properties.fields, { type: "object" })
  const props = fields.properties as Record<string, any>
  assert.equal(props.goal.maxLength, 280)
  const acceptanceList = (props.acceptance.oneOf as any[]).find((branch) => branch.type === "array")
  assert.equal(acceptanceList.maxItems, 12)
  assert.equal(acceptanceList.items.additionalProperties, false)
  assert.deepEqual(acceptanceList.items.properties.state.enum, ["todo", "pass", "fail", "na"])
  assert.equal(acceptanceList.items.properties.id.maxLength, 16)
  assert.equal(acceptanceList.items.properties.text.maxLength, 140)
  assert.equal(props.scope.additionalProperties, false)
  assert.equal(props.scope.properties.in.maxItems, 8)
  assert.equal(props.scope.properties.in.items.maxLength, 100)
  assert.equal(props.scope.properties.out.maxItems, 8)
  assert.equal(props.risks.maxItems, 5)
  assert.equal(props.risks.items.additionalProperties, false)
  assert.deepEqual(props.risks.items.properties.level.enum, ["low", "med", "high"])
  assert.equal(props.evidence.additionalProperties, false)
  assert.equal(props.evidence.properties.checks.maxItems, 10)
  assert.equal(props.evidence.properties.checks.items.additionalProperties, false)
  assert.deepEqual(props.evidence.properties.checks.items.properties.result.enum, ["pass", "fail", "skipped"])
  assert.equal(props.evidence.properties.checks.items.properties.summary.maxLength, 140)
  assert.equal(props.evidence.properties.tests.additionalProperties, false)
  assert.equal(props.evidence.properties.tests.properties.passed.minimum, 0)
  assert.equal(props.evidence.properties.files.maxItems, 200)
  assert.deepEqual(props.evidence.properties.files.items.properties.change.enum, ["add", "mod", "del"])
  assert.equal(props.evidence.properties.links.maxItems, 10)
  assert.equal(props.evidence.properties.links.items.oneOf[0].properties.label.maxLength, 40)
  assert.equal(props.evidence.properties.links.items.oneOf[0].additionalProperties, false)
  assert.equal(props.evidence.properties.links.items.oneOf[1].additionalProperties, false)
  assert.equal(fields.additionalProperties, undefined)
})

test("boundary timestamps, urls and a full file list are accepted", () => {
  const t = tmpBoard()
  const spec = t.board.file({ kind: "spec_row", title: "source" }, "planner")
  const files = Array.from({ length: 200 }, (_, i) => ({ path: `f${i}`, change: i % 3 === 0 ? "add" as const : i % 3 === 1 ? "mod" as const : "del" as const }))
  const filed = t.board.file({
    kind: "idea", title: "bounds",
    fields: {
      evidence: {
        checks: [{ name: "t", result: "pass", at: "2026-12-14T18:45:20+02:00" }, { name: "u", result: "fail", at: "2026-12-14T16:45:20.030123Z" }],
        files,
        links: [{ label: "web", url: "http://example.com/a?q=1" }, { label: "id", record: spec.id }],
      },
    },
  }, "roadmapper")
  assert.equal((filed.fields.evidence as { files: unknown[] }).files.length, 200)
  assert.equal(codeOf(() => t.board.file({ kind: "release", title: "bad date", workflow: "release-prepare", fields: { date: "2026-02-30", goal: "ok" } }, "releaser")), "schema_invalid")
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
  const id = readyTask(t, "task", { acceptance })
  const fields = { goal: "Ship", acceptance, risks: [{ text: "Open" }], evidence: { tests: { total: 1, passed: 1, failed: 0 } } }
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

test("show prints structured fields and preserves legacy acceptance and body", () => {
  const t = tmpBoard()
  const board = t.board
  const structured = board.file({ kind: "idea", title: "structured", fields: {
    goal: "Ship", acceptance: [{ id: "a", text: "Works", state: "pass" }, item("b", "Pending")],
    scope: { in: ["here"], out: ["there"] }, risks: [{ text: "Delay", level: "med" }],
    evidence: { checks: [{ name: "test", result: "pass" }], tests: { passed: 1, failed: 0, total: 1 }, files: [{ path: "a", change: "add" }] },
  } }, "roadmapper")
  const legacy = board.file({ kind: "idea", title: "legacy", body: "Old body", fields: { acceptance: "Old criteria" } }, "roadmapper")
  const plain = board.file({ kind: "idea", title: "plain" }, "roadmapper")
  board.claim("roadmapper", RM, structured.id)
  board.requestApproval(RM.session, structured.id, undefined, { summary: "Help", blockers: [{ kind: "decision", cause: "Pick a date" }] })
  const since = board.history(structured.id).updated
  board.close()
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  mkdirSync(dirname(project.log), { recursive: true })
  copyFileSync(t.logPath, project.log)
  const shown = project.cli(["show", structured.id])
  assert.equal(shown.code, 0, shown.out)
  for (const line of ["goal: Ship", "[pass] a: Works", "[todo] b: Pending", "scope in: here", "scope out: there", "[med] Delay", "test: pass", "1 passed, 0 failed, 1 total", "files: 1"])
    assert.ok(shown.out.includes(line), shown.out)
  for (const result of [shown, project.cli(["list", "--needs-you"]), project.cli(["tail", "--once", "--card", structured.id])])
    assert.ok(result.out.includes(`decision · Pick a date · ${since}`), result.out)
  assert.match(project.cli(["show", legacy.id]).out, /acceptance: Old criteria[\s\S]*Old body/)
  assert.doesNotMatch(project.cli(["show", plain.id]).out, /goal:|acceptance:|scope |risks:|evidence:/)
})
