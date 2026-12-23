import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./helpers.ts"

const read = (p: string) => readFileSync(join(ROOT, p), "utf8")

test("the board contract names the evidence action Approve", () => {
  const contract = read("docs/VIEWS_CONTRACT.md")
  assert.match(contract, /`approve` \/ `Approve` for evidence/)
  assert.doesNotMatch(contract, /`approve` \/ `Accept`/)
})

test("docs stay in English on the banned French phrases", () => {
  const files = ["README.md", "CHANGELOG.md", ...["DESIGN", "OPERATING", "PLAN-STATUS", "RELEASE", "TUI_NOTES", "THREAT_MODEL", "DESKTOP_NOTES", "REUSE", "VIEWS_CONTRACT"].map((n) => `docs/${n}.md`)]
  for (const f of files) {
    const text = read(f)
    for (const banned of ["non vérifié", "non mesuré", "non verifie", "n'ordonne pas"])
      assert.equal(text.includes(banned), false, `${f} contains ${banned}`)
  }
})

test("OPERATING has one Ordering section and states the depends_on rule", () => {
  const t = read("docs/OPERATING.md")
  const heads = t.match(/^## Ordering$/gm) ?? []
  assert.equal(heads.length, 1)
  assert.match(t, /claimable only when every `depends_on` target is `approved` or `done`/)
})

test("plan and build skills each tell the worker to quote the check shown by claim or get", () => {
  const sentence = "Quote and use the configured role check shown by `board_claim` or `board_get`."
  for (const skill of ["plan", "build"]) {
    const text = read(`templates/domains/engineering/skills/${skill}/SKILL.md`)
    assert.equal(text.split(sentence).length - 1, 1, skill)
  }
})

test("the reviewer prompt permits git and test commands while denying edits", () => {
  const reviewer = read("templates/opencode/agents/reviewer.md")
  assert.doesNotMatch(reviewer, /work only through/i)
  assert.match(reviewer, /\bboard state\b.*`board_\*`/i)
  assert.match(reviewer, /\bgit status\b.*\bgit diff\b.*\bgit show\b.*\bgit log\b/)
  assert.match(reviewer, /test commands/)
  assert.match(reviewer, /action: edit\s+resource: "\*"\s+effect: deny/)
})

test("board_propose copy is one proposal per card", () => {
  const rule = "A delete is always a proposal. A change to several cards is several proposals, one per card (each counts toward the 6)."
  const skill = read("templates/domains/general/skills/orchestrate/SKILL.md")
  const primary = read("templates/domains/general/agents/primary.md")
  assert.match(skill, /approval for that one change only/)
  assert.match(skill, /Never bundle several changes into one proposal/)
  assert.match(skill, /At most 6 proposals between owner messages/)
  assert.match(skill, /expires after 24 hours/)
  assert.ok(skill.includes(rule))
  assert.match(primary, /approval for that one change only/)
  assert.match(primary, /Never bundle changes/)
  assert.match(primary, /At most 6 proposals between owner messages/)
  assert.match(primary, /expire after 24 hours/)
  assert.ok(primary.includes(rule))
  const propose = read("src/tools.ts").match(/name: "board_propose",\n\s+description: "([^"]+)"/)
  assert.ok(propose)
  assert.match(propose[1], /Propose one change for the owner to confirm/)
  assert.match(propose[1], /At most 6 proposals between owner messages/)
  assert.ok(propose[1].includes(rule))
  assert.doesNotMatch(propose[1], /Cancel/)
  for (const text of [skill, primary, propose[1]]) {
    assert.doesNotMatch(text, /one step per card|steps name each card|one step naming each card/)
  }
  for (const path of readdirSync(join(ROOT, "docs"))) {
    if (!path.endsWith(".md")) continue
    assert.doesNotMatch(read(join("docs", path)), /one step per card|one step naming each card|steps name each card/, path)
  }
})

test("agent templates allow shell commands within the agent's permissions", () => {
  for (const path of readdirSync(join(ROOT, "templates"), { recursive: true })) {
    if (!path.endsWith(".md") || !path.split(/[/\\]/).includes("agents")) continue
    const template = read(join("templates", path))
    assert.doesNotMatch(template, /Work only through the `board_\*` tools/, path)
  }
})
