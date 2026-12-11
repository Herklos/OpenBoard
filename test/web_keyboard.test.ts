import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import { renderNeeds } from "../src/web/render.ts"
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
  assert.match(client, /event\.key === "\?"|event\.key === '\?'/)
  assert.match(client, /event\.key === "Escape"/)
  assert.match(client, /event\.key === "n"|event\.key === "N"/)
  assert.match(client, /event\.key >= "1" && event\.key <= "8"/)
})

test("global shortcuts are gated while typing and while a modal is open", () => {
  assert.match(client, /typingTarget/)
  assert.match(client, /INPUT|TEXTAREA|SELECT|isContentEditable/)
  const keyHandler = client.slice(client.indexOf("keydown"), client.indexOf("keydown") + 2500)
  assert.match(keyHandler, /typingTarget\(event\.target\)/)
  assert.ok(
    /composerDialog\(\)|dialog\?\.open|#detail|aria-modal/.test(keyHandler),
    "modal open disables shortcuts except Esc",
  )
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
