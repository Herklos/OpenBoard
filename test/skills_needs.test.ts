import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { TOOLS } from "../src/tools.ts"

const skills = [
  "templates/domains/engineering/skills/plan/SKILL.md",
  "templates/domains/engineering/skills/build/SKILL.md",
  "templates/domains/engineering/skills/verify/SKILL.md",
  "templates/domains/product/skills/draft/SKILL.md",
]

test("owner-gate skills require structured needs and show one complete call", () => {
  for (const path of skills) {
    const text = readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
    assert.match(text, /MUST: every `board_submit` or `board_verify` that leaves the record waiting for the owner \(`human\.approve` \/ needs-you\), and every `board_request_approval`/, path)
    assert.match(text, /Ordinary submits that do not park for the owner do not/, path)
    assert.match(text, /at most 200 characters/, path)
    assert.match(text, /`blockers` \(array, may be empty\)/, path)
    assert.match(text, /2 or 3 items/, path)
    assert.match(text, /exactly one `recommended: true`/, path)
    const example = text.match(/```json\n([\s\S]*?)\n```/)
    assert.ok(example, `${path} has a JSON example`)
    const call = JSON.parse(example[1]!) as {
      id: string
      needs: { summary: string, blockers: unknown[], options: { id: string, label: string, recommended?: boolean }[], groupKey: string }
    }
    assert.equal(typeof call.id, "string", path)
    assert.equal(typeof call.needs.summary, "string", path)
    assert.ok(call.needs.summary.length > 0 && call.needs.summary.length <= 200, path)
    assert.ok(Array.isArray(call.needs.blockers), path)
    assert.ok(call.needs.options.length === 2 || call.needs.options.length === 3, path)
    assert.equal(call.needs.options.filter((option) => option.recommended === true).length, 1, path)
    for (const option of call.needs.options) {
      assert.equal(typeof option.id, "string", path)
      assert.equal(typeof option.label, "string", path)
    }
    assert.equal(typeof call.needs.groupKey, "string", path)
  }
  const described = (name: string, field: "needs" | "reason") =>
    (TOOLS.find((tool) => tool.name === name)!.input as { properties: Record<string, { description?: string }> }).properties[field]
  for (const name of ["board_submit", "board_verify"]) {
    const needs = described(name, "needs")
    assert.match(needs.description ?? "", /required/i, name)
    assert.match(needs.description ?? "", /owner gate/, name)
    assert.match(needs.description ?? "", /human\.approve/, name)
  }
  const reason = described("board_request_approval", "reason")
  assert.match(reason.description ?? "", /required/i)
  assert.match(reason.description ?? "", /owner gate/)
  assert.match(reason.description ?? "", /human\.approve/)
})
