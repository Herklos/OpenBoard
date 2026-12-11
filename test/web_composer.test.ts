import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import { renderComposer, renderNewButton } from "../src/web/render.ts"

const css = readFileSync(new URL("../src/web/app.css", import.meta.url), "utf8")
const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const shell = pageAssets["/"]!.body

test("the New button renders only in write mode and the shell keeps a compose slot", () => {
  assert.match(shell, /id="compose-slot"/)
  assert.equal(renderNewButton(false), "")
  const button = renderNewButton(true)
  assert.match(button, /data-compose-open/)
  assert.match(button, /\+ New/)
  assert.doesNotMatch(button, /\son[a-z]+=/i)
})

test("the composer dialog has Spec|Task segments, counters, hints and no rail filing", () => {
  const html = renderComposer()
  assert.match(html, /<dialog\b[^>]*aria-labelledby="[^"]+"/)
  assert.match(html, /New record/)
  assert.match(html, /type="radio"[^>]*name="kind"[^>]*value="spec_row"|name="kind"[^>]*value="spec_row"[^>]*type="radio"/)
  assert.match(html, /value="task"/)
  assert.match(html, /A spec row goes to the planner, then waits for your approval\./)
  assert.match(html, /A task goes straight to the builder, then the reviewer\./)
  assert.match(html, /data-draft="file:title"/)
  assert.match(html, /data-draft="file:body"/)
  assert.match(html, /maxlength="240"/)
  assert.match(html, /maxlength="4000"/)
  assert.match(html, /0\/240|n\/240|data-count="title"/)
  assert.match(html, /0\/4000|data-count="body"/)
  assert.match(html, /Plain text; new lines become spaces\./)
  assert.doesNotMatch(html, /rail-file/)
  assert.doesNotMatch(html, /\son[a-z]+=/i)
  assert.doesNotMatch(client, /\son[a-z]+\s*=/i)
  assert.doesNotMatch(shell, /rail-file/)
  assert.match(css, /\.composer|#composer/)
  assert.match(css, /@media \(max-width: 640px\)/)
})
