import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import { renderNeeds } from "../src/web/render.ts"

const screens = readFileSync(new URL("../src/web/css/screens.css", import.meta.url), "utf8")
const tokens = readFileSync(new URL("../src/web/css/tokens.css", import.meta.url), "utf8")
const css = pageAssets["/app.css"]!.body
const seen = { phase: "awaiting_approval", step: "approve", pendingHash: "a".repeat(64) }

function card(summary: string): string {
  return renderNeeds({
    items: [{ id: "T-9", title: "Decide", summary, gate: true, seen, requeueable: false }],
  }, true)
}

function summaryRule(source: string): string {
  const match = source.match(/\.question-more\s*>\s*summary\s*\{([^}]*)\}/)
  assert.ok(match, "missing .question-more > summary rule")
  return match[1]!
}

test("free-text Needs me card shows lead, only extra disclosures, note and actions", () => {
  const short = card("Short lead.")
  assert.match(short, /<p class="question summary">Short lead\.<\/p>/)
  assert.equal(short.includes("question-more"), false)
  assert.match(short, />Note</)
  assert.match(short, /data-act="approve"/)
  assert.match(short, /data-act="reject"/)

  const complete = card(`${"x".repeat(80)}\nstill the same paragraph`)
  assert.equal(complete.includes("question-more"), false, "a complete summary renders no disclosure")
  assert.equal(complete.includes("Full summary"), false)
  assert.equal(complete.includes("Show more"), false)

  const blank = card("Already complete.\n\n   ")
  assert.equal(blank.includes("question-more"), false, "a whitespace rest is not a disclosure")

  const extra = "Lead paragraph that is clearly longer than forty characters.\n\nSecond paragraph with the rest."
  const html = card(extra)
  assert.match(html, /<p class="question summary">Lead paragraph that is clearly longer than forty characters\.<\/p>/)
  assert.match(html, /<details class="question-more"><summary>Show more<\/summary><p class="summary">Second paragraph with the rest\.<\/p><\/details>/)
  assert.match(html, /<details class="question-more"><summary>Full summary<\/summary><p class="summary">Lead paragraph that is clearly longer than forty characters\.\n\nSecond paragraph with the rest\.<\/p><\/details>/)
  assert.doesNotMatch(html, /<details class="question-more"[^>]*\sopen/)
  assert.doesNotMatch(html, /question-more[^>]*(?:popover|dialog)/)
  const leadAt = html.indexOf('class="question summary"')
  const showAt = html.indexOf(">Show more<")
  const fullAt = html.indexOf(">Full summary<")
  const noteAt = html.indexOf(">Note<")
  const actAt = html.indexOf('class="actions"')
  assert.ok(leadAt >= 0 && leadAt < showAt && showAt < fullAt && fullAt < noteAt && noteAt < actAt)
})

test("closed question-more summary is meta-line height, not a 44px control", () => {
  assert.match(tokens, /--space-3:\s*12px/)
  assert.match(tokens, /--t-meta:\s*13px\s*\/\s*20px/)
  assert.match(tokens, /--control-h:\s*44px/)
  for (const source of [screens, css]) {
    const rule = summaryRule(source)
    assert.match(rule, /min-height:\s*0/)
    assert.match(rule, /min-width:\s*0/)
    assert.match(rule, /padding:\s*0/)
    assert.match(rule, /font:\s*450 var\(--t-meta\)/)
    assert.doesNotMatch(rule, /44px|var\(--control-h\)|min-height:\s*var\(--control-h\)/)
  }
  assert.doesNotMatch(screens, /\.question-more\s*\{[^}]*(?:min-height|position:\s*(?:absolute|fixed))/)
  assert.match(screens, /\.card\.is-needs_you \.card-body,[\s\S]*?\{[^}]*gap:\s*var\(--space-3\)/)
  assert.match(screens, /\.card\.is-needs_you \.question-more \{[^}]*margin:\s*0/)
})
