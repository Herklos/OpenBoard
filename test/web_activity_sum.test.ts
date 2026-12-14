import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import { journalSentence } from "../src/web/feed.ts"
import { renderActivity } from "../src/web/activity-screen.ts"

const screens = readFileSync(new URL("../src/web/css/screens.css", import.meta.url), "utf8")
const css = pageAssets["/app.css"]!.body
const summary = "Adds an exported whisper helper in index.js, covered by node:test under npm test. 1. whisper(s) returns the spoken line in full"
const detail = `${"whisper ".repeat(40)}returns the spoken line`

test("Activity summaries clamp in CSS and keep the full text", () => {
  for (const source of [screens, css]) {
    const rule = source.match(/\.act-group \.sum\s*\{([^}]*)\}/)?.[1] ?? source.match(/\.act-group \.sum\{([^}]*)\}/)?.[1]
    assert.ok(rule, "missing .act-group .sum rule")
    assert.match(rule!, /-webkit-line-clamp:\s*2/)
    assert.match(rule!, /(?:^|[;{\s])line-clamp:\s*2/)
    assert.match(rule!, /text-overflow:\s*ellipsis/)
    assert.match(rule!, /overflow:\s*hidden/)
    assert.match(rule!, /white-space:\s*normal|display:\s*-webkit-box/)
  }
  const sentence = journalSentence({ ts: "2026-12-14T12:00:00.000Z", verb: "submitted", detail })
  assert.equal(sentence, `submitted: ${detail.replace(/\s+$/, "")}`)
  assert.equal(sentence!.includes("returns the spoken line"), true)
  const html = renderActivity({
    feed: [{
      ts: "2026-12-14T12:00:00.000Z",
      key: "k",
      verb: "submitted",
      card: "T-1",
      title: "Whisper",
      sentence: summary,
    }],
  }, Date.parse("2026-12-14T12:05:00.000Z"))
  const quoted = summary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  assert.match(html, new RegExp(`class="sum" title="${quoted}">${quoted}</span>`))
  const open = html.slice(html.indexOf("act-steps"))
  assert.match(open, new RegExp(quoted))
})
