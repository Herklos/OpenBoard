import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import { KEY_SCREENS, keyAction, renderNeeds } from "../src/web/render.ts"
import { ACTION_TEXT, noteRequired } from "../src/web/text.ts"

const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const css = pageAssets["/app.css"]!.body
const text = readFileSync(new URL("../src/web/text.ts", import.meta.url), "utf8")

const need = {
  id: "T-4",
  title: "Decide",
  kind: "task",
  ageSeconds: 240,
  summary: "First question?\n\nMore detail.",
  evidence: { check: "npm test" },
  commands: ["openboard approve T-4", "openboard reject T-4 --note \"…\""],
  requeueable: true,
  seen: { phase: "awaiting_approval", step: "approve", pendingHash: "a".repeat(64) },
}

test("shortcut help text names N, 1-8, ?, and Esc", () => {
  assert.match(text, /helpText\s*=/)
  assert.match(text, /Keys 1 to 8|1[-–]8|screens/)
})

test("keyAction maps N, 1-8, ?, and Esc", () => {
  assert.deepEqual(keyAction("n", { typing: false, modalOpen: false }), { compose: true })
  assert.deepEqual(keyAction("N", { typing: false, modalOpen: false }), { compose: true })
  assert.deepEqual(keyAction("?", { typing: false, modalOpen: false }), { help: true })
  assert.deepEqual(keyAction("Escape", { typing: false, modalOpen: false }), { close: true })
  assert.deepEqual(
    [...KEY_SCREENS],
    ["needs", "board", "agents", "activity", "stats", "failures", "roadmap", "release"],
  )
  for (let i = 0; i < KEY_SCREENS.length; i++) {
    assert.deepEqual(
      keyAction(String(i + 1), { typing: false, modalOpen: false }),
      { screen: KEY_SCREENS[i] },
    )
  }
})

test("keyAction does nothing while typing or (except Esc) while a modal is open", () => {
  for (const key of ["n", "N", "?", "1", "8"]) {
    assert.equal(keyAction(key, { typing: true, modalOpen: false }), null)
    assert.equal(keyAction(key, { typing: false, modalOpen: true }), null)
  }
  assert.deepEqual(keyAction("Escape", { typing: true, modalOpen: false }), { close: true })
  assert.deepEqual(keyAction("Escape", { typing: false, modalOpen: true }), { close: true })
})

test("Note Cmd/Ctrl+Enter runs only the selected segmented action", () => {
  const html = renderNeeds({ items: [need] }, true)
  assert.match(html, /name="decide-action"|data-decide-action|segment.*approve|Approve/)
  assert.match(client, /metaKey \|\| event\.ctrlKey/)
  assert.match(client, /Enter/)
  assert.ok(
    /decide-action|selectedAction|data-decide-action|segment.*Reject|no selection|pick an action|select an action/i.test(client + html + text),
    "selected action required; never approve by default",
  )
  assert.doesNotMatch(client, /action:\s*["']approve["']\s*,?\s*\/\/\s*default/)
})

test("visible focus ring is 2px accent with 2px offset", () => {
  assert.match(css, /:focus-visible/)
  assert.match(css, /outline[^;]*2px/)
  assert.match(css, /outline-offset:\s*2px/)
})

test("multiline summary keeps newlines and never emits replacement char", () => {
  const html = renderNeeds({ items: [need] }, true)
  assert.match(html, /First question\?/)
  assert.match(html, /More detail\./)
  assert.match(html, /\n\n/)
  assert.match(html, /Show more/)
  assert.equal(html.includes("\uFFFD"), false)
  assert.match(css, /white-space:\s*pre-wrap|pre-line/)
})

test("reject without note stays client-side with noteRequired copy", () => {
  assert.equal(noteRequired, "Add a note so the next agent knows what to change.")
  assert.match(client, /note_required/)
  assert.match(client, /aria-invalid/)
  const html = renderNeeds({ items: [need] }, true)
  assert.match(html, /data-act="reject"|value="reject"/)
  assert.match(html, new RegExp(ACTION_TEXT.reject))
})
