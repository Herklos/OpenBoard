import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"

const shell = readFileSync(new URL("../src/web/css/shell.css", import.meta.url), "utf8")
const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const css = pageAssets["/app.css"]!.body

const floor = /min-width:\s*calc\(10ch\s*\+\s*var\(--space-1\)\)/

function narrow(source: string): string {
  const at = source.search(/@media\s*\(\s*width\s*<\s*480px\s*\)/)
  assert.ok(at >= 0, "missing width < 480px block")
  return source.slice(at, source.indexOf("@media", at + 8) === -1 ? undefined : source.indexOf("@media", at + 8))
}

test("narrow #project keeps 8 readable characters and the full name", () => {
  for (const source of [shell, css]) {
    const phone = narrow(source)
    assert.match(phone, new RegExp(`#project\\s*\\{[^}]*${floor.source}`))
    assert.match(phone, /#project\s*\{[^}]*flex:\s*0\s+0\s+auto/)
    assert.match(phone, /#project\s*\{[^}]*text-overflow:\s*ellipsis/)
    assert.match(phone, /#project\s*\{[^}]*white-space:\s*nowrap/)
    assert.match(phone, /\.identity\s*\{[^}]*flex-wrap:\s*nowrap/)
    assert.match(phone, /\.identity\s*\{[^}]*gap:\s*var\(--space-1\)/)
    assert.match(phone, /\.identity\s*\{[^}]*min-width:\s*min-content/)
    assert.match(phone, /\.domain-switch-label\s*\{[^}]*min-width:\s*0/)
    assert.match(phone, /\.domain-switch-label\s*\{[^}]*text-overflow:\s*ellipsis/)
    assert.match(phone, /\.domain-switch\s*\{[^}]*min-width:\s*0/)
    assert.match(phone, /#domain-host:not\(:empty\)\s*\+\s*#project:not\(:empty\)::before\s*\{[^}]*margin-right:\s*var\(--space-1\)/)
  }
  const assign = client.slice(client.indexOf("if (snap.project)"), client.indexOf("if (snap.runner)"))
  assert.match(assign, /textContent = snap\.project/)
  assert.match(assign, /setAttribute\("title", snap\.project\)/)
  assert.match(assign, /setAttribute\("aria-label", snap\.project\)/)
  assert.doesNotMatch(assign, /slice\(|substring\(|truncat/)
})
