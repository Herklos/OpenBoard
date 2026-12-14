import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"

const shell = readFileSync(new URL("../src/web/css/shell.css", import.meta.url), "utf8")
const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const css = pageAssets["/app.css"]!.body

test("intermediate headers hide the project name and other widths retain its full label", () => {
  for (const source of [shell, css]) {
    assert.match(source, /@media\s*\(width\s*<=\s*820px\)\s*\{[^}]*#project\s*\{\s*display:\s*none/)
    assert.doesNotMatch(source, /480px\s*<=\s*width\s*<=\s*820px/)
    assert.doesNotMatch(source, /10ch|minmax\(10/)
  }
  const assign = client.slice(client.indexOf("if (snap.project)"), client.indexOf("if (snap.runner)"))
  assert.match(assign, /textContent = snap\.project/)
  assert.match(assign, /setAttribute\("title", snap\.project\)/)
  assert.match(assign, /setAttribute\("aria-label", snap\.project\)/)
  assert.doesNotMatch(assign, /slice\(|substring\(|truncat/)
})
