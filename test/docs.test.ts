import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./helpers.ts"
import { VERIFIED_OPENCODE } from "../src/versions.ts"

const read = (p: string) => readFileSync(join(ROOT, p), "utf8")

test("README and the first DESIGN section name every verified opencode version", () => {
  const readme = read("README.md")
  const design = read("docs/DESIGN.md").split(/^## /m)[0]!
  for (const file of [readme, design]) {
    for (const version of VERIFIED_OPENCODE) assert.ok(file.includes(version), version)
    assert.doesNotMatch(file, /2\.5\.0 and 2\.4\.6/)
  }
})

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
  assert.match(t, /squash or rebase/)
  assert.match(t, /cap stays 1 session/)
  assert.match(t, /repository machine/)
  assert.match(t, /SSH app or Tailscale/)
  assert.match(t, /not verified on a phone/)
})

test("DESIGN states the snapshot rule and the CDP layout probe", () => {
  const t = read("docs/DESIGN.md")
  assert.equal((t.match(/^## Snapshot format$/gm) ?? []).length, 1)
  assert.match(t, /journal is the truth/)
  assert.match(t, /snapshot is a cache/)
  assert.match(t, /format-<n>\/snapshot\.json/)
  assert.match(t, /debug=layout/)
  assert.match(t, /CDP/)
})

test("PLAN-STATUS dogfood row accepts a recorded merge SHA", () => {
  const row = read("docs/PLAN-STATUS.md").split("\n").find((line) => line.includes("Opencode session export"))
  assert.ok(row)
  const sha = row.split("|")[3]?.trim() ?? ""
  assert.match(sha, /^(?:pending merge|`[0-9a-f]{7,40}`)$/i)
})

test("PLAN-STATUS verdict paths exist, and OB22 is this unmerged branch", () => {
  const t = read("docs/PLAN-STATUS.md")
  assert.match(t, /OB22 \| `ob22-release-prep` \| not merged/)
  assert.ok(t.includes("b230795"), "OB14c SHA")
  assert.ok(t.includes("be591fe"), "OB24.0 SHA")
  assert.ok(t.includes("97e49b6"))
  const rows = t.split("\n").filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l) && !/^\|\s*Item\b/.test(l))
  for (const row of rows) {
    const verdict = row.split("|")[4] ?? ""
    for (const [, p] of verdict.matchAll(/`((?:src|test|spikes\/tests|spikes\/lib|docs|conformance|scripts|templates|clients)\/[A-Za-z0-9_./-]+)`/g))
      assert.ok(existsSync(join(ROOT, p!.replace(/\/$/, ""))), p)
  }
})

test("the changelog describes local time and UTC when they differ", () => {
  assert.match(read("CHANGELOG.md"), /retry at 21:01 CET \(20:01 UTC\)/)
})

test("OPERATING keeps the stop guidance about no-opencode, wrappers and process exit", () => {
  const t = read("docs/OPERATING.md")
  assert.match(t, /up --no-opencode/)
  assert.match(t, /wrapper's child/)
  assert.match(t, /waits until the process has exited/)
})

test("the reviewer prompt permits git and test commands while denying edits", () => {
  const reviewer = read("templates/opencode/agents/reviewer.md")
  assert.doesNotMatch(reviewer, /work only through/i)
  assert.match(reviewer, /\bboard state\b.*`board_\*`/i)
  assert.match(reviewer, /\bgit status\b.*\bgit diff\b.*\bgit show\b.*\bgit log\b/)
  assert.match(reviewer, /test commands/)
  assert.match(reviewer, /action: edit\s+resource: "\*"\s+effect: deny/)
})

test("the JSX note ends the build skill", () => {
  const note = "A client plugin that renders JSX has to compile that JSX for the host. That cost is not proven. Use the dialogs and the status slot measured by t27 unless a spike measures the JSX.\n"
  assert.ok(read("templates/domains/engineering/skills/build/SKILL.md").endsWith(note))
})

test("the repo skills are the engineering domain skills", async (t) => {
  for (const skill of ["plan", "build", "verify"]) {
    await t.test(skill, () => {
      assert.equal(read(`.opencode/skills/${skill}/SKILL.md`), read(`templates/domains/engineering/skills/${skill}/SKILL.md`), `${skill}: run npm run sync:skills`)
    })
  }
})

test("plan and build skills each tell the worker to quote the check shown by claim or get", () => {
  const sentence = "Quote and use the configured role check shown by `board_claim` or `board_get`."
  for (const skill of ["plan", "build"]) {
    const text = read(`templates/domains/engineering/skills/${skill}/SKILL.md`)
    assert.equal(text.split(sentence).length - 1, 1, skill)
  }
})

test("the plan skill files tasks in more calls and never asks for a split after approval", () => {
  const plan = read("templates/domains/engineering/skills/plan/SKILL.md")
  assert.doesNotMatch(plan, /ask for the spec to be split/)
  assert.match(plan, /One `board_file` call per task, each with `cites: \[S-n\]`/)
  assert.match(plan, /never ask for a split after approval/i)
})

test("README names the known limit from D26-OB16-1", () => {
  const t = read("README.md")
  assert.match(t, /^## Known limits$/m)
  assert.match(t, /owner agent goes through a model/)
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
