import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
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

test("the composer dialog has Spec|Task segments, counters, hints and no rail filing", () => {
  const html = renderComposer()
  assert.match(html, /<dialog\b[^>]*aria-labelledby="[^"]+"/)
  assert.match(html, /New spec/)
  assert.match(html, /data-compose-title/)
  assert.match(html, /type="radio"[^>]*name="kind"[^>]*value="spec_row"|name="kind"[^>]*value="spec_row"[^>]*type="radio"/)
  assert.match(html, /value="task"/)
  assert.match(html, /A spec row goes to the planner, then waits for your approval\./)
  assert.match(html, /A task goes straight to the builder, then the reviewer\./)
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
