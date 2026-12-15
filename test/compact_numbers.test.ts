import assert from "node:assert/strict"
import test from "node:test"
import { EventLog } from "../src/events.ts"
import { formatTokenCount } from "../src/text.ts"
import { renderToday } from "../src/web/live.ts"
import { tmpProject } from "./helpers.ts"

test("formatTokenCount keeps at most 3 significant digits and carries 1000", () => {
  assert.equal(formatTokenCount(340956), "340k")
  assert.equal(formatTokenCount(1_234_567), "1.23M")
  assert.equal(formatTokenCount(999), "999")
  assert.equal(formatTokenCount(1000), "1k")
  assert.equal(formatTokenCount(12_345), "12.3k")
  assert.equal(formatTokenCount(0), "0")
  assert.equal(formatTokenCount(-12_345), "-12.3k")
  assert.equal(formatTokenCount(999_950), "1M")
  assert.equal(formatTokenCount(1_234_000_000), "1.23B")
  assert.equal(formatTokenCount(1_234_000_000_000), "1.23T")
})

test("a token count renders compact with the exact value on the title", () => {
  const html = renderToday({ sessions: 1, limit: 20, done: 0, failures: 0, tokens: 340_956, cost: null, cells: 0 })
  assert.match(html, /title="340956"/)
  assert.match(html, />340k</)
})

test("openboard stats prints compact token totals and leaves --json exact", () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const log = EventLog.open(project.log)
  log.append("runner_stopped", { role: "builder", session: "s", diag: { tokens: { input: 340_956 }, cost: 1.5 } }, "2026-06-02T12:00:00.000Z")
  log.close()
  assert.match(project.cli(["stats"]).out, /total 340k/)
  assert.match(project.cli(["stats"]).out, /cost \$1\.50/)
  const json = JSON.parse(project.cli(["stats", "--json"]).out) as { usage: { byRole: { builder: { total: number } } } }
  assert.equal(json.usage.byRole.builder.total, 340_956)
})
