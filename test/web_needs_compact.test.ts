import assert from "node:assert/strict"
import { test } from "node:test"
import { renderBoard, renderNeeds, renderRecord } from "../src/web/render.ts"

const spec = {
  id: "S-9", kind: "spec", title: "Decide", goal: "Use **one** view",
  acceptance: [{ id: "a", text: "Save `state`", state: "pass" }],
  scope: { in: ["Web"], out: ["CLI"] }, risks: [{ text: "Overflow" }], depends_on: ["S-1"],
  evidence: { verdict: { by: "reviewer", result: "approved", minors: 1 }, tests: { passed: 3, total: 4 } },
}

test("rows use a linked heading and omit the body and actions", () => {
  const html = renderBoard({ columns: [{ id: "queued", cards: [spec] }] })
  assert.match(html, /<article[^>]*>[\s\S]*<h3[^>]*><a[^>]*data-id="S-9"/)
  assert.match(html, /1 criterion/)
  assert.doesNotMatch(html.match(/<article[\s\S]*?<\/article>/)?.[0] ?? "", /Save|data-act=|<button/)
})

test("Needs me uses one disclosure, compact blockers, and a hidden note", () => {
  const html = renderNeeds({ items: [{
    ...spec, summary: "Short <img onerror=alert(1)>", gate: true,
    seen: { phase: "awaiting_approval", step: "approve", pendingHash: "a".repeat(64) },
    blockers: [{ kind: "conflict", cause: "Waiting for **merge**", since: "2026-12-14T12:00:00Z" }],
  }] }, true, null, Date.parse("2026-12-14T12:02:00Z"))
  assert.equal((html.match(/<details/g) ?? []).length, 1)
  assert.match(html, /<summary>Details<\/summary>/)
  assert.match(html, /conflict[\s\S]*Waiting for <strong>merge<\/strong>[\s\S]*2 min ago/)
  assert.match(html, /<label[^>]*data-note-field[^>]*hidden/)
  assert.match(html, /aria-label="[^"]*recommended[^"]*"/i)
  assert.doesNotMatch(html, /<img|data-needs-filter="(?:question|blocked)"/)
  assert.match(renderNeeds({ items: [{ id: "S-9", title: "Decide", options: [] }] }, true), />Open record<\/button>/)
})

test("drawer shows structured sections and folds tool calls beneath milestones", () => {
  const html = renderRecord({ ...spec, history: [{ event: "claimed" }, { event: "filed" }, { event: "accepted" }], steps: ["shell"] })
  assert.match(html, /Goal[\s\S]*<strong>one<\/strong>[\s\S]*Acceptance[\s\S]*<li[^>]*>[\s\S]*<code>state<\/code>[\s\S]*Scope[\s\S]*Risks[\s\S]*Dependencies/)
  assert.match(html, /reviewer approved[\s\S]*1 minor[\s\S]*3\/4 tests/)
  assert.match(html, /<summary>History<\/summary>[\s\S]*verdict[\s\S]*claimed[\s\S]*1 step/)
  assert.doesNotMatch(html, /role="tab|>filed</)
})

test("task, epic and release drawers expose their kind-specific facts", () => {
  assert.match(renderRecord({ ...spec, kind: "task", branch: { name: "work" }, evidence: { files: [{ path: "x.ts" }] } }), /pass[\s\S]*x\.ts[\s\S]*work[\s\S]*1 file/)
  assert.match(renderRecord({ ...spec, kind: "epic", progress: { done: 3, total: 5 } }), /<progress[^>]*value="3"[^>]*max="5"/)
  assert.match(renderRecord({ ...spec, kind: "release", included: [{ id: "S-1", title: "Ship", status: "done" }] }), /Included[\s\S]*Ship[\s\S]*done/)
})

test("legacy text is marked and rendered with a safe markdown subset", () => {
  const html = renderRecord({ id: "T-1", body: "# Heading\n\n- One\n  1. Two\n\n[Good](https://example.com) [Bad](javascript:alert)\n\n<img onerror=alert(1)>\n\n```\nx < y\n```" })
  assert.match(html, /Missing: title/)
  assert.match(html, /Unstructured/)
  assert.match(html, /<strong>Heading<\/strong>[\s\S]*<ul><li>One<ol><li>Two/)
  assert.match(html, /href="https:\/\/example.com" target="_blank" rel="noopener">Good \(example.com\)/)
  assert.match(html, /\[Bad\]\(javascript:alert\)[\s\S]*&lt;img onerror=[\s\S]*<pre><code>x &lt; y/)
  assert.doesNotMatch(html, /<img|href="javascript:|>Goal<|>Acceptance</)
})

test("blockers accept legacy strings and omit objects without a cause", () => {
  const item = { id: "S-9", title: "Decide", ageSeconds: 120, blockers: [{ kind: "merge" }, "Waiting for merge", { cause: "Check conflicts" }] }
  const now = Date.parse("2026-12-14T12:02:00Z")
  for (const html of [renderNeeds({ items: [item] }, false, null, now), renderRecord(item, false, now)]) {
    assert.equal((html.match(/class="record-blocker"/g) ?? []).length, 2)
    assert.match(html, /Waiting for merge<\/span><time[^>]*>2 min ago<\/time>[\s\S]*Check conflicts/)
    assert.doesNotMatch(html, /&quot;kind&quot;/)
  }
})

test("a drawer can show a file count without paths", () => {
  assert.match(renderRecord({ id: "T-1", title: "Update", evidence: { file_count: 12 } }), /<h3>Files<\/h3><p>12 files<\/p>/)
})

test("drawer markdown keeps deep list items with their surrounding list", () => {
  const html = renderRecord({ id: "T-1", title: "Notes", notes: "- One\n  - Two\n    - Three\n- Four" })
  assert.match(html, /<ul><li>One<ul><li>Two<\/li><li>Three<\/li><\/ul><\/li><li>Four<\/li><\/ul>/)
})

test("drawer notes retain text past the preview limit", () => {
  const notes = `${"Start ".repeat(400)}End of notes`
  const html = renderRecord({ id: "T-1", title: "Notes", notes })
  assert.match(html, /End of notes/)
})

test("the web record endpoint projects structured fields and keeps legacy bodies", async () => {
  const { tmpProject } = await import("./helpers.ts")
  const { Board } = await import("../src/store.ts")
  const { loadConfig } = await import("../src/config.ts")
  const { startWeb } = await import("../src/web/server.ts")
  const { join } = await import("node:path")
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const dir = join(p.dir, ".board")
  const board = Board.open(join(dir, "log/events.ndjson"), loadConfig(dir))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    assert.throws(() => board.file({
      kind: "task", title: "Invalid", fields: { goal: "x".repeat(281) },
    }, "owner"), /goal.*280/)
    const { id } = board.file({
      kind: "task", title: "Structured", body: "Old context",
      fields: { goal: spec.goal, acceptance: spec.acceptance, risks: spec.risks },
    }, "owner")
    const response = await fetch(`http://127.0.0.1:${web.port}/api/record/${id}`, {
      headers: { Authorization: `Bearer ${web.token}` },
    })
    assert.equal(response.status, 200)
    const record = await response.json() as typeof spec & { body: string }
    assert.equal(record.goal, spec.goal)
    assert.deepEqual(record.acceptance, spec.acceptance)
    assert.equal(record.body, "Old context")
  } finally {
    await web.close()
    board.close()
  }
})
