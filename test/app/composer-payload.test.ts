import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  KIND_ROWS,
  composerParent,
  composerPayload,
  removedParentNote,
} from "../../apps/openboard/src/components/shell/composer-payload.ts"

const INSTALLED = ["engineering", "projects", "product"]

test("composer drops invisible parents and supports Spec→Epic parent kinds", () => {
  assert.equal(composerParent({ kindId: "idea", parent: "S-1" }), undefined)
  assert.equal(composerParent({ kindId: "decision", parent: "S-1" }), undefined)
  assert.equal(composerParent({ kindId: "task", parent: "S-1" }), "S-1")
  assert.equal(composerParent({ kindId: "spec", parent: "E-2" }), "E-2")
  assert.equal(composerParent({ kindId: "spec", parent: "S-1" }), undefined)
  assert.deepEqual(KIND_ROWS.find((row) => row.id === "spec")?.parents, ["epic"])
  assert.deepEqual(KIND_ROWS.find((row) => row.id === "task")?.parents, ["spec"])
  assert.equal(
    composerPayload({ id: "idea", installed: INSTALLED, parent: "S-9", values: { title: "Digest" } }).parent,
    undefined,
  )
  assert.equal(
    composerPayload({ id: "spec", installed: INSTALLED, parent: "E-3", values: { title: "Bound" } }).parent,
    "E-3",
  )
  assert.match(removedParentNote("S-1", "idea", "spec"), /Removed S-1/)
  const dialog = readFileSync(new URL("../../apps/openboard/src/components/shell/NewCardDialog.tsx", import.meta.url), "utf8")
  assert.match(dialog, /role="option"/)
  assert.match(dialog, /onMouseDown/)
  assert.match(dialog, /onKeyDown/)
  assert.match(dialog, /spec_row", "epic"/)
  assert.match(dialog, /upcoming\.parents\.includes/)
  assert.match(dialog, /web\s*\?\s*<form data-composer/)
  assert.match(dialog, /: <View>\{fields\}<\/View>/)
  assert.doesNotMatch(dialog, /<form data-composer[\s\S]*\{web \? null : <Button/)
})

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

test("composer acceptance stays per-kind when switching Spec → Epic → Spec", () => {
  const dialog = readFileSync(new URL("../../apps/openboard/src/components/shell/NewCardDialog.tsx", import.meta.url), "utf8")
  assert.match(dialog, /value\("acceptance"\)/)
  assert.match(dialog, /setValue\("acceptance"/)
  assert.doesNotMatch(dialog, /useState\(""\)[\s\S]{0,40}acceptance|const \[acceptance, setAcceptance\]/)
  const kept: Record<string, string> = {}
  const value = (kind: string, id: string) => kept[`${kind}:${id}`] ?? ""
  const setValue = (kind: string, id: string, next: string) => { kept[`${kind}:${id}`] = next }
  setValue("spec", "acceptance", "Spec must pass")
  assert.equal(value("epic", "acceptance"), "")
  setValue("epic", "acceptance", "Epic ships")
  assert.equal(value("spec", "acceptance"), "Spec must pass")
  assert.equal(value("epic", "acceptance"), "Epic ships")
  assert.deepEqual(composerPayload({
    id: "spec", installed: INSTALLED, values: { title: "Bound" },
    lines: { done: value("spec", "acceptance").split("\n") },
  }).fields, { acceptance: [{ id: "a1", text: "Spec must pass" }] })
  assert.deepEqual(composerPayload({
    id: "epic", installed: INSTALLED, values: { title: "Ship" },
    lines: { done: value("epic", "acceptance").split("\n") },
  }).fields, { acceptance: [{ id: "a1", text: "Epic ships" }] })
})
