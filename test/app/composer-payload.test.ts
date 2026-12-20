import assert from "node:assert/strict"
import { test } from "node:test"
import { composerPayload } from "../../apps/openboard/src/components/shell/composer-payload.ts"

const INSTALLED = ["engineering", "projects", "product"]

test("expo composerPayload matches chore, coding-task, spike, bug-fix and domains", () => {
  assert.deepEqual(composerPayload({
    id: "task", installed: INSTALLED, taskType: "Chore",
    values: { title: "Rotate keys", doneWhen: "Old key fails." },
  }), {
    kind: "task", workflow: "chore", domain: "engineering", title: "Rotate keys",
    body: "## Done when\n\nOld key fails.",
  })
  assert.equal(composerPayload({
    id: "task", installed: INSTALLED, parent: "S-4", taskType: "Chore",
    values: { title: "Cap retries" },
  }).workflow, "coding-task")
  assert.equal(composerPayload({
    id: "task", installed: INSTALLED, taskType: "Feature",
    values: { title: "Ship it" },
  }).workflow, "coding-task")
  assert.equal(composerPayload({
    id: "task", installed: INSTALLED, taskType: "Spike",
    values: { title: "Measure it" },
  }).workflow, "spike")
  assert.deepEqual(composerPayload({
    id: "bug", installed: INSTALLED,
    values: { title: "Login fails", steps: "Open /login", expected: "Board", actual: "401" },
  }), {
    kind: "task", workflow: "bug-fix", domain: "engineering", title: "Login fails",
    body: "## Repro\n\nOpen /login\n\n## Expected\n\nBoard\n\n## Actual\n\n401",
  })
  assert.equal(composerPayload({
    id: "epic", installed: INSTALLED, values: { title: "Recover" },
  }).domain, "projects")
  assert.equal(composerPayload({
    id: "idea", installed: INSTALLED, values: { title: "Digest" },
  }).domain, "product")
  assert.equal(composerPayload({
    id: "idea", installed: ["engineering", "projects"], values: { title: "Digest" },
  }).domain, "projects")
  assert.equal(composerPayload({
    id: "decision", installed: INSTALLED, values: { title: "Budget" },
  }).domain, "engineering")
  assert.deepEqual(composerPayload({
    id: "spec", installed: INSTALLED,
    values: { title: "Bound", why: "Flood" },
    lines: { done: ["Stops after 5"] },
  }).fields, { acceptance: [{ id: "a1", text: "Stops after 5" }] })
})
