import { test } from "node:test"
import assert from "node:assert/strict"
import { A, PASS, RM, codeOf, readyTask, tmpBoard } from "./helpers.ts"
import { TOOLS, runTool } from "../src/tools.ts"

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
    [{ evidence: { verdict: "approved" } }, /fields\.evidence has unknown key verdict/],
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
