import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import { parseDomain } from "../src/config.ts"
import { resolveNew } from "../src/web/domains.ts"
import { renderComposer, renderNewButton } from "../src/web/render.ts"

const css = pageAssets["/app.css"]!.body
const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const shell = pageAssets["/"]!.body

test("the New button is enabled in write mode and disabled read-only with a tooltip", () => {
  assert.match(shell, /id="compose-slot"/)
  const locked = renderNewButton(false)
  assert.match(locked, /data-compose-open/)
  assert.match(locked, /disabled/)
  assert.match(locked, /Read-only link\. Restart with --write/)
  const button = renderNewButton(true)
  assert.match(button, /data-compose-open/)
  assert.match(button, /aria-label="New"/)
  assert.match(button, /class="label">New</)
  assert.doesNotMatch(button, /\sdisabled/)
  assert.doesNotMatch(button, /\son[a-z]+=/i)
})

test("the New drawer has one kind control, parent context, and field counters", () => {
  const html = renderComposer(true)
  assert.match(html, /<dialog\b[^>]*aria-labelledby="[^"]+"/)
  assert.match(html, /data-compose-title>New</)
  assert.match(html, /data-compose-title/)
  assert.match(html, /<select name="kind"/)
  assert.equal((html.match(/<select /g) ?? []).length, 1)
  assert.match(html, /data-parent-remove/)
  assert.match(html, /data-draft="file:title"/)
  assert.match(html, /data-draft="file:body"/)
  assert.match(html, /maxlength="200"/)
  assert.match(html, /maxlength="8000"/)
  assert.match(html, /0\/200|data-count="title"/)
  assert.match(html, /0\/8000|data-count="body"/)
  assert.match(html, /What this is for and why it matters\./)
  assert.match(html, /File to inbox/)
  assert.match(html, /data-compose-submit[^>]*disabled|disabled[^>]*data-compose-submit/)
  assert.doesNotMatch(html, /rail-file/)
  assert.doesNotMatch(html, /\son[a-z]+=/i)
  assert.doesNotMatch(client, /\son[a-z]+\s*=/i)
  assert.doesNotMatch(shell, /rail-file/)
  assert.match(css, /\.composer|#composer/)
  assert.match(css, /@media\s*\(\s*max-width:\s*720px\s*\)/)
  assert.doesNotMatch(html, /data-compose-readonly|Read-only link/)
  const locked = renderComposer(false)
  assert.match(locked, /data-compose-readonly/)
  assert.match(locked, />Read-only link</)
})

const templates = new URL("../templates/domains/", import.meta.url)
const domains = ["engineering", "projects", "product", "general", "ops"].map((name) => ({
  ...parseDomain(name, readFileSync(new URL(name + "/domain.yaml", templates), "utf8")), badge: 0,
}))

for (const [domain, screen, kind, openKind, child, parent] of [
  ["engineering", "board", "task", "spec_row", "task", "S-1"],
  ["engineering", "tasks", "task", "task", "task", "S-2"],
  ["engineering", "reviews", "spec_row"],
  ["projects", "roadmap", "epic", "epic", "spec_row", "E-1"],
  ["projects", "epics", "epic", "epic", "spec_row", "E-1"],
  ["projects", "milestones", "milestone"],
  ["projects", "risks", "risk"],
  ["projects", "releases", "release", "release", "release"],
  ["product", "ideas", "idea", "idea", "brief", "I-1"],
  ["product", "feedback", "feedback"],
  ["product", "briefs", "brief"],
  ["product", "decisions", "decision"],
  ["ops", undefined, "deployment"],
  ["general", "home", "spec_row"],
  ...["needs", "activity", "stats", "agents"].map((screen) => ["engineering", screen, "spec_row"]),
] as const) {
  test(`New defaults for ${domain}/${screen ?? "default"}`, () => {
    assert.equal(resolveNew(domains, domain, screen).kind, kind)
    if (openKind) {
      const open = { id: parent === "S-2" ? "T-1" : parent ?? "R-1", kind: openKind, ...(parent === "S-2" ? { parent: "S-2" } : {}) }
      const result = resolveNew(domains, domain, screen, undefined, open)
      assert.equal(result.kind, child)
      assert.equal(result.parent, parent)
    }
  })
}

test("New from Reviews presets a spec without inheriting the open task's parent", () => {
  const task = { id: "T-1", kind: "task", parent: "S-2" }
  const result = resolveNew(domains, "engineering", "reviews", undefined, task)
  assert.equal(result.kind, "spec_row")
  assert.equal(result.parent, undefined)
})

test("New uses a single filter, then valid saved and installed kinds on global screens", () => {
  assert.equal(resolveNew(domains, "engineering", "board", "decision").kind, "decision")
  assert.equal(resolveNew(domains, "engineering", "needs", undefined, undefined, "risk").kind, "risk")
  const legacy = [{ name: "custom", title: "Custom", owns: ["task"], screens: [{ id: "board", title: "Board", layout: "board" as const }], badge: 0 }]
  assert.equal(resolveNew(legacy, "custom", "board", undefined, undefined, "missing").kind, "task")
})


test("domain presets reject invalid kinds and child mappings", () => {
  const descriptor = readFileSync(new URL("engineering/domain.yaml", templates), "utf8")
  assert.throws(() => parseDomain("engineering", descriptor.replace("default_new: spec_row", "default_new: unknown")), /default_new/)
  assert.throws(() => parseDomain("engineering", descriptor.replace("child_of: {spec_row: task, task: task}", "child_of: [task]")), /screens\[0\].new/)
})
